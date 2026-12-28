import { render, renderHook, screen, fireEvent, act, within } from "@testing-library/react"

import type { ClineMessage } from "@kit-pilot/types"

import { TaskReviewButton, TaskReviewCard, findCompletionAsk, isCompletionPending } from "../TaskReview"
import { ReviewWindow, useShownReview } from "../ReviewWindow"
import { ReviewChatTarget, useReviewChat } from "../ReviewChatTarget"
import { setReviewChat, setReviewWindow } from "../reviewWindowStore"

const mockPostMessage = vi.fn()
vi.mock("@src/utils/vscode", () => ({
	vscode: { postMessage: (message: unknown) => mockPostMessage(message) },
}))

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@src/components/ui", () => ({
	Button: ({ children, onClick, disabled, ...rest }: any) => (
		<button onClick={onClick} disabled={disabled} data-testid={rest["data-testid"]} aria-label={rest["aria-label"]}>
			{children}
		</button>
	),
	// The tooltip shows only a definition of a point. The text tooltips repeat the labels.
	StandardTooltip: ({ children, content }: any) =>
		typeof content === "string" ? (
			<>{children}</>
		) : (
			<span>
				{children}
				<span role="tooltip">{content}</span>
			</span>
		),
	Popover: ({ children }: any) => <div>{children}</div>,
	PopoverTrigger: ({ children }: any) => <>{children}</>,
	PopoverContent: ({ children }: any) => <div data-testid="reviewer-menu">{children}</div>,
}))

