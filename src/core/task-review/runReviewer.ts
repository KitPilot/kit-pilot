import type OpenAI from "openai"

import type { ApiHandlerCreateMessageMetadata } from "../../api"
import type { ApiStream } from "../../api/transform/stream"

import { REVIEWER_SYSTEM_PROMPT } from "./prompt"
import {
	MAX_READ_CHARS,
	MAX_TOTAL_READ_CHARS,
	REVIEWER_TOOLS,
	isInside,
	parseSubmitReview,
	resolveInWorkspace,
	sliceLines,
} from "./reviewerTools"
import { MAX_REVIEW_REQUESTS, type TaskReview } from "./types"

/**
 * The loop of the reviewer: send the inputs, run the read-only tools that the
 * reviewer calls, and stop when it calls `submit_review`. It does not depend
 * on `Task` or on VS Code, so it can be tested with fakes.
 */

export interface ReviewerHandler {
	createMessage(systemPrompt: string, messages: any[], metadata?: ApiHandlerCreateMessageMetadata): ApiStream
}

export interface ReviewerWorkspace {
	cwd: string
	/** False if `.kitpilotignore` blocks the path. */
	isAllowed(absolutePath: string): boolean
	/** The path with all symbolic links resolved. Rejects if the path does not exist. */
	realPath(absolutePath: string): Promise<string>
	readFile(absolutePath: string): Promise<string>
	searchFiles(absoluteDir: string, regex: string, filePattern?: string): Promise<string>
	listFiles(absoluteDir: string, recursive: boolean): Promise<string>
}

export interface RequestUsage {
	inputTokens: number
	outputTokens: number
	cacheReadTokens?: number
	cacheWriteTokens?: number
	totalCost?: number
}

/** The tool that ends a loop, and the check of its arguments. */
export interface SubmitTool<T> {
	name: string
	parse(args: unknown): { value: T } | { error: string }
}

export interface RunAgentOptions<T> extends RunReviewerOptions {
	systemPrompt: string
	/** The read-only tools and the submit tool. */
	tools: OpenAI.Chat.ChatCompletionTool[]
	submit?: SubmitTool<T>
	/** Without a submit tool: makes the result from the text of a message that has no tool call. */
	acceptText?(text: string): T
	/** The text of the error when the model does not submit, for example "The reviewer did not submit a review". */
	noSubmitError: string
}

export type RunAgentResult<T> =
	| { outcome: "done"; value: T }
	| { outcome: "stopped"; reason: string }
	| { outcome: "failed"; error: string }

export interface RunReviewerOptions {
	handler: ReviewerHandler
	workspace: ReviewerWorkspace
	taskId: string
	firstMessage: string
	/** Called before each request. Returns a reason to stop, or undefined to go on. */
	shouldStop(): Promise<string | undefined>
	/** True when the review must stop at once, also during a request. */
	isCancelled?(): boolean
	/** Called after each request with its usage. */
	onUsage(usage: RequestUsage): void
	onProgress(progress: string): void
	/** Called with the text that the model writes next to its tool calls. */
	onText?(text: string): void
	maxRequests?: number
}

export type RunReviewerResult =
	| { outcome: "done"; review: TaskReview }
	| { outcome: "stopped"; reason: string }
	| { outcome: "failed"; error: string }

interface ToolCall {
	id: string
	name: string
	input: Record<string, unknown>
}

function parseArguments(text: string): Record<string, unknown> {
	try {
		const value = JSON.parse(text || "{}")
		return value && typeof value === "object" ? value : {}
	} catch {
		return {}
	}
}

async function runReadTool(
	call: ToolCall,
	workspace: ReviewerWorkspace,
	budget: { readChars: number },
	onProgress: (progress: string) => void,
): Promise<string> {
	const requested = String(call.input.path ?? "")
	const absolute = resolveInWorkspace(workspace.cwd, requested)
	if (!absolute) return `Error: ${requested || "(empty)"} is not a path inside the workspace.`
	if (!workspace.isAllowed(absolute)) return `Error: .kitpilotignore blocks ${requested}.`

	try {
		// A symbolic link in the workspace can point outside it. Check the real path too.
		let real: string
		try {
			real = await workspace.realPath(absolute)
		} catch {
			return `Error: ${requested} does not exist.`
		}
		const realRoot = await workspace.realPath(workspace.cwd)
		if (!isInside(realRoot, real)) return `Error: ${requested} is not a path inside the workspace.`
		if (!workspace.isAllowed(real)) return `Error: .kitpilotignore blocks ${requested}.`

		switch (call.name) {
			case "read_file": {
				const remaining = MAX_TOTAL_READ_CHARS - budget.readChars
				if (remaining <= 0) {
					return "Error: the reading budget of this review is used up. Submit the review with what you know."
				}
				onProgress(`Reading ${requested}`)
				const content = await workspace.readFile(real)
				const { text, total, end } = sliceLines(
					content,
					Number(call.input.start_line) || 1,
					Math.min(MAX_READ_CHARS, remaining),
				)
				budget.readChars += text.length
				if (!text && end < total) {
					return `Error: line ${end + 1} of ${requested} is longer than the remaining reading limit.`
				}
				const more =
					end < total
						? `\n[Lines ${end + 1}-${total} not shown. Call read_file with start_line ${end + 1}.]`
						: ""
				return `${requested} (${total} lines)\n${text}${more}`
			}
			case "search_files": {
				onProgress(`Searching ${requested} for ${String(call.input.regex ?? "")}`)
				const result = await workspace.searchFiles(
					real,
					String(call.input.regex ?? ""),
					typeof call.input.file_pattern === "string" ? call.input.file_pattern : undefined,
				)
				return result || "No matches."
			}
			case "list_files": {
				onProgress(`Listing ${requested}`)
				const result = await workspace.listFiles(real, call.input.recursive === true)
				return result || "No files."
			}
			default:
				return `Error: ${call.name} is not a tool of the reviewer.`
		}
	} catch (error) {
		return `Error: ${error instanceof Error ? error.message : String(error)}`
	}
}

