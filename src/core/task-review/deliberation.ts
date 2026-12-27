import type OpenAI from "openai"

import type {
	TaskReview,
	TaskReviewDeliberation,
	TaskReviewPoint,
	TaskReviewQuestion,
	TaskReviewRecord,
	TaskReviewResponse,
	TaskReviewRuling,
	TaskReviewSpeaker,
} from "@kit-pilot/types"
import { namePoints } from "@kit-pilot/types"

import { REVIEWER_TOOLS } from "./reviewerTools"

/**
 * The discussion of a review: the task model answers each point, then the
 * reviewer rules on each disputed point. See
 * docs/design/2026-12-09-task-review-deliberation.md.
 */

export const READ_TOOLS = REVIEWER_TOOLS.filter(
	(tool) => !(tool.type === "function" && tool.function.name === "submit_review"),
)

function submitTool(
	name: string,
	description: string,
	itemName: string,
	item: Record<string, unknown>,
	required: string[],
): OpenAI.Chat.ChatCompletionTool {
	return {
		type: "function",
		function: {
			name,
			description,
			parameters: {
				type: "object",
				properties: {
					[itemName]: {
						type: "array",
						items: { type: "object", properties: item, required, additionalProperties: false },
					},
				},
				required: [itemName],
				additionalProperties: false,
			},
		},
	}
}

export const AUTHOR_TOOLS: OpenAI.Chat.ChatCompletionTool[] = [
	...READ_TOOLS,
	submitTool(
		"submit_response",
		"Submit your answer to the review points. Call it once, when you are done.",
		"responses",
		{
			id: { type: "string", description: "The ID of the point, for example F1 or C2." },
			position: { type: "string", enum: ["agree", "disagree"] },
			argument: { type: "string", description: "Why. For disagree, give the evidence: a file and a line." },
		},
		["id", "position", "argument"],
	),
]

export const RULING_TOOLS: OpenAI.Chat.ChatCompletionTool[] = [
	...READ_TOOLS,
	submitTool(
		"submit_rulings",
		"Submit your ruling on each disputed point. Call it once, when you are done.",
		"rulings",
		{
			id: { type: "string", description: "The ID of the disputed point." },
			ruling: { type: "string", enum: ["withdrawn", "stands"] },
			reason: { type: "string" },
		},
		["id", "ruling", "reason"],
	),
]

export const AUTHOR_SYSTEM_PROMPT = `You did a task in the user's workspace. A second model reviewed your work and found the points below. Answer each point before the user decides what to fix. You cannot change anything: you can only read, search and list files, then call submit_response once.

FOR EACH POINT
- agree: the point is correct. Say in one sentence what you will fix.
- disagree: the point is wrong. Give the evidence: a file and a line, an action, or a part of the request. Read the files to check before you disagree.
Do not defend your work only because it is yours. Agree when the reviewer is right.

Answer every point by its ID. Be brief and specific.`

export const RULING_SYSTEM_PROMPT = `You reviewed a task. The model that did the task disputes some of your points. Rule on each disputed point. You cannot change anything: you can only read, search and list files, then call submit_rulings once.

FOR EACH DISPUTED POINT
- withdrawn: the answer of the model is correct, or your point is not important enough to fix.
- stands: your point is still correct. Say why the answer of the model does not change it.
Before you withdraw a point, check the evidence of the model with read_file, search_files or list_files. A confident answer is not evidence. In the reason, say what you checked.

Rule on every disputed point by its ID. Be brief and specific.`

export function formatPoints(points: TaskReviewPoint[]): string {
	return points
		.map((point) => {
			const where = point.file ? ` (${point.line ? `${point.file}:${point.line}` : point.file})` : ""
			const kind = point.kind === "claim" ? "claim not supported" : point.severity
			const fix = point.suggestion ? ` Suggested fix: ${point.suggestion}` : ""
			return `${point.id} [${kind}]${where}: ${point.title}. ${point.detail}${fix}`
		})
		.join("\n")
}

