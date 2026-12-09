import * as path from "path"
import * as vscode from "vscode"

import type { TaskReviewFinding } from "./types"

export const REVIEW_COMMENT_CONTROLLER_ID = "kitpilot-review"

/** The URI of the workspace file of a finding. The review diff uses the same URI on its modified side. */
export function findingUri(cwd: string, file: string): vscode.Uri {
	return vscode.Uri.file(path.resolve(cwd, file))
}

function commentBody(finding: TaskReviewFinding): vscode.MarkdownString {
	const parts = [`**${finding.title}** (${finding.severity})`, finding.detail]
	if (finding.suggestion) parts.push(`Suggested fix: ${finding.suggestion}`)
	const body = new vscode.MarkdownString(parts.filter(Boolean).join("\n\n"))
	body.supportHtml = false
	return body
}

/**
 * Shows the findings of a review as comment threads on the workspace files.
 * The threads are read-only. Each thread has a Resolve action. A new review or
 * a new task removes the old threads.
 */
export class ReviewComments implements vscode.Disposable {
	private readonly controller: vscode.CommentController
	private threads: vscode.CommentThread[] = []
	private ownerTaskId?: string

	constructor() {
		this.controller = vscode.comments.createCommentController(REVIEW_COMMENT_CONTROLLER_ID, "KitPilot review")
	}

	/** Replaces the threads with one thread for each linkable finding. */
	show(taskId: string, cwd: string, findings: TaskReviewFinding[]): void {
		this.clear()
		this.ownerTaskId = taskId
		for (const finding of findings) {
			// checkFindings sets linkable only for an existing file inside the workspace.
			if (finding.linkable !== true) continue
			const line = Math.max(0, (finding.line ?? 1) - 1)
			const comment: vscode.Comment = {
				body: commentBody(finding),
				mode: vscode.CommentMode.Preview,
				author: { name: "KitPilot review" },
			}
			const thread = this.controller.createCommentThread(
				findingUri(cwd, finding.file),
				new vscode.Range(line, 0, line, 0),
				[comment],
			)
			thread.canReply = false
			thread.label = finding.severity === "blocking" ? "Blocking" : "Advisory"
			thread.contextValue = "open"
			thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded
			this.threads.push(thread)
		}
	}

	resolve(thread: vscode.CommentThread): void {
		thread.state = vscode.CommentThreadState.Resolved
		thread.contextValue = "resolved"
		thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed
	}

	/** Removes the threads. With a task ID, removes them only if they belong to a different task. */
	clear(keepTaskId?: string): void {
		if (keepTaskId !== undefined && keepTaskId === this.ownerTaskId) return
		for (const thread of this.threads) thread.dispose()
		this.threads = []
		this.ownerTaskId = undefined
	}

	dispose(): void {
		this.clear()
		this.controller.dispose()
	}
}

let shared: ReviewComments | undefined

/** One comment controller for all KitPilot windows of the extension host. */
export function getReviewComments(): ReviewComments {
	shared ??= new ReviewComments()
	return shared
}

/** Removes the threads of a different task. Does nothing if no review showed threads. */
export function clearReviewComments(keepTaskId?: string): void {
	shared?.clear(keepTaskId)
}
