import type { ClineMessage } from "./message.js"

/**
 * Types for the task review. See docs/design/2026-12-08-task-review.md.
 *
 * A second model reviews a completed task. The review is stored as the JSON
 * text of a `task_review` chat message, so it shows again after a reload.
 */

export type TaskReviewVerdict = "approve" | "changes_requested" | "reject"

export type TaskReviewClaimStatus = "supported" | "not_supported" | "contradicted"

export interface TaskReviewClaim {
	claim: string
	status: TaskReviewClaimStatus
	evidence: string
}

export interface TaskReviewFinding {
	severity: "blocking" | "advisory"
	/** Relative to the workspace. */
	file: string
	line?: number
	title: string
	detail: string
	suggestion?: string
	/** Set by KitPilot: false if the file does not exist, so the card shows no link. */
	linkable?: boolean
}

export interface TaskReview {
	verdict: TaskReviewVerdict
	summary: string
	claims: TaskReviewClaim[]
	findings: TaskReviewFinding[]
}

/**
 * The life of one review:
 * - `running`: the reviewer works.
 * - `done`: the reviewer submitted a review.
 * - `failed`: a request failed, the spending limit was reached, or the
 *   reviewer did not submit within the limit.
 * - `cancelled`: the completion prompt was answered while the review ran.
 */
export type TaskReviewStatus = "running" | "done" | "failed" | "cancelled"

export interface TaskReviewReviewer {
	/** The model family, for example "gpt-6-astra". */
	family: string
	/** The display name of the model. */
	name: string
	/** True if no model of another family was available. */
	sameAsWorking: boolean
	/** The vendor and the ID of the model, so the discussion can use the same model again. */
	vendor?: string
	id?: string
}

/** The part of the review in which a model worked. */
export type TaskReviewPhase = "review" | "answer" | "ruling"

/** One thing that a model did or wrote while it worked, for the review window. */
export interface TaskReviewLogEntry {
	phase: TaskReviewPhase
	/** `step`: a read, a search or a list. It never holds the content of a file. `text`: a message of the model. */
	kind: "step" | "text"
	text: string
}

/** The limits of the log, so the review message stays small. */
export const MAX_REVIEW_LOG_ENTRIES = 200
export const MAX_REVIEW_LOG_TEXT = 2_000

export interface TaskReviewRecord {
	/** The `ts` of the reviewed `completion_result` ask. */
	askTs: number
	status: TaskReviewStatus
	/** A short line about the current step, for example "Reading src/auth.ts". */
	progress?: string
	reviewer?: TaskReviewReviewer
	/** The checkpoint hash at the start of this review. "Review again" diffs from it. */
	startHash?: string
	/** The start of the diff of this review. Undefined means the start of the task. */
	fromHash?: string
	/** True if the review had no diff (checkpoints off or failed). */
	noDiff?: boolean
	/** True if the diff text was shortened to the limit. */
	diffTruncated?: boolean
	review?: TaskReview
	error?: string
	/** True if the completion prompt was answered after the review finished. */
	stale?: boolean
	decision?: TaskReviewVerdict
	/** True after "Reject" restored the files. */
	restored?: boolean
	/** Cost and tokens of the reviewer requests. `consolidateTokenUsage` adds them to the task total. */
	cost: number
	tokensIn: number
	tokensOut: number
	requests: number
	/** The IDs of the points that the user selected. Undefined means the first selection. */
	selected?: string[]
	/** The discussion between the task model and the reviewer. */
	deliberation?: TaskReviewDeliberation
	/** What the models did and wrote, oldest first. A review before 0.2.24 has no log. */
	log?: TaskReviewLogEntry[]
	/** The IDs of the points that "Fix selected" sent to the task model. */
	sentIds?: string[]
	/** The questions of the user about this review, oldest first. */
	questions?: TaskReviewQuestion[]
}

/** The model that answers a question: the reviewer, or the task model (the author). */
export type TaskReviewSpeaker = "reviewer" | "author"

/** A question of the user about one point, or about the full review. */
export interface TaskReviewQuestion {
	/** The ID of the point. Undefined means the full review. */
	pointId?: string
	to: TaskReviewSpeaker
	/** The name of the model that answers. */
	name?: string
	text: string
	status: "running" | "done" | "failed" | "cancelled"
	progress?: string
	answer?: string
	error?: string
	/** The `ts` of the prompt that waited when the question started. See `isReviewStepLive`. */
	promptTs?: number
}