export function buildAuthorMessage(inputs: string, review: TaskReview, points: TaskReviewPoint[]): string {
	return [
		inputs,
		`<review verdict="${review.verdict}">\n${review.summary}\n</review>`,
		`<points>\n${formatPoints(points)}\n</points>`,
	].join("\n\n")
}

export function buildRulingMessage(
	inputs: string,
	review: TaskReview,
	points: TaskReviewPoint[],
	disputed: TaskReviewResponse[],
): string {
	const answers = disputed
		.map((response) => {
			const point = points.find((item) => item.id === response.id)
			return `${response.id}: ${point ? `${point.title}. ` : ""}\nAnswer of the model: ${response.argument}`
		})
		.join("\n\n")
	return [
		inputs,
		`<your_review verdict="${review.verdict}">\n${review.summary}\n\n${formatPoints(points)}\n</your_review>`,
		`<disputed_points>\n${answers}\n</disputed_points>`,
	].join("\n\n")
}

/**
 * Checks `submit_response`. An unknown ID is ignored. A point without an
 * answer counts as agreed.
 */
export function parseSubmitResponse(
	args: unknown,
	pointIds: string[],
): { value: TaskReviewResponse[] } | { error: string } {
	const raw = (args as { responses?: unknown } | undefined)?.responses
	if (!Array.isArray(raw)) return { error: "responses must be an array." }
	const byId = new Map<string, TaskReviewResponse>()
	for (const item of raw as Array<Record<string, unknown>>) {
		const id = typeof item?.id === "string" ? item.id.trim().toUpperCase() : ""
		if (!pointIds.includes(id) || byId.has(id)) continue
		const position = item.position === "disagree" ? "disagree" : "agree"
		byId.set(id, { id, position, argument: String(item.argument ?? "").trim() })
	}
	return {
		value: pointIds.map((id) => byId.get(id) ?? { id, position: "agree", argument: "(No answer.)" }),
	}
}

/**
 * Checks `submit_rulings`. An unknown ID is ignored. A disputed point without
 * a ruling stands.
 */
export function parseSubmitRulings(
	args: unknown,
	disputedIds: string[],
): { value: TaskReviewRuling[] } | { error: string } {
	const raw = (args as { rulings?: unknown } | undefined)?.rulings
	if (!Array.isArray(raw)) return { error: "rulings must be an array." }
	const byId = new Map<string, TaskReviewRuling>()
	for (const item of raw as Array<Record<string, unknown>>) {
		const id = typeof item?.id === "string" ? item.id.trim().toUpperCase() : ""
		if (!disputedIds.includes(id) || byId.has(id)) continue
		const ruling = item.ruling === "withdrawn" ? "withdrawn" : "stands"
		byId.set(id, { id, ruling, reason: String(item.reason ?? "").trim() })
	}
	return {
		value: disputedIds.map((id) => byId.get(id) ?? { id, ruling: "stands", reason: "(No ruling.)" }),
	}
}

/**
 * The text that "Fix selected" sends to the task model: the selected points,
 * and for a discussed point, the answer and the ruling.
 */
export function buildFixRequest(
	review: TaskReview,
	points: TaskReviewPoint[],
	selectedIds: string[],
	deliberation?: TaskReviewDeliberation,
	options: { questions?: TaskReviewQuestion[]; continued?: boolean } = {},
): string {
	const selected = points.filter((point) => selectedIds.includes(point.id))
	const lines = selected.map((point) => {
		const where = point.file ? (point.line ? `${point.file}:${point.line}` : point.file) : ""
		const title = point.kind === "claim" ? `Claim not supported: "${point.title}"` : point.title
		const parts = [`- Point ${points.indexOf(point) + 1}${where ? ` ${where}` : ""}: ${title}. ${point.detail}`]
		if (point.suggestion) parts.push(`  Suggested fix: ${point.suggestion}`)
		const response = deliberation?.responses.find((item) => item.id === point.id)
		if (response) {
			parts.push(`  You ${response.position === "agree" ? "agreed" : "disagreed"}: ${response.argument}`)
			const ruling = deliberation?.rulings.find((item) => item.id === point.id)
			if (ruling) {
				const result = ruling.ruling === "withdrawn" ? "withdrew the point" : "ruled that the point stands"
				parts.push(`  The reviewer ${result}: ${ruling.reason}`)
			}
		}
		parts.push(...formatQuestions(options.questions, point.id).map((line) => `  ${line}`))
		return parts.join("\n")
	})
	const general = formatQuestions(options.questions, undefined)
	const text = [
		"A second model reviewed your work. The user selected these points for you to fix. Fix them, then complete the task again. Do not change other parts of the work.",
		...(options.continued
			? [
					"The task continued after this review. Check each point against the current files first. Do not change a point that is already fixed.",
				]
			: []),
		lines.join("\n"),
		...(general.length > 0 ? [general.join("\n")] : []),
		`The reviewer's summary: ${review.summary}`,
	].join("\n\n")
	return namePoints(text, points)
}