vi.mock("@src/components/ui/hooks/useKitPilotPortal", () => ({ useKitPilotPortal: () => undefined }))
vi.mock("@/i18n/TranslationContext", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("@/utils/format", () => ({ formatLargeNumber: (value: number) => `${value / 1000}k` }))

const mockState: {
	clineMessages: ClineMessage[]
	taskReviewMode?: string
	taskReviewModel?: string
	currentTaskItem?: any
	apiConfiguration?: any
} = {
	clineMessages: [],
}

const copilotModels = [
	{ vendor: "copilot", family: "claude-opus-5.5", maxInputTokens: 200_000 },
	{ vendor: "copilot", family: "claude-sonnet-5", maxInputTokens: 200_000 },
	{ vendor: "copilot", family: "gpt-6-astra", maxInputTokens: 400_000 },
	{ vendor: "copilot", family: "copilot-auto", maxInputTokens: 100_000 },
]

function sendModels() {
	act(() => {
		window.dispatchEvent(
			new MessageEvent("message", { data: { type: "vsCodeLmModels", vsCodeLmModels: copilotModels } }),
		)
	})
}
vi.mock("@src/context/ExtensionStateContext", () => ({
	useExtensionState: () => mockState,
}))

const summary: ClineMessage = { ts: 1, type: "say", say: "completion_result", text: "Done." }
const ask: ClineMessage = { ts: 2, type: "ask", ask: "completion_result", text: "" }

function reviewMessage(record: object, ts = 3): ClineMessage {
	return {
		ts,
		type: "say",
		say: "task_review",
		text: JSON.stringify({ askTs: 2, cost: 0, tokensIn: 0, tokensOut: 0, requests: 1, ...record }),
	}
}

const doneReview = {
	status: "done",
	review: {
		verdict: "changes_requested",
		summary: "One claim has no support.",
		claims: [{ claim: "Deleted .pytest_cache/", status: "not_supported", evidence: "No action deleted it." }],
		findings: [{ severity: "blocking", file: "a.ts", line: 3, title: "Bug", detail: "Wrong.", linkable: true }],
	},
}

describe("TaskReview helpers", () => {
	it("finds the completion prompt after a summary", () => {
		expect(findCompletionAsk([summary, ask], 1)).toBe(ask)
		expect(findCompletionAsk([summary], 1)).toBeUndefined()
	})

	it("treats the prompt as pending only while review messages and checkpoints follow it", () => {
		const checkpoint: ClineMessage = { ts: 4, type: "say", say: "checkpoint_saved", text: "h" }
		expect(isCompletionPending([summary, ask, reviewMessage({}), checkpoint], 2)).toBe(true)
		const feedback: ClineMessage = { ts: 5, type: "say", say: "user_feedback", text: "more" }
		expect(isCompletionPending([summary, ask, feedback], 2)).toBe(false)
		const resume: ClineMessage = { ts: 6, type: "ask", ask: "resume_completed_task" }
		expect(isCompletionPending([summary, ask, resume], 2)).toBe(false)
	})
})

describe("TaskReviewButton", () => {
	beforeEach(() => {
		mockPostMessage.mockClear()
		mockState.taskReviewMode = "ask"
		mockState.taskReviewModel = "otherFamily"
		mockState.currentTaskItem = undefined
		mockState.apiConfiguration = undefined
		mockState.clineMessages = [summary, ask]
	})

	describe("with Copilot", () => {
		beforeEach(() => {
			mockState.apiConfiguration = {
				apiProvider: "vscode-lm",
				vsCodeLmModelSelector: { vendor: "copilot", family: "claude-opus-5.5" },
			}
		})

		it("names the recommended reviewer and lists the models without the auto model", () => {
			render(<TaskReviewButton sayTs={1} />)
			sendModels()
			expect(screen.getByText("· gpt-6-astra")).toBeInTheDocument()
			const menu = screen.getByTestId("reviewer-menu")
			expect(menu).toHaveTextContent("claude-sonnet-5")
			expect(menu).toHaveTextContent("chat:taskReview.picker.recommended")
			expect(menu).not.toHaveTextContent("copilot-auto")
			// Two Claude models are of the same family as the task model.
			expect(menu.querySelectorAll(".codicon-warning")).toHaveLength(2)
		})

		it("selects the reviewer from the menu without starting a review", () => {
			render(<TaskReviewButton sayTs={1} />)
			sendModels()
			fireEvent.click(screen.getByText("claude-sonnet-5"))
			expect(mockPostMessage).toHaveBeenLastCalledWith({
				type: "taskReview",
				reviewAction: "selectReviewer",
				text: "claude-sonnet-5",
			})
			fireEvent.click(screen.getByText("chat:taskReview.picker.automatic"))
			expect(mockPostMessage).toHaveBeenLastCalledWith({
				type: "taskReview",
				reviewAction: "selectReviewer",
				text: "otherFamily",
			})
			expect(mockPostMessage).not.toHaveBeenCalledWith(expect.objectContaining({ reviewAction: "start" }))

			fireEvent.click(screen.getByText("chat:taskReview.button.review"))
			expect(mockPostMessage).toHaveBeenLastCalledWith({
				type: "taskReview",
				reviewAction: "start",
				messageTs: 2,
			})
		})

		it("shows the saved reviewer on the button", () => {
			mockState.taskReviewModel = "claude-sonnet-5"
			render(<TaskReviewButton sayTs={1} />)
			sendModels()
			expect(screen.getByText("· claude-sonnet-5")).toBeInTheDocument()
		})
	})

	it("shows no reviewer menu for a provider that is not Copilot", () => {
		mockState.apiConfiguration = { apiProvider: "anthropic" }
		render(<TaskReviewButton sayTs={1} />)
		sendModels()
		expect(screen.queryByTestId("task-review-picker")).toBeNull()
		expect(screen.getByText("chat:taskReview.button.review")).toBeInTheDocument()
	})

	it("starts a review of the pending completion", () => {
		render(<TaskReviewButton sayTs={1} />)
		fireEvent.click(screen.getByText("chat:taskReview.button.review"))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "taskReview", reviewAction: "start", messageTs: 2 })
	})

	it("is hidden when the mode is off, for a subtask, and when a review exists", () => {
		mockState.taskReviewMode = "off"
		const { rerender } = render(<TaskReviewButton sayTs={1} />)
		expect(screen.queryByText("chat:taskReview.button.review")).toBeNull()

		mockState.taskReviewMode = "ask"
		mockState.currentTaskItem = { parentTaskId: "parent" }
		rerender(<TaskReviewButton sayTs={1} />)
		expect(screen.queryByText("chat:taskReview.button.review")).toBeNull()

		mockState.currentTaskItem = undefined
		mockState.clineMessages = [summary, ask, reviewMessage({ status: "running" })]
		rerender(<TaskReviewButton sayTs={1} />)
		expect(screen.queryByText("chat:taskReview.button.review")).toBeNull()
	})

	it("is hidden after three completed reviews", () => {
		const older = [10, 11, 12].map((ts) => ({ ...reviewMessage({ status: "done", askTs: ts }, ts + 100) }))
		mockState.clineMessages = [...older, summary, ask]
		render(<TaskReviewButton sayTs={1} />)
		expect(screen.queryByText("chat:taskReview.button.review")).toBeNull()
	})
})

