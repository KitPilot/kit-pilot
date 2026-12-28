import * as path from "path"

import { type ClineMessage, getSelection } from "@kit-pilot/types"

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

type Role = "review" | "author" | "ruling"
const handlerMock = vi.hoisted(() => ({
	turns: [] as any[][],
	roles: {} as Partial<Record<"review" | "author" | "ruling", any[][]>>,
	calls: [] as Array<{ role: string; family?: string }>,
}))
vi.mock("../../../api", () => ({
	buildApiHandler: (settings: any) => {
		const counters: Record<string, number> = {}
		return {
			getModel: () => ({ id: "test-model", info: { inputPrice: 0, outputPrice: 0 } }),
			createMessage: (system: string) => {
				const role: Role = system.startsWith("You did a task")
					? "author"
					: system.startsWith("You reviewed a task")
						? "ruling"
						: "review"
				handlerMock.calls.push({ role, family: settings?.vsCodeLmModelSelector?.family })
				const turns = handlerMock.roles[role] ?? handlerMock.turns
				const index = counters[role] ?? 0
				counters[role] = index + 1
				const turn = turns[Math.min(index, turns.length - 1)]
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
		handlerMock.roles = {}
		handlerMock.calls = []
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

	it("runs a stopped review again on Retry, while the completion prompt waits", async () => {
		const task = createTask()
		handlerMock.turns = [[{ type: "text", text: "Not done." }]]
		const service = createService()
		const running = service.start(task as any, 2)
		service.stop(task as any)
		await running
		expect(reviewOf(task)[0].status).toBe("cancelled")

		handlerMock.turns = [submit("approve")]
		await service.retry(task as any, task.clineMessages.at(-1)!.ts)
		expect(reviewOf(task)).toHaveLength(1)
		expect(reviewOf(task)[0].status).toBe("done")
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

	it("does not decide while the task runs, and keeps the review open", async () => {
		handlerMock.turns = [submit("approve")]
		const task = createTask()
		const service = createService()
		await service.start(task as any, 2)
		task.pendingAskTs = undefined

		await service.decide(task as any, task.clineMessages.at(-1)!.ts, "approve")
		expect(reviewOf(task)[0].stale).toBeUndefined()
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
		handlerMock.turns = [
			submit("changes_requested", [{ severity: "blocking", file: "a.ts", title: "Bug", detail: "Wrong." }]),
		]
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
		expect(reviewOf(task)[0].restored).toBeUndefined()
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

	describe("discussion and decisions", () => {
		const findings = [
			{ severity: "blocking", file: "a.ts", title: "Wrong import", detail: "The path is wrong." },
			{ severity: "advisory", file: "b.ts", title: "Long name", detail: "Rename it." },
			{ severity: "blocking", file: "c.ts", title: "No null check", detail: "It can crash." },
		]
		const respond = (responses: object[]) => [
			{ type: "tool_call", id: "a1", name: "submit_response", arguments: JSON.stringify({ responses }) },
		]
		const rule = (rulings: object[]) => [
			{ type: "tool_call", id: "r1", name: "submit_rulings", arguments: JSON.stringify({ rulings }) },
		]

		async function reviewed() {
			handlerMock.roles.review = [submit("changes_requested", findings)]
			const task = createTask()
			const service = createService()
			await service.start(task as any, 2)
			return { task, service, reviewTs: task.clineMessages.at(-1)!.ts }
		}

		it("selects the blocking points first, and Fix selected sends only the selected points", async () => {
			const { task, service, reviewTs } = await reviewed()
			await service.select(task as any, reviewTs, ["F2", "X9"])
			expect(reviewOf(task)[0].selected).toEqual(["F2"])

			await service.decide(task as any, reviewTs, "changes_requested")
			const text = (task.handleWebviewAskResponse.mock.calls[0] as unknown[])[1] as string
			expect(text).toContain("Point 2 b.ts")
			expect(text).not.toContain("Wrong import")
			expect(reviewOf(task)[0]).toMatchObject({ decision: "changes_requested", sentIds: ["F2"] })
		})

		it("does nothing for Fix selected when no point is selected", async () => {
			const { task, service, reviewTs } = await reviewed()
			await service.select(task as any, reviewTs, [])
			await service.decide(task as any, reviewTs, "changes_requested")
			expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
			expect(reviewOf(task)[0].decision).toBeUndefined()
		})

		it("Accept as is records the decision and removes the comment threads", async () => {
			const { task, service, reviewTs } = await reviewed()
			const clear = vi.spyOn(service.comments, "clear")
			await service.decide(task as any, reviewTs, "approve")
			expect(reviewOf(task)[0].decision).toBe("approve")
			expect(clear).toHaveBeenCalled()
			expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
		})

		it("skips the ruling when the task model agrees with all points", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.roles.author = [respond([{ id: "F1", position: "agree", argument: "Yes." }])]
			await service.discuss(task as any, reviewTs)

			const record = reviewOf(task)[0]
			expect(record.deliberation).toMatchObject({ status: "done", rulings: [] })
			expect(record.deliberation!.responses).toHaveLength(3)
			expect(handlerMock.calls.map((call) => call.role)).toEqual(["review", "author"])
			expect(getSelection(record)).toEqual(["F1", "F2", "F3"])
			// The discussion cost adds to the review.
			expect(record.requests).toBe(2)
		})

		it("selects the disputed points that stand, and not the withdrawn ones", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.roles.author = [
				respond([
					{ id: "F1", position: "disagree", argument: "a.ts:1 shows the path is right." },
					{ id: "F3", position: "disagree", argument: "The caller checks null." },
				]),
			]
			handlerMock.roles.ruling = [
				rule([
					{ id: "F1", ruling: "withdrawn", reason: "Read a.ts:1. The path is right." },
					{ id: "F3", ruling: "stands", reason: "Another caller passes null." },
				]),
			]
			await service.discuss(task as any, reviewTs)
			const record = reviewOf(task)[0]
			expect(record.deliberation!.status).toBe("done")
			expect(getSelection(record)).toEqual(["F2", "F3"])
		})

		it("Retry after a failed ruling does not ask the task model again", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.roles.author = [respond([{ id: "F1", position: "disagree", argument: "It is right." }])]
			handlerMock.roles.ruling = [[{ type: "text", text: "no tool" }]]
			await service.discuss(task as any, reviewTs)
			expect(reviewOf(task)[0].deliberation!.status).toBe("failed")

			handlerMock.calls = []
			handlerMock.roles.ruling = [rule([{ id: "F1", ruling: "stands", reason: "Still wrong." }])]
			await service.retry(task as any, reviewTs)
			expect(handlerMock.calls.map((call) => call.role)).toEqual(["ruling"])
			expect(reviewOf(task)[0].deliberation).toMatchObject({ status: "done" })
		})

		it("logs the steps and the texts of both models, and a retry replaces only the steps that run again", async () => {
			const list = { type: "tool_call", id: "l", name: "list_files", arguments: '{"path":"."}' }
			handlerMock.roles.review = [
				[{ type: "text", text: "I check the files." }, list],
				submit("changes_requested", findings),
			]
			const task = createTask()
			const service = createService()
			await service.start(task as any, 2)
			const reviewTs = task.clineMessages.at(-1)!.ts
			const logged = reviewOf(task)[0].log!
			expect(logged[0]).toEqual({ phase: "review", kind: "text", text: "I check the files." })
			const reviewEntries = logged.length

			handlerMock.roles.author = [respond([{ id: "F1", position: "disagree", argument: "It is right." }])]
			handlerMock.roles.author[0].unshift({ type: "text", text: "F1 is wrong." } as any)
			handlerMock.roles.ruling = [[{ type: "text", text: "no tool" }]]
			await service.discuss(task as any, reviewTs)
			expect(reviewOf(task)[0].log!.some((entry) => entry.phase === "ruling")).toBe(true)

			handlerMock.roles.ruling = [rule([{ id: "F1", ruling: "stands", reason: "Still wrong." }])]
			await service.retry(task as any, reviewTs)
			const log = reviewOf(task)[0].log!
			expect(log.slice(reviewEntries)).toEqual([{ phase: "answer", kind: "text", text: "F1 is wrong." }])
		})

		it("stops the discussion when the completion prompt gets an answer", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.roles.author = [[{ type: "tool_call", id: "l", name: "list_files", arguments: '{"path":"."}' }]]
			const running = service.discuss(task as any, reviewTs)
			task.pendingAskTs = undefined
			await running
			expect(reviewOf(task)[0].deliberation!.status).toBe("cancelled")
		})

		it("rules with the model that did the review, also after the default reviewer changed", async () => {
			lmMock.models = [
				{ vendor: "copilot", family: "claude-opus-5.5", id: "claude-opus-5.5", name: "Claude Opus 5.5" },
				{ vendor: "copilot", family: "gpt-6-astra", id: "gpt-6-astra", name: "GPT-6 Astra" },
				{ vendor: "copilot", family: "gpt-6-luna", id: "gpt-6-luna", name: "GPT-6 Luna" },
			]
			handlerMock.roles.review = [submit("changes_requested", findings)]
			const task = createTask()
			task.apiConfiguration = {
				apiProvider: "vscode-lm",
				vsCodeLmModelSelector: { vendor: "copilot", family: "claude-opus-5.5" },
			} as any
			const service = createService()
			await service.start(task as any, 2)
			expect(reviewOf(task)[0].reviewer).toMatchObject({ family: "gpt-6-astra", id: "gpt-6-astra" })

			vscodeMock.workspace.getConfiguration = () => ({ get: () => "gpt-6-luna" }) as any
			handlerMock.roles.author = [respond([{ id: "F1", position: "disagree", argument: "No." }])]
			handlerMock.roles.ruling = [rule([{ id: "F1", ruling: "stands", reason: "Yes." }])]
			await service.discuss(task as any, task.clineMessages.at(-1)!.ts)
			const ruling = handlerMock.calls.find((call) => call.role === "ruling")
			expect(ruling?.family).toBe("gpt-6-astra")
			lmMock.models = []
			vscodeMock.workspace.getConfiguration = () =>
				({ get: (_key: string, fallback: unknown) => fallback }) as any
		})
	})

	describe("questions, and a review after the task continued", () => {
		const findings = [
			{ severity: "blocking", file: "a.ts", title: "Bug", detail: "Wrong." },
			{ severity: "advisory", file: "b.ts", title: "Name", detail: "Not clear." },
		]
		const text = (value: string) => [{ type: "text", text: value }]

		async function reviewed() {
			handlerMock.roles = {}
			handlerMock.turns = [submit("changes_requested", findings)]
			const task = createTask()
			const service = createService()
			await service.start(task as any, 2)
			return { task, service, reviewTs: task.clineMessages.at(-1)!.ts }
		}

		/** The user continues the task, and the task completes again. */
		function continueTask(task: ReturnType<typeof createTask>) {
			task.clineMessages.push(
				{ ts: 200, type: "say", say: "user_feedback", text: "Also add a log." },
				{ ts: 201, type: "say", say: "completion_result", text: "Done." },
				{ ts: 202, type: "ask", ask: "completion_result", text: "" },
			)
			task.pendingAskTs = 202
		}

		afterEach(() => {
			handlerMock.roles = {}
		})

		it("puts the answer under the point, and the review stays open", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.turns = [text("Users see an error.")]
			await service.ask(task as any, reviewTs, { text: " How bad is it? ", pointId: "F1", to: "reviewer" })

			const [record] = reviewOf(task)
			expect(record.questions).toMatchObject([
				{
					pointId: "F1",
					to: "reviewer",
					text: "How bad is it?",
					status: "done",
					answer: "Users see an error.",
				},
			])
			expect(record.requests).toBe(2)
			expect(record.decision).toBeUndefined()
			expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()

			await service.decide(task as any, reviewTs, "changes_requested")
			const sent = task.handleWebviewAskResponse.mock.calls[0] as unknown as [string, string]
			expect(sent[1]).toContain("Point 1 a.ts: Bug")
			expect(sent[1]).toContain("The user asked the reviewer: How bad is it?")
			expect(sent[1]).toContain("Users see an error.")
			expect(sent[1]).not.toContain("Name")
		})

		it("treats an unknown point as a question about the full review", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.turns = [text("Yes.")]
			await service.ask(task as any, reviewTs, { text: "Is it safe?", pointId: "F9", to: "author" })
			expect(reviewOf(task)[0].questions![0]).toMatchObject({ to: "author", status: "done" })
			expect(reviewOf(task)[0].questions![0].pointId).toBeUndefined()
		})

		it("keeps a failed question, and the same question again replaces it", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.turns = [[]]
			await service.ask(task as any, reviewTs, { text: "Why?", pointId: "F1" })
			expect(reviewOf(task)[0].questions).toMatchObject([
				{ status: "failed", error: "The model did not answer within 8 requests." },
			])
			handlerMock.turns = [text("Because.")]
			await service.ask(task as any, reviewTs, { text: "Why?", pointId: "F1" })
			expect(reviewOf(task)[0].questions).toMatchObject([{ status: "done", answer: "Because." }])
		})

		it("stops the question when the user continues the task", async () => {
			const { task, service, reviewTs } = await reviewed()
			handlerMock.turns = [text("Late.")]
			const asked = service.ask(task as any, reviewTs, { text: "Why?", pointId: "F1" })
			task.pendingAskTs = undefined
			await asked
			expect(reviewOf(task)[0].questions).toMatchObject([{ status: "cancelled" }])
		})

		it("sends the points after the task continued, but does not restore the files", async () => {
			const { task, service, reviewTs } = await reviewed()
			continueTask(task)
			vscodeMock.window.showWarningMessage.mockClear()
			await service.decide(task as any, reviewTs, "reject")
			expect(vscodeMock.window.showWarningMessage).not.toHaveBeenCalled()
			expect(reviewOf(task)[0].decision).toBeUndefined()

			await service.decide(task as any, reviewTs, "changes_requested")
			expect(reviewOf(task)[0].decision).toBe("changes_requested")
			expect(task.handleWebviewAskResponse).toHaveBeenCalledWith(
				"messageResponse",
				expect.stringContaining("Check each point against the current files first."),
			)
		})

		it("acts on a review of a completed task that the user opened again", async () => {
			const { task, service, reviewTs } = await reviewed()
			task.clineMessages.push({ ts: 300, type: "ask", ask: "resume_completed_task", text: "" })
			task.pendingAskTs = 300
			await service.decide(task as any, reviewTs, "approve")
			expect(reviewOf(task)[0].decision).toBe("approve")
		})

		it("tells the task model about the open review one time, when the user continues the task", async () => {
			const { task, service, reviewTs } = await reviewed()
			const note = service.getOpenReviewNote(task as any, 2)
			expect(note).toContain("Point 1 [blocking] (a.ts): Bug")
			expect(note).toContain("Do not fix a point unless the user asks for it.")
			expect(service.getOpenReviewNote(task as any, 202)).toBeUndefined()
			await service.decide(task as any, reviewTs, "changes_requested")
			expect(service.getOpenReviewNote(task as any, 2)).toBeUndefined()
		})
	})

	it("fails the discussion when the exact reviewer model is not available", async () => {
		lmMock.models = [
			{ vendor: "copilot", family: "claude-opus-5.5", id: "claude-opus-5.5", name: "Claude Opus 5.5" },
			{ vendor: "copilot", family: "gpt-6-astra", id: "gpt-6-astra", name: "GPT-6 Astra" },
		]
		handlerMock.roles.review = [
			submit("changes_requested", [{ severity: "blocking", file: "a.ts", title: "Bug", detail: "Wrong." }]),
		]
		const task = createTask()
		task.apiConfiguration = {
			apiProvider: "vscode-lm",
			vsCodeLmModelSelector: { vendor: "copilot", family: "claude-opus-5.5" },
		} as any
		const service = createService()
		await service.start(task as any, 2)

		// The same family is still there, but with a different model ID.
		lmMock.models[1] = { vendor: "copilot", family: "gpt-6-astra", id: "gpt-6-astra-2", name: "GPT-6 Astra 2" }
		handlerMock.roles.author = [
			[
				{
					type: "tool_call",
					id: "a1",
					name: "submit_response",
					arguments: JSON.stringify({ responses: [{ id: "F1", position: "disagree", argument: "No." }] }),
				},
			],
		]
		await service.discuss(task as any, task.clineMessages.at(-1)!.ts)
		const deliberation = reviewOf(task)[0].deliberation!
		expect(deliberation.status).toBe("failed")
		expect(deliberation.error).toContain("is not available")
		expect(handlerMock.calls.some((call) => call.role === "ruling")).toBe(false)
		lmMock.models = []
	})

	it("gives no link and no thread to a finding outside the workspace, and does not read it", async () => {
		const fsp = await import("fs/promises")
		const os = await import("os")
		const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "review-findings-")))
		const workspaceDir = path.join(root, "workspace")
		await fsp.mkdir(workspaceDir)
		await fsp.writeFile(path.join(workspaceDir, "a.ts"), "one\ntwo\n")
		await fsp.writeFile(path.join(root, "secret.txt"), "secret\n")
		await fsp.symlink(path.join(root, "secret.txt"), path.join(workspaceDir, "link.txt"))
		try {
			const finding = (file: string) => ({ severity: "blocking", file, line: 1, title: file, detail: "" })
			handlerMock.roles.review = [
				submit("changes_requested", [
					finding("a.ts"),
					finding("../secret.txt"),
					finding(path.join(root, "secret.txt")),
					finding("link.txt"),
				]),
			]
			const task = createTask()
			task.cwd = workspaceDir
			await createService().start(task as any, 2)

			const linkable = reviewOf(task)[0].review!.findings.map((item) => item.linkable)
			expect(linkable).toEqual([true, false, false, false])
			expect(vscodeMock.threads).toHaveLength(1)
			expect(vscodeMock.threads[0].uri.fsPath).toBe(path.join(workspaceDir, "a.ts"))
		} finally {
			await fsp.rm(root, { recursive: true, force: true })
		}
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
