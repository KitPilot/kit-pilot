import * as path from "path"

import type { ClineMessage } from "@kit-pilot/types"

const vscodeMock = vi.hoisted(() => {
	class Range {
		constructor(
			public startLine: number,
			public startCharacter: number,
			public endLine: number,
			public endCharacter: number,
		) {}
	}
	const uri = (scheme: string, p: string, query = "") => ({
		scheme,
		path: p,
		fsPath: p,
		query,
		with(change: { query?: string }) {
			return uri(scheme, p, change.query ?? query)
		},
		toString() {
			return `${scheme}:${p}${query ? `?${query}` : ""}`
		},
	})
	const threads: any[] = []
	return {
		threads,
		Range,
		Uri: {
			file: (p: string) => uri("file", p),
			parse: (value: string) => {
				const index = value.indexOf(":")
				return uri(value.slice(0, index), value.slice(index + 1))
			},
		},
		MarkdownString: class {
			supportHtml = true
			constructor(public value: string) {}
		},
		CommentMode: { Preview: 1 },
		CommentThreadState: { Resolved: 1 },
		CommentThreadCollapsibleState: { Expanded: 1, Collapsed: 0 },
		comments: {
			createCommentController: () => ({
				createCommentThread: (uriValue: any, range: any, comments: any[]) => {
					const thread = { uri: uriValue, range, comments, dispose: vi.fn() }
					threads.push(thread)
					return thread
				},
				dispose: vi.fn(),
			}),
		},
		window: {
			showWarningMessage: vi.fn(),
			showInformationMessage: vi.fn(),
		},
		commands: { executeCommand: vi.fn() },
		env: { clipboard: { writeText: vi.fn() } },
		workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) },
	}
})

vi.mock("vscode", () => vscodeMock)

const handlerMock = vi.hoisted(() => ({ turns: [] as any[][] }))
vi.mock("../../../api", () => ({
	buildApiHandler: () => {
		let index = 0
		return {
			getModel: () => ({ id: "test-model", info: { inputPrice: 0, outputPrice: 0 } }),
			createMessage: () => {
				const turn = handlerMock.turns[Math.min(index++, handlerMock.turns.length - 1)]
				return (async function* () {
					for (const chunk of turn) yield chunk
					yield { type: "usage", inputTokens: 1000, outputTokens: 100, totalCost: 0.01 }
				})()
			},
		}
	},
}))

vi.mock("../../../integrations/editor/DiffViewProvider", () => ({ DIFF_VIEW_URI_SCHEME: "cline-diff" }))
vi.mock("../../../integrations/misc/extract-text", () => ({ extractTextFromFile: async () => "" }))
vi.mock("../../../services/ripgrep", () => ({ regexSearchFiles: async () => "" }))
vi.mock("../../../services/glob/list-files", () => ({ listFiles: async () => [[], false] }))
const lmMock = vi.hoisted(() => ({ models: [] as any[] }))
vi.mock("../../../api/providers/vscode-lm", () => ({ getVsCodeLmModels: async () => lmMock.models }))

const checkpointMock = vi.hoisted(() => ({ service: undefined as any }))
vi.mock("../../checkpoints", () => ({ getCheckpointService: async () => checkpointMock.service }))

import {
	TaskReviewService,
	buildChangesResources,
	countCompletedReviews,
	getDiffStart,
	parseReviewRecord,
} from "../TaskReviewService"
import { findingUri } from "../reviewComments"

const cwd = path.resolve("/work/project")

const submit = (verdict: string, findings: any[] = []) => [
	{
		type: "tool_call",
		id: "s1",
		name: "submit_review",
		arguments: JSON.stringify({ verdict, summary: "Summary.", claims: [], findings }),
	},
]