describe("TaskReviewCard", () => {
	beforeEach(() => {
		mockPostMessage.mockClear()
		setReviewWindow({})
		setReviewChat({})
	})

	const show = (record: object, after: ClineMessage[] = []) => {
		const message = reviewMessage(record)
		mockState.clineMessages = [summary, ask, message, ...after]
		return render(<TaskReviewCard message={message} />)
	}

	it("shows only the verdict while the window shows the review", () => {
		show(doneReview)
		expect(screen.getByText("chat:taskReview.verdict.changes_requested")).toBeInTheDocument()
		expect(screen.queryByText("chat:taskReview.window.show")).toBeNull()
		act(() => setReviewWindow({ minimizedTs: 3 }))
		expect(screen.getByText("chat:taskReview.window.show")).toBeInTheDocument()
	})

	it("shows a clear result for Accept as is", () => {
		show({ ...doneReview, decision: "approve" })
		expect(screen.getByText("chat:taskReview.decided.approve")).toBeInTheDocument()
		// The chat view shows Start New Task again, so the card does not repeat it.
		expect(screen.queryByText("chat:startNewTask.title")).toBeNull()
	})

	it("keeps a review with points open after the task continued, and closes a review without points", () => {
		const empty = { status: "done", review: { verdict: "approve", summary: "Good.", claims: [], findings: [] } }
		const { unmount } = show(doneReview, [{ ts: 9, type: "say", say: "user_feedback", text: "go on" }])
		expect(screen.queryByText("chat:taskReview.stale")).toBeNull()
		expect(screen.getByText("chat:taskReview.window.show")).toBeInTheDocument()
		unmount()
		show(empty, [{ ts: 9, type: "say", say: "user_feedback", text: "go on" }])
		expect(screen.getByText("chat:taskReview.stale")).toBeInTheDocument()
	})

	it("tells a failed, a stopped and a cancelled review apart", () => {
		show({ status: "failed", error: "Model declined to respond" }).unmount()
		show({ status: "cancelled" })
		expect(screen.getByText("chat:taskReview.stopped")).toBeInTheDocument()
		show({ status: "running" }, [{ ts: 9, type: "say", say: "user_feedback", text: "go on" }])
		expect(screen.getByText("chat:taskReview.cancelled")).toBeInTheDocument()
	})
})

