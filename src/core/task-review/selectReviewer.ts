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
