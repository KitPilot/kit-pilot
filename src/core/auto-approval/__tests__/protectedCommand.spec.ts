import { checkAutoApproval } from "../index"

describe("checkAutoApproval for a command that can read a blocked file", () => {
	const state = {
		autoApprovalEnabled: true,
		alwaysAllowExecute: true,
		allowedCommands: ["*"],
		deniedCommands: ["rm"],
	} as any

	it("asks the user, although the command is on the allowed list", async () => {
		const check = (isProtected: boolean) =>
			checkAutoApproval({ state, ask: "command", text: "cp .env x", isProtected })
		expect(await check(false)).toEqual({ decision: "approve" })
		expect(await check(true)).toEqual({ decision: "ask" })
	})

	it("keeps the denied list", async () => {
		expect(await checkAutoApproval({ state, ask: "command", text: "rm .env", isProtected: true })).toEqual({
			decision: "deny",
		})
	})
})
