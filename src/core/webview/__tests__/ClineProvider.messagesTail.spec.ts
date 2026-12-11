import { ClineProvider } from "../ClineProvider"

const msg = (ts: number) => ({ ts, type: "say" as const, say: "text" as const, text: "x".repeat(1000) })

function fakeProvider(current: { clineMessages: any[] } | undefined) {
	return {
		clineMessagesSeq: 7,
		getCurrentTask: () => current,
		postMessageToWebview: vi.fn(async () => {}),
		postStateToWebviewWithoutClineMessages: vi.fn(async () => {}),
	}
}

describe("ClineProvider.postClineMessagesTail", () => {
	it("sends only the tail of the current task, then the state without messages", async () => {
		const task = { clineMessages: Array.from({ length: 2000 }, (_, i) => msg(i)) }
		const provider = fakeProvider(task)
		await ClineProvider.prototype.postClineMessagesTail.call(provider as any, task, 1999)

		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "clineMessagesTail",
			tailMessages: [task.clineMessages[1999]],
			tailStart: 1999,
			tailTotal: 2000,
			tailSeq: 8,
		})
		expect(provider.postStateToWebviewWithoutClineMessages).toHaveBeenCalled()
	})

	it("sends no messages for a task that is not the current task", async () => {
		const other = { clineMessages: [msg(1)] }
		const provider = fakeProvider({ clineMessages: [msg(2)] })
		await ClineProvider.prototype.postClineMessagesTail.call(provider as any, other, 0)
		expect(provider.postMessageToWebview).not.toHaveBeenCalled()
		expect(provider.postStateToWebviewWithoutClineMessages).toHaveBeenCalled()
	})

	it("limits the start to the list", async () => {
		const task = { clineMessages: [msg(1), msg(2)] }
		const provider = fakeProvider(task)
		await ClineProvider.prototype.postClineMessagesTail.call(provider as any, task, -28)
		expect(provider.postMessageToWebview).toHaveBeenCalledWith(
			expect.objectContaining({ tailStart: 0, tailTotal: 2 }),
		)
	})
})
