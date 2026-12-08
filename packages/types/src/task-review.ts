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
}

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
}

export type TaskReviewMode = "off" | "ask" | "auto"

/** The most completed reviews for one task. Failed and cancelled reviews do not count. */
export const MAX_COMPLETED_REVIEWS = 3
