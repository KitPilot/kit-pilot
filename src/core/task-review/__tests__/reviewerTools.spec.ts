import * as path from "path"

import { buildChangeRequest, formatReviewText } from "../prompt"
import { MAX_READ_LINES, checkFindings, parseSubmitReview, resolveInWorkspace, sliceLines } from "../reviewerTools"

describe("reviewer tools", () => {
	it("accepts a valid review and normalizes the paths", () => {
		const result = parseSubmitReview({
			verdict: "changes_requested",
			summary: " The cache is still there. ",
			claims: [{ claim: "Deleted .pytest_cache/", status: "not_supported", evidence: "No action deleted it." }],
			findings: [
				{ severity: "blocking", file: ".\\src\\a.ts", line: 4, title: "Bug", detail: "Wrong" },
				{ severity: "advisory", file: "./b.ts", line: -2, title: "Style", detail: "" },
			],
		})
		expect("review" in result).toBe(true)
		if (!("review" in result)) return
		expect(result.review.summary).toBe("The cache is still there.")
		expect(result.review.findings[0].file).toBe("src/a.ts")
		expect(result.review.findings[1]).toMatchObject({ file: "b.ts", line: undefined })
	})

	it("rejects a review with a wrong verdict or a bad claim", () => {
		expect(parseSubmitReview({ verdict: "maybe", summary: "x", claims: [], findings: [] })).toHaveProperty("error")
		expect(parseSubmitReview({ verdict: "approve", summary: "", claims: [], findings: [] })).toHaveProperty("error")
		expect(
			parseSubmitReview({
				verdict: "approve",
				summary: "x",
				claims: [{ claim: "a", status: "true" }],
				findings: [],
			}),
		).toHaveProperty("error")
		expect(parseSubmitReview({ verdict: "approve", summary: "x" })).toHaveProperty("error")
	})

	it("accepts paths in the workspace only", () => {
		const cwd = path.resolve("/work/project")
		expect(resolveInWorkspace(cwd, "src/a.ts")).toBe(path.join(cwd, "src/a.ts"))
		expect(resolveInWorkspace(cwd, ".")).toBe(cwd)
		expect(resolveInWorkspace(cwd, "../other/secret")).toBeUndefined()
		expect(resolveInWorkspace(cwd, path.resolve("/etc/passwd"))).toBeUndefined()
		expect(resolveInWorkspace(cwd, "")).toBeUndefined()
	})

	it("numbers the lines and stops at the line limit", () => {
		const content = Array.from({ length: MAX_READ_LINES + 50 }, (_, i) => `line ${i + 1}`).join("\n")
		const first = sliceLines(content)
		expect(first.text.startsWith("1 | line 1\n")).toBe(true)
		expect(first.end).toBe(MAX_READ_LINES)
		expect(first.total).toBe(MAX_READ_LINES + 50)
		const second = sliceLines(content, MAX_READ_LINES + 1)
		expect(second.text.startsWith(`${MAX_READ_LINES + 1} | `)).toBe(true)
		expect(second.end).toBe(MAX_READ_LINES + 50)
	})

	it("checks findings against the files", () => {
		const findings = checkFindings(
			[
				{ severity: "blocking", file: "missing.ts", line: 3, title: "a", detail: "" },
				{ severity: "blocking", file: "short.ts", line: 99, title: "b", detail: "" },
				{ severity: "advisory", file: "short.ts", title: "c", detail: "" },
			],
			(file) => (file === "short.ts" ? 10 : undefined),
		)
		expect(findings[0].linkable).toBe(false)
		expect(findings[1]).toMatchObject({ linkable: true, line: 10 })
		expect(findings[2]).toMatchObject({ linkable: true, line: undefined })
	})

	it("sends the unsupported claims and the blocking findings only", () => {
		const text = buildChangeRequest({
			verdict: "changes_requested",
			summary: "s",
			claims: [
				{ claim: "Deleted the cache", status: "not_supported", evidence: "No action did it." },
				{ claim: "Read the file", status: "supported", evidence: "Action 2." },
			],
			findings: [
				{ severity: "blocking", file: "a.ts", line: 3, title: "Bug", detail: "It breaks." },
				{ severity: "advisory", file: "b.ts", title: "Style", detail: "Minor." },
			],
		})
		expect(text).toContain("Deleted the cache")
		expect(text).not.toContain("Read the file")
		expect(text).toContain("a.ts:3: Bug")
		expect(text).not.toContain("Style")
	})

	it("formats the review for the clipboard", () => {
		const text = formatReviewText({
			verdict: "approve",
			summary: "Good.",
			claims: [],
			findings: [{ severity: "advisory", file: "a.ts", title: "Name", detail: "Rename it." }],
		})
		expect(text).toContain("Review: approve")
		expect(text).toContain("a.ts: Name")
	})
})
