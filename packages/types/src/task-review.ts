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
