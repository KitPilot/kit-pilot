import { render, screen, fireEvent } from "@testing-library/react"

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
	Button: ({ children, onClick }: any) => <button onClick={onClick}>{children}</button>,
	StandardTooltip: ({ children }: any) => <>{children}</>,
}))

const mockState: { clineMessages: ClineMessage[]; taskReviewMode?: string; currentTaskItem?: any } = {
	clineMessages: [],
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
		mockState.currentTaskItem = undefined
		mockState.clineMessages = [summary, ask]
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
