/**
 * The limits of the task review. The shared types are in `@kit-pilot/types`.
 */

export type {
	TaskReview,
	TaskReviewClaim,
	TaskReviewClaimStatus,
	TaskReviewFinding,
	TaskReviewMode,
	TaskReviewRecord,
	TaskReviewReviewer,
	TaskReviewStatus,
	TaskReviewVerdict,
} from "@kit-pilot/types"
export { MAX_COMPLETED_REVIEWS } from "@kit-pilot/types"

/** The most model requests in one review. */
export const MAX_REVIEW_REQUESTS = 12

/** The most characters of diff text in the reviewer input. */
export const MAX_DIFF_CHARS = 60_000