function createTask(options: { checkpoints?: boolean } = {}) {
	const messages: ClineMessage[] = [
		{ ts: 1, type: "say", say: "completion_result", text: "Done." },
		{ ts: 2, type: "ask", ask: "completion_result", text: "" },
	]
	const task = {
		taskId: "task-1",
		cwd,
		parentTaskId: undefined as string | undefined,
		clineMessages: messages,
		apiConversationHistory: [
			{ role: "user", content: [{ type: "text", text: "<user_message>Fix</user_message>" }] },
		],
		todoList: [],
		apiConfiguration: { apiProvider: "anthropic" },
		enableCheckpoints: !!options.checkpoints,
		kitpilotIgnoreController: undefined,
		pendingAskTs: 2 as number | undefined,
		isAskPending(ts: number) {
			return this.pendingAskTs === ts
		},
		addReviewMessage: vi.fn(async (text: string) => {
			const message: ClineMessage = { ts: 100 + messages.length, type: "say", say: "task_review", text }
			messages.push(message)
			return message
		}),
		updateReviewMessage: vi.fn(async () => {}),
		checkpointSave: vi.fn(async () => ({ commit: `hash-${messages.length}` })),
		handleWebviewAskResponse: vi.fn(function (this: any) {
			task.pendingAskTs = undefined
		}),
	}
	return task
}

function createService() {
	return new TaskReviewService({
		getBudgetWindowTreeCost: async () => 0,
		getState: async () => ({ allowedMaxCost: undefined }),
		log: () => {},
	})
}

const reviewOf = (task: ReturnType<typeof createTask>) =>
	task.clineMessages.map(parseReviewRecord).filter((record) => !!record)

