import { OTHER_FAMILY, selectReviewer, type CandidateModel } from "../selectReviewer"

const copilot = (family: string, maxInputTokens = 100_000): CandidateModel => ({
	vendor: "copilot",
	family,
	name: family,
	maxInputTokens,
})

describe("selectReviewer", () => {
	const candidates = [
		copilot("claude-sonnet-5"),
		copilot("claude-opus-5.5"),
		copilot("gpt-6-luna"),
		copilot("gpt-6-astra"),
		copilot("copilot-auto"),
	]

	it("selects a GPT model for a Claude model, by the preference list", () => {
		const result = selectReviewer(copilot("claude-opus-5.5"), candidates)
		expect(result).toMatchObject({ family: "gpt-6-astra", sameAsWorking: false })
	})

	it("selects a Claude model for other families", () => {
		expect(selectReviewer(copilot("gpt-6-luna"), candidates).family).toBe("claude-opus-5.5")
		expect(selectReviewer(copilot("gemini-3-pro"), candidates).family).toBe("claude-opus-5.5")
	})

	it("falls back to the largest input limit for a family that is not in the list", () => {
		const result = selectReviewer(copilot("claude-opus-5.5"), [
			copilot("gpt-9-small", 50_000),
			copilot("gpt-9-big", 900_000),
		])
		expect(result.family).toBe("gpt-9-big")
	})

	it("uses the working model when no other family is available", () => {
		const result = selectReviewer(copilot("claude-opus-5.5"), [copilot("claude-sonnet-5"), copilot("copilot-auto")])
		expect(result).toMatchObject({ family: "claude-opus-5.5", sameAsWorking: true })
	})

	it("uses the working model for a provider that is not Copilot", () => {
		const working = { vendor: "anthropic", family: "claude-opus-5.5" }
		expect(selectReviewer(working, [{ vendor: "anthropic", family: "gpt-6-astra" }]).sameAsWorking).toBe(true)
	})

	it("uses the family that the setting names", () => {
		expect(selectReviewer(copilot("claude-opus-5.5"), candidates, "gpt-6-luna").family).toBe("gpt-6-luna")
		const same = selectReviewer(copilot("claude-opus-5.5"), candidates, "claude-opus-5.5")
		expect(same.sameAsWorking).toBe(true)
		expect(selectReviewer(copilot("claude-opus-5.5"), candidates, "missing").family).toBe("gpt-6-astra")
		expect(selectReviewer(copilot("claude-opus-5.5"), candidates, OTHER_FAMILY).family).toBe("gpt-6-astra")
	})
})