export async function runAgent<T>(options: RunAgentOptions<T>): Promise<RunAgentResult<T>> {
	const { handler, workspace, onProgress } = options
	const maxRequests = options.maxRequests ?? MAX_REVIEW_REQUESTS
	const messages: any[] = [{ role: "user", content: [{ type: "text", text: options.firstMessage }] }]
	const budget = { readChars: 0 }

	for (let request = 1; request <= maxRequests; request++) {
		const stopReason = await options.shouldStop()
		if (stopReason) return { outcome: "stopped", reason: stopReason }

		let text = ""
		const calls: ToolCall[] = []
		try {
			const stream = handler.createMessage(options.systemPrompt, messages, {
				taskId: options.taskId,
				purpose: "review",
				tools: options.tools,
			})
			for await (const chunk of stream) {
				if (options.isCancelled?.()) break
				if (chunk.type === "text") {
					text += chunk.text
				} else if (chunk.type === "tool_call") {
					calls.push({ id: chunk.id, name: chunk.name, input: parseArguments(chunk.arguments) })
				} else if (chunk.type === "usage") {
					options.onUsage({
						inputTokens: chunk.inputTokens,
						outputTokens: chunk.outputTokens,
						cacheReadTokens: chunk.cacheReadTokens,
						cacheWriteTokens: chunk.cacheWriteTokens,
						totalCost: chunk.totalCost,
					})
				}
			}
		} catch (error) {
			return { outcome: "failed", error: error instanceof Error ? error.message : String(error) }
		}
		if (options.isCancelled?.()) return { outcome: "stopped", reason: "cancelled" }

		if (calls.length === 0 && text.trim() && options.acceptText) {
			return { outcome: "done", value: options.acceptText(text.trim()) }
		}
		if (text.trim()) options.onText?.(text.trim())

		const assistant: any[] = []
		if (text.trim()) assistant.push({ type: "text", text })
		for (const call of calls) assistant.push({ type: "tool_use", id: call.id, name: call.name, input: call.input })
		messages.push({
			role: "assistant",
			content: assistant.length > 0 ? assistant : [{ type: "text", text: "(empty)" }],
		})

		if (calls.length === 0) {
			const reminder = options.submit
				? `Use the tools. When you are done, call ${options.submit.name}.`
				: "Write your answer as text."
			messages.push({ role: "user", content: [{ type: "text", text: reminder }] })
			continue
		}

		const results: any[] = []
		for (const call of calls) {
			if (options.submit && call.name === options.submit.name) {
				const parsed = options.submit.parse(call.input)
				if ("value" in parsed) return { outcome: "done", value: parsed.value }
				results.push({
					type: "tool_result",
					tool_use_id: call.id,
					content: `Error: ${parsed.error} Call ${options.submit.name} again.`,
				})
				continue
			}
			if (options.isCancelled?.()) return { outcome: "stopped", reason: "cancelled" }
			const content = await runReadTool(call, workspace, budget, onProgress)
			results.push({ type: "tool_result", tool_use_id: call.id, content })
		}
		messages.push({ role: "user", content: results })
	}

	return { outcome: "failed", error: `${options.noSubmitError} within ${maxRequests} requests.` }
}

/** The loop of the reviewer: it ends with `submit_review`. */
export async function runReviewer(options: RunReviewerOptions): Promise<RunReviewerResult> {
	const result = await runAgent({
		...options,
		systemPrompt: REVIEWER_SYSTEM_PROMPT,
		tools: REVIEWER_TOOLS,
		submit: {
			name: "submit_review",
			parse: (args) => {
				const parsed = parseSubmitReview(args)
				return "review" in parsed ? { value: parsed.review } : parsed
			},
		},
		noSubmitError: "The reviewer did not submit a review",
	})
	return result.outcome === "done" ? { outcome: "done", review: result.value } : result
}
