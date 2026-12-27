import type { ClineMessage } from "@kit-pilot/types"

import { getResumeAsk } from "../Task"

describe("getResumeAsk", () => {
	const completion: ClineMessage = { ts: 1, type: "ask", ask: "completion_result", text: "" }
	const review: ClineMessage = { ts: 2, type: "say", say: "task_review", text: "{}" }
	const resume: ClineMessage = { ts: 3, type: "ask", ask: "resume_completed_task" }

	it("keeps a task complete when a review comes after the completion prompt", () => {
		expect(getResumeAsk([completion])).toBe("resume_completed_task")
		expect(getResumeAsk([completion, review, resume])).toBe("resume_completed_task")
		const checkpoint: ClineMessage = { ts: 5, type: "say", say: "checkpoint_saved", text: "hash" }
		expect(getResumeAsk([completion, review, checkpoint])).toBe("resume_completed_task")
	})

	it("resumes a task that the user continued", () => {
		const feedback: ClineMessage = { ts: 4, type: "say", say: "user_feedback", text: "Go on." }
		expect(getResumeAsk([completion, review, feedback])).toBe("resume_task")
		expect(getResumeAsk([])).toBe("resume_task")
	})
})