describe("ReviewWindow", () => {
	beforeEach(() => {
		mockPostMessage.mockClear()
		setReviewWindow({})
		setReviewChat({})
	})

	const show = (record: object, after: ClineMessage[] = []) =>
		render(<ReviewWindow messages={[summary, ask, reviewMessage(record), ...after]} />)

	it("shows nothing without an active review", () => {
		render(<ReviewWindow messages={[summary, ask]} />)
		show({ ...doneReview, decision: "approve" })
		expect(screen.queryByTestId("review-window")).toBeNull()
	})

	it("shows the live steps of the reviewer and offers Stop", () => {
		show({
			status: "running",
			progress: "Reading b.ts",
			log: [
				{ phase: "review", kind: "text", text: "I check the import." },
				{ phase: "review", kind: "step", text: "Reading a.ts" },
				{ phase: "review", kind: "step", text: "Reading b.ts" },
			],
		})
		expect(screen.getByText("I check the import.")).toBeInTheDocument()
		expect(screen.getByRole("status")).toHaveTextContent("Reading b.ts")
		expect(screen.getAllByText("chat:taskReview.window.steps")).toHaveLength(1)
		fireEvent.click(screen.getByText("chat:taskReview.discussion.stop"))
		expect(mockPostMessage).toHaveBeenLastCalledWith({ type: "taskReview", reviewAction: "stop", messageTs: 3 })
	})

	it("numbers the points, shows no internal ID, and sends the selection and the decision", () => {
		show(doneReview)
		expect(screen.getByText("a.ts:3", { selector: "a" })).toBeInTheDocument()
		expect(screen.getByText("1. Bug")).toBeInTheDocument()
		expect(screen.getByText("2. Deleted .pytest_cache/")).toBeInTheDocument()
		expect(screen.getByText("chat:taskReview.window.kind.claim")).toBeInTheDocument()
		expect(screen.getByTestId("review-window").textContent).not.toMatch(/\b[FC]\d\b/)

		// The blocking finding and the claim are selected first.
		const box = within(screen.getByTestId("review-point-2")).getByRole("checkbox") as HTMLInputElement
		expect(box.checked).toBe(true)
		fireEvent.click(box)
		expect(mockPostMessage).toHaveBeenLastCalledWith({
			type: "taskReview",
			reviewAction: "select",
			messageTs: 3,
			values: { ids: ["F1"] },
		})

		for (const [label, reviewAction] of [
			["fixSelected", "requestChanges"],
			["discuss", "discuss"],
			["accept", "approve"],
			["reject", "reject"],
		]) {
			fireEvent.click(screen.getByText(`chat:taskReview.${label}`))
			expect(mockPostMessage).toHaveBeenLastCalledWith({ type: "taskReview", reviewAction, messageTs: 3 })
		}
	})

	it("selects the point in the chat box, and gives the chat box the focus", () => {
		const onAsk = vi.fn()
		const messages = [summary, ask, reviewMessage(doneReview)]
		render(<ReviewWindow messages={messages} onAsk={onAsk} />)
		fireEvent.click(within(screen.getByTestId("review-point-2")).getByText("chat:taskReview.window.askAbout"))
		expect(onAsk).toHaveBeenCalled()
		const { result } = renderHook(() => useReviewChat(messages))
		expect(result.current).toMatchObject({ target: "ask", to: "reviewer", pointId: "C1", ready: true })
	})

	it("shows a question and its answer under the point, and keeps the decision buttons", () => {
		const onSendToTask = vi.fn()
		const question = { pointId: "F1", to: "reviewer", name: "GPT", text: "Is it bad?", status: "done" }
		render(
			<ReviewWindow
				messages={[
					summary,
					ask,
					reviewMessage({ ...doneReview, questions: [{ ...question, answer: "F1 breaks the build." }] }),
				]}
				onSendToTask={onSendToTask}
			/>,
		)
		const point = screen.getByTestId("review-point-1")
		expect(point).toHaveTextContent("Is it bad?")
		expect(point).toHaveTextContent("point 1 breaks the build.")
		expect(screen.getByText("chat:taskReview.fixSelected")).toBeInTheDocument()
		fireEvent.click(screen.getByText("chat:taskReview.window.sendToTaskInstead"))
		expect(onSendToTask).toHaveBeenCalledWith("Is it bad?")
	})

	it("offers Stop during an answer, and Ask again after a failure or a reload", () => {
		const running = { pointId: "F1", to: "reviewer", text: "Why?", status: "running", progress: "Reading a.ts" }
		const live = show({ ...doneReview, questions: [{ ...running, promptTs: 2 }] })
		expect(screen.getByRole("status")).toHaveTextContent("Reading a.ts")
		expect(screen.getByText("chat:taskReview.discussion.stop")).toBeInTheDocument()
		expect(screen.queryByText("chat:taskReview.fixSelected")).toBeNull()
		live.unmount()

		for (const [record, after] of [
			[{ ...running, status: "failed", error: "No credits" }, []],
			[{ ...running, promptTs: 2 }, [{ ts: 50, type: "ask", ask: "resume_completed_task" } as ClineMessage]],
		] as Array<[object, ClineMessage[]]>) {
			const { unmount } = show({ ...doneReview, questions: [record] }, after)
			expect(screen.getByText("chat:taskReview.fixSelected")).toBeInTheDocument()
			fireEvent.click(screen.getByText("chat:taskReview.window.askAgain"))
			expect(mockPostMessage).toHaveBeenLastCalledWith({
				type: "taskReview",
				reviewAction: "ask",
				messageTs: 3,
				text: "Why?",
				values: { pointId: "F1", to: "reviewer" },
			})
			unmount()
		}
	})

	it("becomes one line when the task continues, and can act again when the task completes", () => {
		const feedback: ClineMessage = { ts: 9, type: "say", say: "user_feedback", text: "go on" }
		const completed: ClineMessage = { ts: 11, type: "ask", ask: "completion_result", text: "" }
		const messages = [summary, ask, reviewMessage(doneReview), feedback]
		const { rerender } = render(<ReviewWindow messages={messages} />)
		expect(screen.queryByText("1. Bug")).toBeNull()
		fireEvent.click(screen.getByLabelText("chat:taskReview.window.open"))
		expect(screen.getByText("chat:taskReview.window.taskRuns")).toBeInTheDocument()
		expect(screen.queryByText("chat:taskReview.fixSelected")).toBeNull()

		rerender(<ReviewWindow messages={[...messages, completed]} />)
		expect(screen.getByText("chat:taskReview.window.continued")).toBeInTheDocument()
		expect(screen.getByText("chat:taskReview.fixSelected")).toBeInTheDocument()
		// A restore also removes the work after the review.
		expect(screen.queryByText("chat:taskReview.reject")).toBeNull()
	})

	it("disables Fix selected without a selection, and hides Fix and Discuss without points", () => {
		show({ ...doneReview, selected: [] }).unmount()
		const { unmount } = show({ ...doneReview, selected: [] })
		expect(screen.getByText("chat:taskReview.fixSelected").closest("button")).toBeDisabled()
		unmount()
		show({ status: "done", review: { verdict: "approve", summary: "Good.", claims: [], findings: [] } })
		expect(screen.queryByText("chat:taskReview.discuss")).toBeNull()
		expect(screen.queryByText("chat:taskReview.fixSelected")).toBeNull()
		expect(screen.getByText("chat:taskReview.accept")).toBeInTheDocument()
	})

	it("locks the selection during a discussion", () => {
		show({ ...doneReview, deliberation: { status: "running", promptTs: 2, responses: [], rulings: [] } })
		for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled()
		expect(screen.queryByText("chat:taskReview.fixSelected")).toBeNull()
		expect(screen.getByText("chat:taskReview.discussion.stop")).toBeInTheDocument()
	})

	it("shows the answer and the ruling under each point", () => {
		show({
			...doneReview,
			deliberation: {
				status: "done",
				author: "claude-opus-5.5",
				responses: [
					{ id: "F1", position: "disagree", argument: "a.ts:1 shows it is right." },
					{ id: "C1", position: "agree", argument: "I will delete it." },
				],
				rulings: [{ id: "F1", ruling: "withdrawn", reason: "Read a.ts:1." }],
			},
		})
		const first = screen.getByTestId("review-point-1")
		expect(first).toHaveTextContent("a.ts:1 shows it is right.")
		expect(first).toHaveTextContent("Read a.ts:1.")
		expect(first).toHaveTextContent("chat:taskReview.window.outcome.withdrawn")
		const second = screen.getByTestId("review-point-2")
		expect(second).toHaveTextContent("I will delete it.")
		expect(second).toHaveTextContent("chat:taskReview.window.outcome.agreed")
		// The first point was withdrawn, so only the second point is selected. Discuss is not offered again.
		const checked = (point: HTMLElement) => (within(point).getByRole("checkbox") as HTMLInputElement).checked
		expect([checked(first), checked(second)]).toEqual([false, true])
		expect(screen.queryByText("chat:taskReview.discuss")).toBeNull()
	})

	it("offers Retry for a failed and for a stopped review", () => {
		for (const status of ["failed", "cancelled"]) {
			const { unmount } = show({ status })
			fireEvent.click(screen.getByText("chat:taskReview.retry"))
			expect(mockPostMessage).toHaveBeenLastCalledWith({
				type: "taskReview",
				reviewAction: "retry",
				messageTs: 3,
			})
			unmount()
		}
	})

	it("minimizes, and opens again for a new review", () => {
		const { rerender } = show(doneReview)
		fireEvent.click(screen.getByLabelText("chat:taskReview.window.minimize"))
		expect(screen.queryByText("chat:taskReview.accept")).toBeNull()
		const next: ClineMessage = { ts: 20, type: "ask", ask: "completion_result", text: "" }
		const old = reviewMessage({ ...doneReview, decision: "changes_requested" })
		rerender(<ReviewWindow messages={[summary, ask, old, next, reviewMessage({ ...doneReview, askTs: 20 }, 21)]} />)
		expect(screen.getByText("chat:taskReview.accept")).toBeInTheDocument()
	})

	it("opens a decided review for reading only, and closes it", () => {
		show({ ...doneReview, decision: "approve" })
		act(() => setReviewWindow({ openedTs: 3 }))
		expect(screen.getByText("One claim has no support.")).toBeInTheDocument()
		for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled()
		expect(screen.queryByText("chat:taskReview.accept")).toBeNull()
		fireEvent.click(screen.getByLabelText("chat:taskReview.window.close"))
		expect(screen.queryByTestId("review-window")).toBeNull()
	})

	it("changes the height with the keyboard, within the limits", () => {
		show(doneReview)
		const handle = screen.getByRole("separator")
		fireEvent.keyDown(handle, { key: "ArrowUp" })
		expect(screen.getByTestId("review-window").style.height).toBe("380px")
		for (let i = 0; i < 30; i++) fireEvent.keyDown(handle, { key: "ArrowDown" })
		expect(screen.getByTestId("review-window").style.height).toBe("160px")
		localStorage.clear()
	})

	it("replaces Start New Task only while the window is open for a review that runs or waits", () => {
		const hides = (record: object) =>
			renderHook(() => useShownReview([summary, ask, reviewMessage(record)])).result.current.hidesTaskButtons
		expect(hides({ status: "running" })).toBe(true)
		expect(hides(doneReview)).toBe(true)
		expect(hides({ status: "failed" })).toBe(false)
		expect(hides({ ...doneReview, decision: "approve" })).toBe(false)
		act(() => setReviewWindow({ minimizedTs: 3 }))
		expect(hides(doneReview)).toBe(false)
	})
})

