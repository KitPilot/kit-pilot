import * as path from "path"
import type OpenAI from "openai"

import type { TaskReview, TaskReviewClaim, TaskReviewFinding, TaskReviewVerdict } from "./types"

/**
 * The tools of the reviewer: three read-only tools and `submit_review`. The
 * reviewer cannot edit files, run commands, change modes or save memories.
 */

/** The most lines that one `read_file` call returns. */
export const MAX_READ_LINES = 400
/** The most characters that one `read_file` call returns. */
export const MAX_READ_CHARS = 40_000
/** The most characters that all `read_file` calls of one review return together. */
export const MAX_TOTAL_READ_CHARS = 300_000

function fn(
	name: string,
	description: string,
	properties: Record<string, unknown>,
	required: string[],
): OpenAI.Chat.ChatCompletionTool {
	return {
		type: "function",
		function: {
			name,
			description,
			parameters: { type: "object", properties, required, additionalProperties: false },
		},
	}
}

export const REVIEWER_TOOLS: OpenAI.Chat.ChatCompletionTool[] = [
	fn(
		"read_file",
		`Read a text file in the workspace. Returns at most ${MAX_READ_LINES} lines, with line numbers.`,
		{
			path: { type: "string", description: "Path relative to the workspace." },
			start_line: { type: "integer", description: "First line to read (1-based). Default 1." },
		},
		["path"],
	),
	fn(
		"search_files",
		"Search the files under a folder in the workspace with a regular expression.",
		{
			path: { type: "string", description: "Folder relative to the workspace. Use . for the whole workspace." },
			regex: { type: "string", description: "Rust regular expression." },
			file_pattern: { type: "string", description: "Optional glob, for example *.ts." },
		},
		["path", "regex"],
	),
	fn(
		"list_files",
		"List the files in a folder in the workspace. Use it to check whether a file or folder exists.",
		{
			path: { type: "string", description: "Folder relative to the workspace." },
			recursive: { type: "boolean", description: "List the subfolders too. Default false." },
		},
		["path"],
	),
	fn(
		"submit_review",
		"Submit the review. Call it once, when the review is complete.",
		{
			verdict: { type: "string", enum: ["approve", "changes_requested", "reject"] },
			summary: { type: "string", description: "Two or three sentences for the user." },
			claims: {
				type: "array",
				items: {
					type: "object",
					properties: {
						claim: { type: "string" },
						status: { type: "string", enum: ["supported", "not_supported", "contradicted"] },
						evidence: { type: "string" },
					},
					required: ["claim", "status", "evidence"],
					additionalProperties: false,
				},
			},
			findings: {
				type: "array",
				items: {
					type: "object",
					properties: {
						severity: { type: "string", enum: ["blocking", "advisory"] },
						file: { type: "string", description: "Path relative to the workspace." },
						line: { type: "integer", description: "Line in the current file (1-based)." },
						title: { type: "string" },
						detail: { type: "string" },
						suggestion: { type: "string" },
					},
					required: ["severity", "file", "title", "detail"],
					additionalProperties: false,
				},
			},
		},
		["verdict", "summary", "claims", "findings"],
	),
]

const VERDICTS: readonly TaskReviewVerdict[] = ["approve", "changes_requested", "reject"]
const CLAIM_STATUSES = ["supported", "not_supported", "contradicted"] as const

/**
 * Checks the arguments of `submit_review`. Returns the review, or an error
 * message for the reviewer.
 */
export function parseSubmitReview(args: unknown): { review: TaskReview } | { error: string } {
	const input = (args ?? {}) as Record<string, unknown>
	if (!VERDICTS.includes(input.verdict as TaskReviewVerdict)) {
		return { error: `verdict must be one of ${VERDICTS.join(", ")}.` }
	}
	if (typeof input.summary !== "string" || !input.summary.trim()) {
		return { error: "summary must be a non-empty string." }
	}
	if (!Array.isArray(input.claims) || !Array.isArray(input.findings)) {
		return { error: "claims and findings must be arrays (they can be empty)." }
	}

	const claims: TaskReviewClaim[] = []
	for (const raw of input.claims as Array<Record<string, unknown>>) {
		if (typeof raw?.claim !== "string" || !CLAIM_STATUSES.includes(raw.status as never)) {
			return { error: "Each claim needs claim (string), status and evidence." }
		}
		claims.push({
			claim: raw.claim,
			status: raw.status as TaskReviewClaim["status"],
			evidence: String(raw.evidence ?? ""),
		})
	}

	const findings: TaskReviewFinding[] = []
	for (const raw of input.findings as Array<Record<string, unknown>>) {
		if (
			(raw?.severity !== "blocking" && raw?.severity !== "advisory") ||
			typeof raw.file !== "string" ||
			typeof raw.title !== "string"
		) {
			return { error: "Each finding needs severity (blocking or advisory), file and title." }
		}
		const line = Number(raw.line)
		findings.push({
			severity: raw.severity,
			file: raw.file.replace(/\\/g, "/").replace(/^\.\//, ""),
			line: Number.isInteger(line) && line > 0 ? line : undefined,
			title: raw.title,
			detail: String(raw.detail ?? ""),
			suggestion: typeof raw.suggestion === "string" && raw.suggestion.trim() ? raw.suggestion : undefined,
		})
	}

	return { review: { verdict: input.verdict as TaskReviewVerdict, summary: input.summary.trim(), claims, findings } }
}

/**
 * Resolves a path that the reviewer gave. Returns undefined if the path is
 * outside the workspace.
 */
export function resolveInWorkspace(cwd: string, requested: string): string | undefined {
	if (typeof requested !== "string" || !requested.trim()) return undefined
	const absolute = path.resolve(cwd, requested)
	return isInside(cwd, absolute) ? absolute : undefined
}

/** True if `target` is `root` or a path under it. */
export function isInside(root: string, target: string): boolean {
	const relative = path.relative(root, target)
	return !relative.startsWith("..") && !path.isAbsolute(relative)
}

/**
 * Numbers the lines of a file and returns at most `MAX_READ_LINES` lines from
 * `startLine`, and at most `maxChars` characters of numbered lines.
 */
export function sliceLines(
	content: string,
	startLine = 1,
	maxChars = MAX_READ_CHARS,
): { text: string; total: number; end: number } {
	const lines = content.split(/\r?\n/)
	const start = Math.max(1, Math.floor(startLine))
	const end = Math.min(lines.length, start + MAX_READ_LINES - 1)
	let text = ""
	for (let n = start; n <= end; n++) {
		const next = `${n} | ${lines[n - 1]}\n`
		// The caller tells the reader which lines are not shown.
		if (text.length + next.length > maxChars) return { text, total: lines.length, end: n - 1 }
		text += next
	}
	return { text, total: lines.length, end }
}

/**
 * Checks each finding against the workspace: a file that does not exist gets
 * no link, and a line past the end of the file is set to the last line.
 */
export function checkFindings(
	findings: TaskReviewFinding[],
	lineCount: (relativePath: string) => number | undefined,
): TaskReviewFinding[] {
	return findings.map((finding) => {
		const count = lineCount(finding.file)
		if (count === undefined) return { ...finding, linkable: false }
		const line = finding.line === undefined ? undefined : Math.min(finding.line, Math.max(1, count))
		return { ...finding, line, linkable: true }
	})
}
