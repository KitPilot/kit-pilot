import { render, screen, fireEvent, act } from "@testing-library/react"

import type { ClineMessage } from "@kit-pilot/types"

import { TaskReviewButton, TaskReviewCard, findCompletionAsk, isCompletionPending } from "../TaskReview"

const mockPostMessage = vi.fn()
vi.mock("@src/utils/vscode", () => ({
	vscode: { postMessage: (message: unknown) => mockPostMessage(message) },
}))

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@src/components/ui", () => ({
	Button: ({ children, onClick, ...rest }: any) => (
		<button onClick={onClick} data-testid={rest["data-testid"]}>
			{children}
		</button>
	),
	StandardTooltip: ({ children }: any) => <>{children}</>,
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

		it("starts the review with the model from the menu", () => {
			render(<TaskReviewButton sayTs={1} />)
			sendModels()
			fireEvent.click(screen.getByText("claude-sonnet-5"))
			expect(mockPostMessage).toHaveBeenCalledWith({
				type: "taskReview",
				reviewAction: "start",
				messageTs: 2,
				text: "claude-sonnet-5",
			})
			fireEvent.click(screen.getByText("chat:taskReview.picker.automatic"))
			expect(mockPostMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: "otherFamily" }))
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
	})

	it("shows the verdict, the claims and the findings, and sends the decision", () => {
		const message = reviewMessage(doneReview)
		mockState.clineMessages = [summary, ask, message]
		render(<TaskReviewCard message={message} />)

		expect(screen.getByText("chat:taskReview.verdict.changes_requested")).toBeInTheDocument()
		expect(screen.getByText("Deleted .pytest_cache/")).toBeInTheDocument()
		expect(screen.getByText("a.ts:3")).toBeInTheDocument()

		fireEvent.click(screen.getByText("chat:taskReview.requestChanges"))
		expect(mockPostMessage).toHaveBeenCalledWith({
			type: "taskReview",
			reviewAction: "requestChanges",
			messageTs: 3,
		})
	})

	it("disables the decision after the task continued", () => {
		const message = reviewMessage(doneReview)
		const feedback: ClineMessage = { ts: 9, type: "say", say: "user_feedback", text: "go on" }
		mockState.clineMessages = [summary, ask, message, feedback]
		render(<TaskReviewCard message={message} />)
		expect(screen.queryByText("chat:taskReview.approve")).toBeNull()
		expect(screen.getByText("chat:taskReview.stale")).toBeInTheDocument()
	})

	it("offers Retry for a failed review and shows the cancelled state", () => {
		const failed = reviewMessage({ status: "failed", error: "Model declined to respond" })
		mockState.clineMessages = [summary, ask, failed]
		const { rerender } = render(<TaskReviewCard message={failed} />)
		expect(screen.getByText("Model declined to respond")).toBeInTheDocument()
		fireEvent.click(screen.getByText("chat:taskReview.retry"))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "taskReview", reviewAction: "retry", messageTs: 3 })

		const cancelled = reviewMessage({ status: "cancelled" })
		rerender(<TaskReviewCard message={cancelled} />)
		expect(screen.getByText("chat:taskReview.cancelled")).toBeInTheDocument()
	})
})