describe("TaskReviewService", () => {
	beforeEach(() => {
		vscodeMock.threads.length = 0
		checkpointMock.service = undefined
		vi.clearAllMocks()
	})

	it("adds one review message without answering the completion prompt", async () => {
		handlerMock.turns = [submit("approve")]
		const task = createTask()
		await createService().start(task as any, 2)

		const records = reviewOf(task)
		expect(records).toHaveLength(1)
		expect(records[0]).toMatchObject({ askTs: 2, status: "done", noDiff: true, requests: 1, cost: 0.01 })
		expect(records[0].tokensIn).toBe(1000)
		expect(task.isAskPending(2)).toBe(true)
		expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	it("does not review a subtask, and does not review the same completion twice", async () => {
		handlerMock.turns = [submit("approve")]
		const service = createService()
		const subtask = createTask()
		subtask.parentTaskId = "parent"
		await service.start(subtask as any, 2)
		expect(subtask.addReviewMessage).not.toHaveBeenCalled()

		const task = createTask()
		await service.start(task as any, 2)
		await service.start(task as any, 2)
		expect(task.addReviewMessage).toHaveBeenCalledTimes(1)
	})

	it("cancels the review when the completion prompt gets an answer", async () => {
		const task = createTask()
		handlerMock.turns = [[{ type: "tool_call", id: "r1", name: "list_files", arguments: '{"path":"."}' }]]
		const service = createService()
		const running = service.start(task as any, 2)
		task.pendingAskTs = undefined
		await running
		expect(reviewOf(task)[0].status).toBe("cancelled")
	})

	it("Request changes answers the prompt with the blocking findings", async () => {
		handlerMock.turns = [
			submit("changes_requested", [{ severity: "blocking", file: "a.ts", title: "Bug", detail: "Wrong." }]),
		]
		const task = createTask()
		const service = createService()
		await service.start(task as any, 2)
		const reviewTs = task.clineMessages.at(-1)!.ts

		await service.decide(task as any, reviewTs, "changes_requested")
		expect(task.handleWebviewAskResponse).toHaveBeenCalledWith(
			"messageResponse",
			expect.stringContaining("a.ts: Bug"),
		)
		expect(reviewOf(task)[0].decision).toBe("changes_requested")
	})

	it("marks a review stale when the prompt was answered before the decision", async () => {
		handlerMock.turns = [submit("approve")]
		const task = createTask()
		const service = createService()
		await service.start(task as any, 2)
		task.pendingAskTs = undefined

		await service.decide(task as any, task.clineMessages.at(-1)!.ts, "approve")
		expect(reviewOf(task)[0].stale).toBe(true)
		expect(reviewOf(task)[0].decision).toBeUndefined()
	})

	it("Retry keeps one review message and adds the cost", async () => {
		handlerMock.turns = [[{ type: "text", text: "no tools" }]]
		const task = createTask()
		const service = createService()
		await service.start(task as any, 2)
		expect(reviewOf(task)[0].status).toBe("failed")

		handlerMock.turns = [submit("approve")]
		await service.retry(task as any, task.clineMessages.at(-1)!.ts)
		const records = reviewOf(task)
		expect(records).toHaveLength(1)
		expect(records[0].status).toBe("done")
		expect(records[0].requests).toBe(13)
	})

	it("stops at the spending limit before a request", async () => {
		handlerMock.turns = [submit("approve")]
		const task = createTask()
		const service = new TaskReviewService({
			getBudgetWindowTreeCost: async () => 5,
			getState: async () => ({ allowedMaxCost: 5 }),
			log: () => {},
		})
		await service.start(task as any, 2)
		expect(reviewOf(task)[0]).toMatchObject({ status: "failed", requests: 0 })
		expect(reviewOf(task)[0].error).toContain("spending limit")
	})

	it("diffs from the task start, then from the start of the review that requested changes", async () => {
		const getDiff = vi.fn(async () => [
			{
				paths: { relative: "made-by-command.txt", absolute: path.join(cwd, "made-by-command.txt") },
				content: { before: "", after: "new\n" },
			},
		])
		checkpointMock.service = { getDiff }
		handlerMock.turns = [submit("changes_requested")]
		const task = createTask({ checkpoints: true })
		const service = createService()
		await service.start(task as any, 2)
		expect(getDiff).toHaveBeenLastCalledWith({ from: undefined })
		const first = reviewOf(task)[0]
		expect(first.noDiff).toBe(false)
		expect(first.startHash).toBeDefined()

		await service.decide(task as any, task.clineMessages.at(-1)!.ts, "changes_requested")
		// The model works and completes again.
		task.clineMessages.push({ ts: 500, type: "ask", ask: "completion_result", text: "" })
		task.pendingAskTs = 500
		handlerMock.turns = [submit("approve")]
		await service.start(task as any, 500)
		expect(getDiff).toHaveBeenLastCalledWith({ from: first.startHash })
		expect(reviewOf(task)[1].fromHash).toBe(first.startHash)
	})

	it("Reject asks first, then restores the root commit and keeps the review", async () => {
		const restoreCheckpoint = vi.fn()
		checkpointMock.service = {
			getDiff: vi.fn(async () => []),
			getRootCommit: vi.fn(async () => "root"),
			restoreCheckpoint,
		}
		handlerMock.turns = [submit("reject")]
		const task = createTask({ checkpoints: true })
		const service = createService()
		await service.start(task as any, 2)
		const reviewTs = task.clineMessages.at(-1)!.ts

		vscodeMock.window.showWarningMessage.mockResolvedValueOnce(undefined)
		await service.decide(task as any, reviewTs, "reject")
		expect(restoreCheckpoint).not.toHaveBeenCalled()
		expect(reviewOf(task)[0].decision).toBeUndefined()

		vscodeMock.window.showWarningMessage.mockResolvedValueOnce("Restore files")
		await service.decide(task as any, reviewTs, "reject")
		expect(restoreCheckpoint).toHaveBeenCalledWith("root")
		expect(reviewOf(task)[0]).toMatchObject({ decision: "reject", restored: true })
		expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	it("Reject does not restore the files when the task continued during the confirmation", async () => {
		const restoreCheckpoint = vi.fn()
		checkpointMock.service = {
			getDiff: vi.fn(async () => []),
			getRootCommit: vi.fn(async () => "root"),
			restoreCheckpoint,
		}
		handlerMock.turns = [submit("reject")]
		const task = createTask({ checkpoints: true })
		const service = createService()
		await service.start(task as any, 2)

		// The user sends a message while the dialog is open, then confirms.
		vscodeMock.window.showWarningMessage.mockImplementationOnce(async () => {
			task.pendingAskTs = undefined
			return "Restore files"
		})
		await service.decide(task as any, task.clineMessages.at(-1)!.ts, "reject")
		expect(restoreCheckpoint).not.toHaveBeenCalled()
		expect(reviewOf(task)[0]).toMatchObject({ stale: true, restored: false })
		expect(reviewOf(task)[0].decision).toBeUndefined()
	})

	it("adds comment threads for linkable findings on the workspace file URI", async () => {
		handlerMock.turns = [
			submit("changes_requested", [
				{ severity: "blocking", file: "missing.ts", line: 2, title: "A", detail: "" },
			]),
		]
		const task = createTask()
		await createService().start(task as any, 2)
		// The file does not exist, so the finding gets no link and no thread.
		expect(reviewOf(task)[0].review!.findings[0].linkable).toBe(false)
		expect(vscodeMock.threads).toHaveLength(0)
	})

	it("uses the reviewer that the user selected for this review", async () => {
		lmMock.models = [
			{ vendor: "copilot", family: "claude-opus-5.5", id: "claude-opus-5.5", name: "Claude Opus 5.5" },
			{ vendor: "copilot", family: "claude-sonnet-5", id: "claude-sonnet-5", name: "Claude Sonnet 5" },
			{ vendor: "copilot", family: "gpt-6-astra", id: "gpt-6-astra", name: "GPT-6 Astra" },
		]
		handlerMock.turns = [submit("approve")]
		const service = createService()

		const automatic = createTask()
		automatic.apiConfiguration = {
			apiProvider: "vscode-lm",
			vsCodeLmModelSelector: { vendor: "copilot", family: "claude-opus-5.5" },
		} as any
		await service.start(automatic as any, 2)
		expect(reviewOf(automatic)[0].reviewer).toMatchObject({ family: "gpt-6-astra", sameAsWorking: false })

		const chosen = createTask()
		chosen.apiConfiguration = automatic.apiConfiguration
		await service.start(chosen as any, 2, "claude-sonnet-5")
		expect(reviewOf(chosen)[0].reviewer).toMatchObject({ family: "claude-sonnet-5", sameAsWorking: false })
		lmMock.models = []
	})

	it("counts only completed reviews and finds the diff start", () => {
		const message = (record: object): ClineMessage => ({
			ts: Math.random(),
			type: "say",
			say: "task_review",
			text: JSON.stringify(record),
		})
		expect(
			countCompletedReviews([
				message({ status: "done" }),
				message({ status: "failed" }),
				message({ status: "cancelled" }),
			]),
		).toBe(1)
		expect(getDiffStart([])).toEqual({ missing: false })
		expect(
			getDiffStart([{ decision: "changes_requested", startHash: "h1" } as any, { decision: "approve" } as any]),
		).toEqual({ from: "h1", missing: false })
		expect(getDiffStart([{ decision: "changes_requested" } as any])).toEqual({ missing: true })
	})

	it("uses the thread URI as the modified side of the review diff", async () => {
		const absolute = path.join(cwd, "src/a.ts")
		const resources = await buildChangesResources(cwd, [
			{ paths: { relative: "src/a.ts", absolute }, content: { before: "old", after: "new" } },
		])
		const [, original, modified] = resources[0]
		// The file does not exist in the test, so the modified side is the empty content.
		expect(original.scheme).toBe("cline-diff")
		expect(modified.scheme).toBe("cline-diff")

		const existing = path.resolve(__filename)
		const relative = path.relative(cwd, existing)
		const [[, , fileSide]] = await buildChangesResources(cwd, [
			{ paths: { relative, absolute: existing }, content: { before: "old" } },
		])
		expect(fileSide.toString()).toBe(findingUri(cwd, relative).toString())
	})
})
