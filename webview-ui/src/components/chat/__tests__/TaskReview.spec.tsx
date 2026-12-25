import { render, renderHook, screen, fireEvent, act, within } from "@testing-library/react"

import type { ClineMessage } from "@kit-pilot/types"

import { TaskReviewButton, TaskReviewCard, findCompletionAsk, isCompletionPending } from "../TaskReview"
import { ReviewWindow, useShownReview } from "../ReviewWindow"
import { setReviewWindow } from "../reviewWindowStore"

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

	it("shows that the task continued after the review", () => {
		show(doneReview, [{ ts: 9, type: "say", say: "user_feedback", text: "go on" }])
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
	})

	const show = (record: object, after: ClineMessage[] = []) =>
		render(<ReviewWindow messages={[summary, ask, reviewMessage(record), ...after]} />)

	it("shows nothing without an active review", () => {
		render(<ReviewWindow messages={[summary, ask]} />)
		show({ ...doneReview, decision: "approve" })
		show(doneReview, [{ ts: 9, type: "say", say: "user_feedback", text: "go on" }])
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

	it("sends the selection from the point and from the row above the buttons, and the decision", () => {
		show(doneReview)
		expect(screen.getByText("a.ts:3", { selector: "a" })).toBeInTheDocument()

		// The blocking finding F1 and the failed claim C1 are selected first, in both places.
		for (const row of ["review-point", "review-choice"]) {
			const box = within(screen.getByTestId(`${row}-C1`)).getByRole("checkbox") as HTMLInputElement
			expect(box.checked).toBe(true)
			mockPostMessage.mockClear()
			fireEvent.click(box)
			expect(mockPostMessage).toHaveBeenLastCalledWith({
				type: "taskReview",
				reviewAction: "select",
				messageTs: 3,
				values: { ids: ["F1"] },
			})
		}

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

	it("gives the definition of a finding and of a claim in the tooltip of its ID", () => {
		show(doneReview)
		const [finding, claim] = ["F1", "C1"].map(
			(id) => screen.getByTestId(`review-choice-${id}`).parentElement!.querySelector("[role=tooltip]")!,
		)
		expect(finding).toHaveTextContent("chat:taskReview.window.finding.blocking")
		expect(finding).toHaveTextContent("Bug")
		expect(finding).toHaveTextContent("Wrong.")
		expect(finding).toHaveTextContent("a.ts:3")
		expect(claim).toHaveTextContent("chat:taskReview.window.claim")
		expect(claim).toHaveTextContent("Deleted .pytest_cache/")
		expect(claim).toHaveTextContent("No action deleted it.")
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
		show({ ...doneReview, deliberation: { status: "running", responses: [], rulings: [] } })
		for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled()
		expect(screen.queryByText("chat:taskReview.fixSelected")).toBeNull()
		expect(screen.getByText("chat:taskReview.discussion.stop")).toBeInTheDocument()
	})

	it("shows the answers and the rulings as turns", () => {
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
		const text = screen.getByTestId("review-window").textContent!
		expect(text.indexOf("a.ts:1 shows it is right.")).toBeGreaterThan(text.indexOf("One claim has no support."))
		expect(text.indexOf("Read a.ts:1.")).toBeGreaterThan(text.indexOf("I will delete it."))
		// F1 was withdrawn, so only C1 is selected. Discuss is not offered again.
		const checked = (id: string) =>
			(within(screen.getByTestId(`review-choice-${id}`)).getByRole("checkbox") as HTMLInputElement).checked
		expect([checked("F1"), checked("C1")]).toEqual([false, true])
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
		expect(screen.getByTestId("review-window").style.height).toBe("320px")
		for (let i = 0; i < 20; i++) fireEvent.keyDown(handle, { key: "ArrowDown" })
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
