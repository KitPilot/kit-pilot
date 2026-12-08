import {
	formatActions,
	formatDiff,
	getActions,
	getCompletionClaims,
	getTaskRequest,
	isFailedToolResult,
	type HistoryMessage,
} from "../inputs"

const history: HistoryMessage[] = [
	{ role: "user", content: [{ type: "text", text: "<user_message>\nClean the cache folders\n</user_message>" }] },
	{
		role: "assistant",
		content: [{ type: "tool_use", id: "t1", name: "execute_command", input: { command: "rm -rf .pytest_cache" } }],
	},
	{ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "The user denied this operation." }] },
	{
		role: "assistant",
		content: [{ type: "tool_use", id: "t2", name: "read_file", input: { path: "README.md" } }],
	},
	{
		role: "user",
		content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "# Readme" }] }],
	},
	{
		role: "assistant",
		content: [
			{ type: "text", text: "Done." },
			{ type: "tool_use", id: "t3", name: "attempt_completion", input: { result: "Deleted .pytest_cache/." } },
		],
	},
]

describe("task review inputs", () => {
	it("gets the request from the first user message", () => {
		expect(getTaskRequest(history)).toBe("Clean the cache folders")
		expect(getTaskRequest([{ role: "user", content: "plain text" }])).toBe("plain text")
		expect(getTaskRequest([])).toBe("")
	})

	it("gets the claims from the last attempt_completion", () => {
		expect(getCompletionClaims(history)).toBe("Deleted .pytest_cache/.")
	})

	it("lists the actions with failures and leaves out attempt_completion", () => {
		const actions = getActions(history)
		expect(actions.map((action) => action.tool)).toEqual(["execute_command", "read_file"])
		expect(actions[0].failed).toBe(true)
		expect(actions[1].failed).toBe(false)
		expect(actions[1].result).toBe("# Readme")
		expect(formatActions(actions)).toContain("FAILED")
		expect(formatActions([])).toContain("no tools")
	})

	it("detects failed tool results", () => {
		expect(isFailedToolResult({ is_error: true, content: "x" })).toBe(true)
		expect(isFailedToolResult({ content: '{"status":"denied"}' })).toBe(true)
		expect(isFailedToolResult({ content: "Error: no such file" })).toBe(true)
		expect(isFailedToolResult({ content: "<error>bad</error>" })).toBe(true)
		expect(isFailedToolResult({ content: "Command executed. Exit code 0" })).toBe(false)
	})

	it("keeps the most recent 200 actions", () => {
		const many: HistoryMessage[] = []
		for (let i = 0; i < 250; i++) {
			many.push({ role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: `tool${i}`, input: {} }] })
		}
		const actions = getActions(many)
		expect(actions).toHaveLength(200)
		expect(actions[0].tool).toBe("tool50")
	})

	it("formats the diff and marks deleted files", () => {
		const { text, truncated } = formatDiff([
			{ relative: "a.ts", before: "one\n", after: "two\n", exists: true },
			{ relative: "b.ts", before: "gone\n", after: "", exists: false },
		])
		expect(truncated).toBe(false)
		expect(text).toContain("-one")
		expect(text).toContain("+two")
		expect(text).toContain("b.ts (deleted)")
	})

	it("shortens the diff at the limit and names the files that are left out", () => {
		const big = "x\n".repeat(1000)
		const { text, truncated } = formatDiff(
			[
				{ relative: "big.ts", before: "", after: big, exists: true },
				{ relative: "next.ts", before: "", after: "y\n", exists: true },
			],
			1000,
		)
		expect(truncated).toBe(true)
		expect(text.length).toBeLessThanOrEqual(1000)
		expect(text).toContain("The diff of big.ts is shortened")
		expect(text).toContain("1 more changed files are left out: next.ts")
	})

	it("stays within the limit with many changed files", () => {
		const changes = Array.from({ length: 500 }, (_, i) => ({
			relative: `src/folder/with/a/long/name/file-${i}.ts`,
			before: "a\n",
			after: "b\n".repeat(50),
			exists: true,
		}))
		for (const limit of [60_000, 5_000, 300]) {
			const { text, truncated } = formatDiff(changes, limit)
			expect(truncated).toBe(true)
			expect(text.length).toBeLessThanOrEqual(limit)
			// Only one note, not one for each file.
			expect(text.match(/Read the files/g)?.length ?? 0).toBeLessThanOrEqual(1)
		}
	})
})
