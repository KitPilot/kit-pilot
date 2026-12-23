// npx vitest run utils/__tests__/tiktoken-loader.spec.ts

import fs from "fs"
import path from "path"

import { countTokens } from "../countTokens"
import { loadTiktoken } from "../tiktoken-loader"

describe("loadTiktoken", () => {
	it("loads the token counter one time and counts tokens", async () => {
		expect(await loadTiktoken()).toBe(await loadTiktoken())
		expect(await countTokens([{ type: "text", text: "Hello world" }], { useWorker: false })).toBeGreaterThan(0)
	})

	it("is the only path to the token counter for code that loads at activation", () => {
		for (const file of ["utils/countTokens.ts", "workers/countTokens.ts"]) {
			const source = fs.readFileSync(path.join(__dirname, "../..", file), "utf8")
			expect(source).not.toMatch(/from "[./a-z]*\/tiktoken"/)
		}
	})
})
