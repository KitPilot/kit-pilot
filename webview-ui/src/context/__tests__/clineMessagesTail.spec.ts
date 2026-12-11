import type { ClineMessage, ExtensionState } from "@kit-pilot/types"

import { applyClineMessagesTail } from "../ExtensionStateContext"

const msg = (ts: number, text = `m${ts}`): ClineMessage => ({ ts, type: "say", say: "text", text })
const state = (messages: ClineMessage[], seq = 1) =>
	({ clineMessages: messages, clineMessagesSeq: seq }) as unknown as ExtensionState

describe("applyClineMessagesTail", () => {
	it("appends a new message", () => {
		const next = applyClineMessagesTail(state([msg(1), msg(2)]), {
			tailMessages: [msg(3)],
			tailStart: 2,
			tailTotal: 3,
			tailSeq: 2,
		})
		expect(next).not.toBe("resync")
		expect((next as ExtensionState).clineMessages.map((m) => m.ts)).toEqual([1, 2, 3])
		expect((next as ExtensionState).clineMessagesSeq).toBe(2)
	})

	it("replaces the changed tail and keeps the earlier messages", () => {
		const prev = state([msg(1), msg(2, "old"), msg(3, "old")])
		const next = applyClineMessagesTail(prev, {
			tailMessages: [msg(2, "new"), msg(3, "new")],
			tailStart: 1,
			tailTotal: 3,
			tailSeq: 2,
		}) as ExtensionState
		expect(next.clineMessages.map((m) => m.text)).toEqual(["m1", "new", "new"])
		expect(next.clineMessages[0]).toBe(prev.clineMessages[0])
	})

	it("ignores a tail that is older than the last applied push", () => {
		const prev = state([msg(1)], 5)
		expect(applyClineMessagesTail(prev, { tailMessages: [msg(2)], tailStart: 1, tailTotal: 2, tailSeq: 4 })).toBe(
			prev,
		)
	})

	it("asks for the full list when there is a gap or the count does not match", () => {
		const prev = state([msg(1)])
		expect(applyClineMessagesTail(prev, { tailMessages: [msg(5)], tailStart: 4, tailTotal: 5, tailSeq: 2 })).toBe(
			"resync",
		)
		expect(applyClineMessagesTail(prev, { tailMessages: [msg(2)], tailStart: 1, tailTotal: 7, tailSeq: 2 })).toBe(
			"resync",
		)
	})
})