describe("ReviewChatTarget", () => {
	beforeEach(() => {
		setReviewWindow({})
		setReviewChat({})
	})

	const chatOf = (record: object, after: ClineMessage[] = []) =>
		renderHook(() => useReviewChat([summary, ask, reviewMessage(record), ...after])).result.current

	it("asks about the review by default, but continues the task when the review has no points", () => {
		expect(chatOf(doneReview)).toMatchObject({ target: "ask", pointId: "F1" })
		const empty = { verdict: "approve", summary: "Good.", claims: [], findings: [] }
		expect(chatOf({ status: "done", review: empty })).toMatchObject({ target: "task" })
	})

	it("does not change the chat box without an open review", () => {
		expect(chatOf({ status: "running" })).toBeUndefined()
		expect(chatOf({ ...doneReview, decision: "approve" })).toBeUndefined()
		expect(chatOf(doneReview, [{ ts: 9, type: "say", say: "user_feedback", text: "go on" }])).toBeUndefined()
		act(() => setReviewWindow({ minimizedTs: 3 }))
		expect(chatOf(doneReview)).toBeUndefined()
	})

	it("changes the target, the model and the point", () => {
		const Row = () => <ReviewChatTarget chat={useReviewChat([summary, ask, reviewMessage(doneReview)])!} />
		render(<Row />)
		fireEvent.change(screen.getByLabelText("chat:taskReview.chat.who"), { target: { value: "author" } })
		fireEvent.change(screen.getByLabelText("chat:taskReview.chat.about"), { target: { value: "" } })
		expect(chatOf(doneReview)).toMatchObject({ target: "ask", to: "author", pointId: "" })
		fireEvent.click(screen.getByText("chat:taskReview.chat.task"))
		expect(chatOf(doneReview)).toMatchObject({ target: "task" })
		expect(screen.queryByLabelText("chat:taskReview.chat.who")).toBeNull()
	})
})