/** The most characters in one question. */
export const MAX_REVIEW_QUESTION_TEXT = 4_000

/**
 * A point of a review: one finding (`F1`, `F2`, ...) or one claim that is not
 * supported or is contradicted (`C1`, `C2`, ...). The number of a claim is its
 * place in the list of all claims.
 */
export interface TaskReviewPoint {
	id: string
	kind: "finding" | "claim"
	severity: "blocking" | "advisory"
	title: string
	detail: string
	file?: string
	line?: number
	suggestion?: string
}

/** The answer of the task model to one point. */
export interface TaskReviewResponse {
	id: string
	position: "agree" | "disagree"
	argument: string
}

/** The ruling of the reviewer on one disputed point. */
export interface TaskReviewRuling {
	id: string
	ruling: "withdrawn" | "stands"
	reason: string
}

export interface TaskReviewDeliberation {
	status: "running" | "done" | "failed" | "cancelled"
	progress?: string
	/** The name of the task model. */
	author?: string
	responses: TaskReviewResponse[]
	rulings: TaskReviewRuling[]
	error?: string
	/** The `ts` of the prompt that waited when the discussion started. See `isReviewStepLive`. */
	promptTs?: number
}

/**
 * The `ts` of the prompt that waits for the user after the task completed:
 * the completion prompt, or the prompt of a completed task that the user
 * opened again. Undefined while the task runs. Only then can the user act on a
 * review.
 */
export function findWaitingPrompt(messages: ClineMessage[]): number | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!
		if (message.type === "say" && (message.say === "task_review" || message.say === "checkpoint_saved")) continue
		const waits =
			message.type === "ask" &&
			!message.partial &&
			(message.ask === "completion_result" || message.ask === "resume_completed_task")
		return waits ? message.ts : undefined
	}
	return undefined
}

/** True if the user continued the task after the completion with this `ts`. Then the files can be different. */
export function hasTaskContinued(messages: ClineMessage[], askTs: number): boolean {
	const index = messages.findIndex((message) => message.ts === askTs)
	return index === -1 || messages.slice(index + 1).some((message) => message.say === "user_feedback")
}

/**
 * True while a discussion or a question runs. After a reload of VS Code, a
 * stored `running` status is not live, because a different prompt waits.
 */
export function isReviewStepLive(
	step: { status: string; promptTs?: number } | undefined,
	waitingTs: number | undefined,
): boolean {
	return step?.status === "running" && step.promptTs !== undefined && step.promptTs === waitingTs
}

/**
 * Replaces the internal IDs of the points (`F1`, `C2`) with the numbers that
 * the user sees. The number of a point is its place in `getReviewPoints`.
 */
export function namePoints(text: string, points: TaskReviewPoint[]): string {
	return text.replace(/\b[FC]\d{1,3}\b/g, (id) => {
		const index = points.findIndex((point) => point.id === id)
		return index === -1 ? id : `point ${index + 1}`
	})
}

/** The points of a review, in the order findings, then claims. */
export function getReviewPoints(review: TaskReview): TaskReviewPoint[] {
	const points: TaskReviewPoint[] = review.findings.map((finding, index) => ({
		id: `F${index + 1}`,
		kind: "finding",
		severity: finding.severity,
		title: finding.title,
		detail: finding.detail,
		file: finding.file,
		line: finding.line,
		suggestion: finding.suggestion,
	}))
	review.claims.forEach((claim, index) => {
		if (claim.status === "supported") return
		points.push({
			id: `C${index + 1}`,
			kind: "claim",
			severity: "blocking",
			title: claim.claim,
			detail: claim.evidence,
		})
	})
	return points
}

/**
 * The selection that the card shows first. Before a discussion: the blocking
 * points. After a discussion: the points that the task model agrees with, and
 * the disputed points that stand.
 */
