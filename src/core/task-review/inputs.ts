import { createTwoFilesPatch } from "diff"

import { MAX_DIFF_CHARS } from "./types"

/**
 * Collects what the reviewer reads: the request, the claims, the actions and
 * the changes. All functions here are pure, so they are easy to test.
 */

/** A message of the task API history, in the Anthropic format. */
export interface HistoryMessage {
	role: "user" | "assistant"
	content: string | Array<Record<string, any>>
}

export interface ReviewAction {
	tool: string
	/** The arguments, shortened. */
	args: string
	failed: boolean
	/** The start of the result, shortened. */
	result: string
}

export interface DiffChange {
	relative: string
	before: string
	after: string
	/** False if the file is not in the working tree any more. */
	exists: boolean
}

const MAX_ARGS_CHARS = 400
const MAX_RESULT_CHARS = 300
const MAX_ACTIONS = 200

function shorten(text: string, max: number): string {
	const clean = text.replace(/\s+/g, " ").trim()
	return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

function blocks(message: HistoryMessage): Array<Record<string, any>> {
	return Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }]
}

function resultText(block: Record<string, any>): string {
	const content = block.content
	if (typeof content === "string") return content
	if (Array.isArray(content)) {
		return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join(" ")
	}
	return ""
}

/**
 * True if a tool result shows that the tool did not do its work: an error, or
 * a denial by the user or by the auto-approval rules.
 */
export function isFailedToolResult(block: Record<string, any>): boolean {
	if (block.is_error === true) return true
	const text = resultText(block).trim()
	if (/"status"\s*:\s*"(error|denied)"/.test(text)) return true
	return /^(error\b|\[error\]|<error>)/i.test(text) || /^The user denied this operation/i.test(text)
}

/** The user text of the first user message of the task. */
export function getTaskRequest(history: HistoryMessage[]): string {
	const first = history.find((message) => message.role === "user")
	if (!first) return ""
	const text = blocks(first)
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text as string)
		.join("\n")
	const match = /<user_message>([\s\S]*?)<\/user_message>/.exec(text)
	return (match ? match[1] : text).trim()
}

/** The `result` of the last `attempt_completion` call. */
export function getCompletionClaims(history: HistoryMessage[]): string {
	for (let i = history.length - 1; i >= 0; i--) {
		const message = history[i]
		if (message.role !== "assistant") continue
		const call = [...blocks(message)]
			.reverse()
			.find((block) => block.type === "tool_use" && block.name === "attempt_completion")
		if (call) return String(call.input?.result ?? "").trim()
	}
	return ""
}

/** Each tool call of the task, with its result. `attempt_completion` is left out. */
export function getActions(history: HistoryMessage[]): ReviewAction[] {
	const results = new Map<string, Record<string, any>>()
	for (const message of history) {
		if (message.role !== "user") continue
		for (const block of blocks(message)) {
			if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
				results.set(block.tool_use_id, block)
			}
		}
	}

	const actions: ReviewAction[] = []
	for (const message of history) {
		if (message.role !== "assistant") continue
		for (const block of blocks(message)) {
			if (block.type !== "tool_use" || block.name === "attempt_completion") continue
			const result = results.get(block.id)
			actions.push({
				tool: String(block.name),
				args: shorten(JSON.stringify(block.input ?? {}), MAX_ARGS_CHARS),
				failed: result ? isFailedToolResult(result) : false,
				result: result ? shorten(resultText(result), MAX_RESULT_CHARS) : "(no result)",
			})
		}
	}
	// Keep the most recent actions if there are very many.
	return actions.length > MAX_ACTIONS ? actions.slice(-MAX_ACTIONS) : actions
}

/**
 * Formats the changes as unified diffs. A file diff that does not fit in the
 * limit is shortened, and the reviewer can read the file.
 */
export function formatDiff(changes: DiffChange[], limit = MAX_DIFF_CHARS): { text: string; truncated: boolean } {
	let text = ""
	let truncated = false
	for (const change of changes) {
		const header = change.exists ? change.relative : `${change.relative} (deleted)`
		const patch = createTwoFilesPatch(
			`a/${change.relative}`,
			`b/${change.relative}`,
			change.before,
			change.after,
			header,
			"",
			{
				context: 3,
			},
		)
		const remaining = limit - text.length
		if (remaining <= 0) {
			truncated = true
			text += `\n[Diff of ${change.relative} left out because of the size limit. Read the file.]\n`
			continue
		}
		if (patch.length > remaining) {
			truncated = true
			text += `${patch.slice(0, remaining)}\n[Diff of ${change.relative} shortened because of the size limit. Read the file.]\n`
			continue
		}
		text += patch
	}
	return { text, truncated }
}

/** Formats the actions as a numbered list for the reviewer. */
export function formatActions(actions: ReviewAction[]): string {
	if (actions.length === 0) return "(The model called no tools.)"
	return actions
		.map(
			(action, index) =>
				`${index + 1}. ${action.tool} ${action.args}\n   ${action.failed ? "FAILED" : "result"}: ${action.result}`,
		)
		.join("\n")
}
