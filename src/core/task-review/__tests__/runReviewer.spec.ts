import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import { runReviewer, type ReviewerHandler, type ReviewerWorkspace } from "../runReviewer"
import { MAX_READ_CHARS, MAX_TOTAL_READ_CHARS } from "../reviewerTools"
import { MAX_REVIEW_REQUESTS } from "../types"

type Chunk = { type: string; [key: string]: unknown }

/** A fake model that returns one prepared turn for each request. */
function fakeHandler(turns: Chunk[][]): ReviewerHandler & { requests: any[][] } {
	const requests: any[][] = []
	let index = 0
	return {
		requests,
		createMessage(_system: string, messages: any[]) {
			requests.push(structuredClone(messages))
			const turn = turns[Math.min(index++, turns.length - 1)]
			return (async function* () {
				for (const chunk of turn) yield chunk as any
				yield { type: "usage", inputTokens: 100, outputTokens: 10 } as any
			})()
		},
	}
}

const call = (id: string, name: string, args: unknown): Chunk => ({
	type: "tool_call",
	id,
	name,
	arguments: JSON.stringify(args),
})

const validReview = {
	verdict: "changes_requested",
	summary: "The cache folder is still there.",
	claims: [{ claim: "Deleted .pytest_cache/", status: "not_supported", evidence: "No action deleted it." }],
	findings: [],
}

const cwd = path.resolve("/work/project")

function fakeWorkspace(overrides: Partial<ReviewerWorkspace> = {}): ReviewerWorkspace & { reads: string[] } {
	const reads: string[] = []
	return {
		reads,
		cwd,
		isAllowed: (absolute) => !absolute.endsWith(".env"),
		realPath: async (absolute) => absolute,
		readFile: async (absolute) => {
			reads.push(absolute)
			return "line one\nline two"
		},
		searchFiles: async () => "a.ts\n1 | match",
		listFiles: async () => "a.ts\nb.ts",
		...overrides,
	}
}

function baseOptions(handler: ReviewerHandler, workspace: ReviewerWorkspace) {
	return {
		handler,
		workspace,
		taskId: "task-1",
		firstMessage: "<request>Clean</request>",
		shouldStop: async () => undefined,
		onUsage: vi.fn(),
		onProgress: vi.fn(),
	}
}