/** The answered questions about one point, or about the full review. */
function formatQuestions(questions: TaskReviewQuestion[] | undefined, pointId: string | undefined): string[] {
	return (questions ?? [])
		.filter((item) => item.status === "done" && item.pointId === pointId)
		.map(
			(item) =>
				`The user asked ${item.to === "author" ? "you" : "the reviewer"}: ${item.text}\n  Answer: ${item.answer}`,
		)
}

export function buildQuestionSystemPrompt(to: TaskReviewSpeaker): string {
	const role =
		to === "reviewer"
			? "You reviewed a task that another model did in the user's workspace."
			: "You did a task in the user's workspace, and a second model reviewed your work."
	return `${role} The user has a question about the review before they decide what to fix. Answer the question. You cannot change anything: you can only read, search and list files.

- Answer the question first, in plain words. Use a maximum of six sentences, unless the user asks for more.
- Check the files when the answer depends on them. Name the file and the line that show it.
- Say so if your earlier statement was wrong, or if you do not know.
- The user does not see the IDs of the points, for example F1 or C2. Use the number and the title of a point.
- If the user asks you to change something, say that they can select the point and use the Fix button, or continue the task.

When you are done, write the answer as text, without a tool call.`
}

/** The review with its discussion and its questions, for a model that answers a question or continues the task. */
export function formatReviewState(record: TaskReviewRecord, points: TaskReviewPoint[]): string {
	const blocks = points.map((point, index) => {
		const where = point.file ? ` (${point.line ? `${point.file}:${point.line}` : point.file})` : ""
		const kind = point.kind === "claim" ? "claim not supported" : point.severity
		const lines = [`Point ${index + 1} [${kind}]${where}: ${point.title}. ${point.detail}`]
		if (point.suggestion) lines.push(`Suggested fix: ${point.suggestion}`)
		const response = record.deliberation?.responses.find((item) => item.id === point.id)
		if (response) lines.push(`The task model: ${response.position}. ${response.argument}`)
		const ruling = record.deliberation?.rulings.find((item) => item.id === point.id)
		if (ruling) lines.push(`The reviewer: ${ruling.ruling}. ${ruling.reason}`)
		lines.push(...formatQuestions(record.questions, point.id))
		return lines.join("\n")
	})
	const general = formatQuestions(record.questions, undefined)
	return namePoints([record.review?.summary ?? "", ...blocks, ...general].join("\n\n"), points)
}

export function buildQuestionMessage(
	inputs: string,
	record: TaskReviewRecord,
	points: TaskReviewPoint[],
	question: Pick<TaskReviewQuestion, "pointId" | "text">,
	continued: boolean,
): string {
	const index = points.findIndex((point) => point.id === question.pointId)
	const about = index === -1 ? "the full review" : `point ${index + 1}: ${points[index].title}`
	return [
		inputs,
		`<review verdict="${record.review?.verdict}">\n${formatReviewState(record, points)}\n</review>`,
		...(continued ? ["The task continued after this review, so the files can be different now."] : []),
		`<question about="${about.replace(/"/g, "'")}">\n${question.text}\n</question>`,
	].join("\n\n")
}