export function getDefaultSelection(review: TaskReview, deliberation?: TaskReviewDeliberation): string[] {
	const points = getReviewPoints(review)
	if (deliberation?.status !== "done") {
		return points.filter((point) => point.severity === "blocking").map((point) => point.id)
	}
	return points
		.filter((point) => {
			const response = deliberation.responses.find((item) => item.id === point.id)
			if (!response || response.position === "agree") return true
			const ruling = deliberation.rulings.find((item) => item.id === point.id)
			return !ruling || ruling.ruling === "stands"
		})
		.map((point) => point.id)
}

/** The selection of a review: the stored one, or the first selection. */
export function getSelection(record: TaskReviewRecord): string[] {
	if (!record.review) return []
	return record.selected ?? getDefaultSelection(record.review, record.deliberation)
}

export type TaskReviewMode = "off" | "ask" | "auto"

/** The most completed reviews for one task. Failed and cancelled reviews do not count. */
export const MAX_COMPLETED_REVIEWS = 3

/**
 * Selects the reviewer model. A model of another family reviews the work, so
 * the review does not share the blind spots of the working model: a GPT model
 * reviews a Claude model, and a Claude model reviews the other families.
 */

export interface CandidateModel {
	vendor: string
	family: string
	name?: string
	maxInputTokens?: number
}

export interface SelectedReviewer {
	vendor: string
	family: string
	name: string
	/** True if no model of another family was available, or the setting named the working family. */
	sameAsWorking: boolean
}

/**
 * The preferred reviewer models, best first. The first one that the user has
 * in Copilot is used. A family that is not in the list falls back to the model
 * with the largest input limit.
 */
const PREFERRED_REVIEWERS: Record<"claude" | "gpt", readonly string[]> = {
	claude: [
		"claude-opus-5.5",
		"claude-opus-5",
		"claude-sonnet-5.5",
		"claude-sonnet-5",
		"claude-fable-5.2",
		"claude-fable-5.1",
		"claude-fable-5",
		"claude-opus-4.8",
		"claude-sonnet-4.6",
	],
	gpt: [
		"gpt-6.1-sol",
		"gpt-6-sol",
		"gpt-6-astra",
		"gpt-6.1-terra",
		"gpt-6-luna",
		"gpt-5.6-sol",
		"gpt-5.6-terra",
		"gpt-5.5",
		"gpt-5.4",
	],
}

/** The setting value that selects a model of another family. */
export const OTHER_FAMILY = "otherFamily"

function familyGroup(family: string): "claude" | "gpt" | "other" {
	const lower = family.toLowerCase()
	if (lower.startsWith("claude")) return "claude"
	if (lower.startsWith("gpt") || /^o\d/.test(lower)) return "gpt"
	return "other"
}

function pickFrom(group: "claude" | "gpt", candidates: CandidateModel[]): CandidateModel | undefined {
	const inGroup = candidates.filter((model) => familyGroup(model.family) === group)
	for (const family of PREFERRED_REVIEWERS[group]) {
		const match = inGroup.find((model) => model.family.toLowerCase() === family)
		if (match) return match
	}
	return [...inGroup].sort((a, b) => (b.maxInputTokens ?? 0) - (a.maxInputTokens ?? 0))[0]
}

function toSelected(model: CandidateModel, sameAsWorking: boolean): SelectedReviewer {
	return { vendor: model.vendor, family: model.family, name: model.name ?? model.family, sameAsWorking }
}

/**
 * @param working The model that did the task.
 * @param candidates The Copilot models that the user has.
 * @param setting `otherFamily`, or a model family that the user chose.
 */
export function selectReviewer(
	working: CandidateModel,
	candidates: CandidateModel[],
	setting: string = OTHER_FAMILY,
): SelectedReviewer {
	const usable = candidates.filter((model) => model.vendor === working.vendor && !/auto$/i.test(model.family))

	if (setting && setting !== OTHER_FAMILY) {
		const chosen = usable.find((model) => model.family.toLowerCase() === setting.toLowerCase())
		if (chosen) {
			return toSelected(chosen, chosen.family.toLowerCase() === working.family.toLowerCase())
		}
	}

	// Only Copilot gives a choice of families. Other providers review with the
	// working model.
	if (working.vendor === "copilot") {
		const group = familyGroup(working.family)
		const other = group === "claude" ? pickFrom("gpt", usable) : pickFrom("claude", usable)
		if (other) return toSelected(other, false)
	}

	return toSelected(working, true)
}