describe("runReviewer", () => {
	it("runs the read tools, then returns the submitted review", async () => {
		const handler = fakeHandler([
			[call("c1", "read_file", { path: "src/a.ts" })],
			[call("c2", "submit_review", validReview)],
		])
		const workspace = fakeWorkspace()
		const options = baseOptions(handler, workspace)
		const result = await runReviewer(options)

		expect(result).toMatchObject({ outcome: "done", review: { verdict: "changes_requested" } })
		expect(workspace.reads).toEqual([path.join(cwd, "src/a.ts")])
		expect(options.onUsage).toHaveBeenCalledTimes(2)
		expect(options.onProgress).toHaveBeenCalledWith("Reading src/a.ts")
		// The second request has the tool result with numbered lines.
		const lastUser = handler.requests[1].at(-1)
		expect(lastUser.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "c1" })
		expect(lastUser.content[0].content).toContain("1 | line one")
	})

	it("reports the text of the model next to its tool calls", async () => {
		const handler = fakeHandler([
			[{ type: "text", text: " I read a.ts first. " }, call("c1", "read_file", { path: "src/a.ts" })],
			[call("c2", "submit_review", validReview)],
		])
		const onText = vi.fn()
		await runReviewer({ ...baseOptions(handler, fakeWorkspace()), onText })
		expect(onText.mock.calls).toEqual([["I read a.ts first."]])
	})

	it("refuses a path outside the workspace and a path that .kitpilotignore blocks", async () => {
		const handler = fakeHandler([
			[call("c1", "read_file", { path: "../secret.txt" }), call("c2", "read_file", { path: ".env" })],
			[call("c3", "submit_review", validReview)],
		])
		const workspace = fakeWorkspace()
		await runReviewer(baseOptions(handler, workspace))

		expect(workspace.reads).toEqual([])
		const results = handler.requests[1].at(-1).content
		expect(results[0].content).toContain("not a path inside the workspace")
		expect(results[1].content).toContain(".kitpilotignore blocks")
	})

	it("refuses a symbolic link in the workspace that points outside it", async () => {
		const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "review-link-")))
		const workspaceDir = path.join(root, "workspace")
		const outsideDir = path.join(root, "outside")
		await fs.mkdir(workspaceDir)
		await fs.mkdir(outsideDir)
		await fs.writeFile(path.join(outsideDir, "secret.txt"), "secret")
		await fs.writeFile(path.join(workspaceDir, "inside.txt"), "inside")
		await fs.symlink(outsideDir, path.join(workspaceDir, "link"), "dir")

		try {
			const handler = fakeHandler([
				[
					call("c1", "read_file", { path: "link/secret.txt" }),
					call("c2", "list_files", { path: "link" }),
					call("c3", "read_file", { path: "inside.txt" }),
				],
				[call("c4", "submit_review", validReview)],
			])
			const reads: string[] = []
			const workspace: ReviewerWorkspace = {
				cwd: workspaceDir,
				isAllowed: () => true,
				realPath: (absolute) => fs.realpath(absolute),
				readFile: async (absolute) => {
					reads.push(absolute)
					return fs.readFile(absolute, "utf8")
				},
				searchFiles: async () => "",
				listFiles: async () => "secret.txt",
			}
			await runReviewer(baseOptions(handler, workspace))

			const results = handler.requests[1].at(-1).content
			expect(results[0].content).toContain("not a path inside the workspace")
			expect(results[1].content).toContain("not a path inside the workspace")
			expect(results[2].content).toContain("1 | inside")
			expect(reads).toEqual([path.join(workspaceDir, "inside.txt")])
		} finally {
			await fs.rm(root, { recursive: true, force: true })
		}
	})

	it("keeps the total of all reads within the limit", async () => {
		// Each line is about 1,000 characters, so each read fills MAX_READ_CHARS.
		const line = "x".repeat(990)
		const content = Array.from({ length: 2000 }, () => line).join("\n")
		const reads = Math.ceil(MAX_TOTAL_READ_CHARS / MAX_READ_CHARS) + 2
		const turns = Array.from({ length: reads }, (_, i) => [call(`r${i}`, "read_file", { path: "big.txt" })])
		turns.push([call("s", "submit_review", validReview)])
		const handler = fakeHandler(turns)
		await runReviewer({
			...baseOptions(handler, fakeWorkspace({ readFile: async () => content })),
			maxRequests: reads + 1,
		})

		const results = handler.requests.slice(1).map((messages) => messages.at(-1).content[0].content as string)
		const returned = results
			.filter((text) => !text.startsWith("Error"))
			.reduce(
				(sum, text) =>
					sum +
					text
						.split("\n")
						.filter((row) => /^\d+ \| /.test(row))
						.join("\n").length,
				0,
			)
		expect(returned).toBeLessThanOrEqual(MAX_TOTAL_READ_CHARS)
		expect(results.at(-1)).toMatch(/reading budget of this review is used up|remaining reading limit/)
	})

	it("refuses tools that the reviewer does not have", async () => {
		const handler = fakeHandler([
			[call("c1", "execute_command", { path: ".", command: "rm -rf /" })],
			[call("c2", "submit_review", validReview)],
		])
		await runReviewer(baseOptions(handler, fakeWorkspace()))
		expect(handler.requests[1].at(-1).content[0].content).toContain("is not a tool of the reviewer")
	})

	it("asks again when submit_review has wrong arguments", async () => {
		const handler = fakeHandler([
			[call("c1", "submit_review", { verdict: "maybe" })],
			[call("c2", "submit_review", validReview)],
		])
		const result = await runReviewer(baseOptions(handler, fakeWorkspace()))
		expect(result.outcome).toBe("done")
		expect(handler.requests[1].at(-1).content[0].content).toContain("Call submit_review again")
	})

	it("fails after the request limit when the reviewer does not submit", async () => {
		const handler = fakeHandler([[{ type: "text", text: "Thinking about it." }]])
		const result = await runReviewer(baseOptions(handler, fakeWorkspace()))
		expect(result).toMatchObject({ outcome: "failed" })
		expect(handler.requests).toHaveLength(MAX_REVIEW_REQUESTS)
	})

	it("stops before a request when shouldStop gives a reason", async () => {
		const handler = fakeHandler([[call("c1", "list_files", { path: "." })]])
		let count = 0
		const result = await runReviewer({
			...baseOptions(handler, fakeWorkspace()),
			shouldStop: async () => (++count > 2 ? "cost" : undefined),
		})
		expect(result).toEqual({ outcome: "stopped", reason: "cost" })
		expect(handler.requests).toHaveLength(2)
	})

	it("stops at once when the review is cancelled during a request", async () => {
		let cancelled = false
		const handler = fakeHandler([[call("c1", "read_file", { path: "a.ts" })]])
		const workspace = fakeWorkspace()
		const result = await runReviewer({
			...baseOptions(handler, workspace),
			isCancelled: () => cancelled,
			onUsage: () => {
				cancelled = true
			},
		})
		expect(result).toEqual({ outcome: "stopped", reason: "cancelled" })
		expect(workspace.reads).toEqual([])
	})

	it("returns the error when a request fails", async () => {
		const handler: ReviewerHandler = {
			createMessage() {
				return {
					[Symbol.asyncIterator]: () => ({
						next: () => Promise.reject(new Error("Model declined to respond")),
					}),
				} as any
			},
		}
		const result = await runReviewer(baseOptions(handler, fakeWorkspace()))
		expect(result).toEqual({ outcome: "failed", error: "Model declined to respond" })
	})
})
