import { getDefaultSelection, getReviewPoints, getSelection, type TaskReview } from "@kit-pilot/types"

import { buildFixRequest, parseSubmitResponse, parseSubmitRulings } from "../deliberation"

const review: TaskReview = {
	verdict: "changes_requested",
	summary: "Two problems.",
	claims: [
		{ claim: "Read the config", status: "supported", evidence: "Action 1." },
		{ claim: "Deleted .pytest_cache/", status: "not_supported", evidence: "No action deleted it." },
	],
	findings: [
		{ severity: "blocking", file: "a.ts", line: 3, title: "Wrong import", detail: "The path is wrong." },
		{ severity: "advisory", file: "b.ts", title: "Long name", detail: "Rename it.", suggestion: "Use n." },
	],
}

describe("review points", () => {
	it("numbers findings, and claims by their place in all claims", () => {
		expect(getReviewPoints(review).map((point) => point.id)).toEqual(["F1", "F2", "C2"])
	})

	it("selects the blocking points first, and follows the discussion after it", () => {
		expect(getDefaultSelection(review)).toEqual(["F1", "C2"])
		const deliberation = {
			status: "done" as const,
			responses: [
				{ id: "F1", position: "agree" as const, argument: "Yes." },
				{ id: "F2", position: "disagree" as const, argument: "The name is the API name." },
				{ id: "C2", position: "disagree" as const, argument: "The command deleted it." },
			],
			rulings: [
				{ id: "F2", ruling: "withdrawn" as const, reason: "Checked the API." },
				{ id: "C2", ruling: "stands" as const, reason: "No command deleted it." },
			],
		}
		expect(getDefaultSelection(review, deliberation)).toEqual(["F1", "C2"])
		expect(getSelection({ review, deliberation, selected: ["F2"] } as any)).toEqual(["F2"])
	})
})

describe("discussion arguments", () => {
	it("ignores unknown IDs and treats a missing answer as agreed", () => {
		const result = parseSubmitResponse(
			{
				responses: [
					{ id: "f1", position: "disagree", argument: "a.ts:3 is correct." },
					{ id: "X9", position: "disagree", argument: "?" },
				],
			},
			["F1", "F2"],
		)
		expect(result).toEqual({
			value: [
				{ id: "F1", position: "disagree", argument: "a.ts:3 is correct." },
				{ id: "F2", position: "agree", argument: "(No answer.)" },
			],
		})
		expect(parseSubmitResponse({ responses: "no" }, ["F1"])).toHaveProperty("error")
	})

	it("treats a disputed point without a ruling as standing", () => {
		const result = parseSubmitRulings({ rulings: [{ id: "F1", ruling: "withdrawn", reason: "Right." }] }, [
			"F1",
			"C2",
		])
		expect(result).toEqual({
			value: [
				{ id: "F1", ruling: "withdrawn", reason: "Right." },
				{ id: "C2", ruling: "stands", reason: "(No ruling.)" },
			],
		})
	})
})

describe("buildFixRequest", () => {
	it("sends only the selected points, with their discussion", () => {
		const points = getReviewPoints(review)
		const text = buildFixRequest(review, points, ["F1", "C2"], {
			status: "done",
			responses: [{ id: "C2", position: "disagree", argument: "The command deleted it." }],
			rulings: [{ id: "C2", ruling: "stands", reason: "No command deleted it." }],
		})
		expect(text).toContain("Point 1 a.ts:3: Wrong import")
		expect(text).toContain('Point 3: Claim not supported: "Deleted .pytest_cache/"')
		expect(text).toContain("You disagreed: The command deleted it.")
		expect(text).toContain("the point stands: No command deleted it.")
		expect(text).not.toContain("Long name")
	})
})
