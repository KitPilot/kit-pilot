import type { TaskReview, TaskReviewFinding } from "./types"

/**
 * The system prompt of the reviewer, and the first user message with the
 * inputs.
 */
export const REVIEWER_SYSTEM_PROMPT = `You are a code reviewer. Another AI model did a task in the user's workspace and reported that it is complete. You check that report and the work. You cannot change anything: you can only read, search and list files, then call submit_review once.

WHAT YOU GET
- The user's request.
- The completion summary: what the model says it did. Each statement in it is a claim.
- The todo list of the model, if it kept one.
- The actions: every tool call of the model, with FAILED for a call that did not do its work.
- The diff: the changes in the workspace since the start of the task (or since the last review).

HOW TO REVIEW
1. Check each claim against the actions and the diff.
   - supported: an action that succeeded, or the diff, shows it.
   - not_supported: nothing shows it. For example, the model says it deleted a folder, but no action deleted it.
   - contradicted: the evidence shows the opposite, for example the action FAILED or the file is unchanged.
   Put each claim, short, in claims. A todo item marked completed is a claim too.
2. Credit a change to the model only if an action explains it. The diff can include changes that the user made.
3. The diff leaves out many paths: folders such as .git, .vscode, node_modules, venv, .pytest_cache, __pycache__, bin, build, out, dist and temp; archives and binaries such as .zip, .tar, .gz, .exe and .dll; images, audio and video; data files such as .csv, .db and .sqlite; logs, .env files and files in .gitignore. To check a claim about such a path, use list_files or read_file, and the actions. Do not mark such a claim not_supported only because the diff does not show it.
4. Check that the work does what the user asked. Read the code around a change when you need context.
5. Report defects as findings. blocking: a bug, a false claim, a requirement not met, broken code. advisory: a smaller improvement. Give the file relative to the workspace and the line in the current file. Report at most 10 findings, the most important first.

VERDICT
- approve: the claims are supported and there are no blocking findings.
- changes_requested: there are blocking findings that the model can fix.
- reject: the approach is wrong or harmful, and the changes should be undone.

Be brief and specific. Call submit_review when you are done. Do not write the review as text.`

export interface ReviewPromptInput {
	request: string
	claims: string
	todos: string
	actions: string
	diff: string
	noDiff: boolean
	diffTruncated: boolean
	sinceLastReview: boolean
}

export function buildReviewerMessage(input: ReviewPromptInput): string {
	const diffNote = input.noDiff
		? "No diff is available for this task (checkpoints are off or failed). Use the actions and read the files."
		: [
				input.sinceLastReview
					? "This diff shows only the changes since the last review."
					: "This diff shows the changes since the start of the task.",
				input.diffTruncated ? "The diff was shortened because of its size. Read the files for the rest." : "",
			]
				.filter(Boolean)
				.join(" ")

	return [
		`<request>\n${input.request || "(empty)"}\n</request>`,
		`<completion_summary>\n${input.claims || "(empty)"}\n</completion_summary>`,
		`<todo_list>\n${input.todos || "(none)"}\n</todo_list>`,
		`<actions>\n${input.actions}\n</actions>`,
		`<diff>\n${diffNote}\n${input.noDiff ? "" : input.diff || "(no changes)"}\n</diff>`,
	].join("\n\n")
}

function findingLine(finding: TaskReviewFinding): string {
	const where = finding.line ? `${finding.file}:${finding.line}` : finding.file
	const fix = finding.suggestion ? ` Suggested fix: ${finding.suggestion}` : ""
	return `- ${where}: ${finding.title}. ${finding.detail}${fix}`
}

/**
 * The feedback that "Request changes" sends to the working model: the claims
 * that the reviewer did not accept and the blocking findings.
 */
export function buildChangeRequest(review: TaskReview): string {
	const claims = review.claims.filter((claim) => claim.status !== "supported")
	const blocking = review.findings.filter((finding) => finding.severity === "blocking")

	const parts = ["A second model reviewed your work. Fix these points, then complete the task again."]
	if (claims.length > 0) {
		parts.push(
			"Claims that the actions and the changes do not support:\n" +
				claims
					.map((claim) => `- "${claim.claim}" (${claim.status.replace("_", " ")}): ${claim.evidence}`)
					.join("\n"),
		)
	}
	if (blocking.length > 0) {
		parts.push("Blocking findings:\n" + blocking.map(findingLine).join("\n"))
	}
	if (claims.length === 0 && blocking.length === 0) {
		parts.push(`The reviewer found no blocking problem. Its summary: ${review.summary}`)
	}
	return parts.join("\n\n")
}

/** All findings and claims as text, for "Copy findings". */
export function formatReviewText(review: TaskReview): string {
	const lines = [`Review: ${review.verdict.replace("_", " ")}`, review.summary, ""]
	if (review.claims.length > 0) {
		lines.push("Claims:")
		for (const claim of review.claims)
			lines.push(`- [${claim.status.replace("_", " ")}] ${claim.claim}: ${claim.evidence}`)
		lines.push("")
	}
	if (review.findings.length > 0) {
		lines.push("Findings:")
		for (const finding of review.findings) lines.push(`${findingLine(finding)} (${finding.severity})`)
	}
	return lines.join("\n").trim()
}
