// npx vitest run core/tools/__tests__/SearchDocumentsTool.spec.ts

import fs from "fs"
import os from "os"
import path from "path"

import { getNativeTools } from "../../prompts/tools/native-tools"
import { isReadOnlyToolAction } from "../../auto-approval/tools"
import { searchDocumentsTool } from "../SearchDocumentsTool"

vi.mock("../../../utils/storage", () => ({ getCacheDirectoryPath: async (base: string) => base }))

describe("search_documents", () => {
	let workspace: string
	const askApproval = vi.fn()
	const pushToolResult = vi.fn()
	const handleError = vi.fn()

	const call = (args: object, ignored: string[] = []) => {
		const task = {
			cwd: workspace,
			globalStoragePath: path.join(workspace, "storage"),
			consecutiveMistakeCount: 0,
			recordToolError: vi.fn(),
			kitpilotIgnoreController: { validateAccess: (file: string) => !ignored.includes(path.basename(file)) },
		}
		return searchDocumentsTool.execute(args, task as any, { askApproval, pushToolResult, handleError } as any)
	}
	const result = () => pushToolResult.mock.calls[0][0] as string

	beforeEach(() => {
		vi.clearAllMocks()
		askApproval.mockResolvedValue(true)
		workspace = fs.mkdtempSync(path.join(os.tmpdir(), "kitpilot-docs-"))
		const docs = path.join(workspace, ".kitpilot", "docs")
		fs.mkdirSync(docs, { recursive: true })
		fs.writeFileSync(path.join(docs, "public.md"), "# Limits\nThe limit is 50.")
		fs.writeFileSync(path.join(docs, "secret.md"), "# Limits\nThe hidden limit is 99.")
	})

	afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }))

	it("returns passages with the document and the section", async () => {
		await call({ query: "limit", document: null, page: null })
		expect(result()).toContain('[public.md, section 1, "Limits"]')
		expect(handleError).not.toHaveBeenCalled()
	})

	it("does not show a document that the ignore file blocks", async () => {
		await call({ query: "limit" }, ["secret.md"])
		expect(result()).not.toContain("99")

		pushToolResult.mockClear()
		await call({ document: "secret.md", page: 1 }, ["secret.md"])
		expect(result()).not.toContain("99")
		expect(result()).not.toContain("- secret.md")
	})

	it("gives no result when the user refuses", async () => {
		askApproval.mockResolvedValue(false)
		await call({ query: "limit" })
		expect(pushToolResult).not.toHaveBeenCalled()
	})

	it("rejects a call without a query or a document", async () => {
		await call({ query: null, document: null, page: null })
		expect(result()).toContain("Give a query")
	})

	it("is available only when the project has documents", () => {
		const find = (documents?: string[]) =>
			getNativeTools({ documents }).find((tool) => (tool as any).function.name === "search_documents") as any
		expect(find([])).toBeUndefined()
		expect(find(["spec.pdf"]).function.description).toContain("- spec.pdf")
	})

	it("is a read-only action for auto-approval", () => {
		expect(isReadOnlyToolAction({ tool: "searchDocuments" })).toBe(true)
	})
})
