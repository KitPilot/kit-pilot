// npx vitest run services/documents

import fs from "fs"
import { createRequire } from "module"
import os from "os"
import path from "path"

import ExcelJS from "exceljs"

import { clearDocumentMemoryForTest, findDocument, listDocuments, loadDocument, searchSections } from ".."
import { formatPage, formatSearch } from "../../../core/tools/SearchDocumentsTool"
import * as convert from "../convert"

vi.mock("../../../utils/storage", () => ({ getCacheDirectoryPath: async (base: string) => base }))

const require = createRequire(__filename)
const pdfSample = path.join(path.dirname(require.resolve("pdf-parse/package.json")), "test/data/01-valid.pdf")

async function writeDocx(filePath: string, body: string) {
	// mammoth has jszip as a dependency.
	const JSZip = createRequire(require.resolve("mammoth"))("jszip")
	const zip = new JSZip()
	zip.file(
		"[Content_Types].xml",
		`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
	)
	zip.file(
		"_rels/.rels",
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
	)
	zip.file(
		"word/document.xml",
		`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
	)
	fs.writeFileSync(filePath, await zip.generateAsync({ type: "nodebuffer" }))
}

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`
const heading = (text: string) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(text)}</w:p>`
const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`

describe("project documents", () => {
	let workspace: string
	let storage: string
	let docs: string

	beforeEach(async () => {
		clearDocumentMemoryForTest()
		workspace = fs.mkdtempSync(path.join(os.tmpdir(), "kitpilot-docs-"))
		storage = path.join(workspace, "storage")
		docs = path.join(workspace, ".kitpilot", "docs")
		fs.mkdirSync(path.join(docs, "policies"), { recursive: true })
		fs.mkdirSync(storage)
		fs.copyFileSync(pdfSample, path.join(docs, "paper.pdf"))
		await writeDocx(
			path.join(docs, "spec.docx"),
			`<w:p>${run("Introduction text")}</w:p>${heading("Reversal &amp; retry")}<w:p>${run("Send the reversal after 30 seconds if a &lt; b.")}</w:p><w:tbl><w:tr>${cell("Code")}${cell("91")}</w:tr></w:tbl>`,
		)
		const workbook = new ExcelJS.Workbook()
		workbook.addWorksheet("Limits").addRow(["Contactless", 5000])
		await workbook.xlsx.writeFile(path.join(docs, "limits.xlsx"))
		fs.writeFileSync(
			path.join(docs, "policies", "security.md"),
			"Intro\n\n# Passwords\nRotate each password.\n\n```\n# not a heading\n```\n\n## Keys\nStore keys in the vault.\n",
		)
		fs.writeFileSync(path.join(docs, "photo.png"), "x")
		fs.writeFileSync(path.join(docs, "~$spec.docx"), "x")
	})

	afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }))

	const load = async (name: string) => loadDocument(findDocument(await listDocuments(workspace), name)!, storage)

	it("lists only the documents that it can read, in a fixed order", async () => {
		expect((await listDocuments(workspace)).map(({ name }) => name)).toEqual([
			"limits.xlsx",
			"paper.pdf",
			"policies/security.md",
			"spec.docx",
		])
		expect(await listDocuments(storage)).toEqual([])
	})

	it("keeps the page numbers of a PDF file", async () => {
		const { sections, error } = await load("paper.pdf")
		expect(error).toBeUndefined()
		expect(sections.length).toBe(14)
		expect(sections[0]).toMatchObject({ number: 1, label: "page 1" })
		expect(sections[13].label).toBe("page 14")
	})

	it("keeps the headings and tables of a Word file", async () => {
		const { sections, error } = await load("spec.docx")
		expect(error).toBeUndefined()
		expect(sections.map(({ label }) => label)).toEqual(["section 1", 'section 2, "Reversal & retry"'])
		expect(sections[1].text).toContain("after 30 seconds")
		expect(sections[1].text).toContain("if a < b.")
		expect(sections[1].text).toContain("Code | 91")
		expect(sections[1].text).not.toMatch(/<\/?[a-z]/)
	})

	it("keeps the sheets of an Excel file", async () => {
		const { sections } = await load("limits.xlsx")
		expect(sections[0].label).toBe('section 1, "sheet Limits"')
		expect(sections[0].text).toContain("5000")
	})

	it("splits Markdown at headings but not in code", async () => {
		const { sections } = await load("security.md")
		expect(sections.map(({ label }) => label)).toEqual(["section 1", 'section 2, "Passwords"', 'section 3, "Keys"'])
	})

	it("converts a document again only after it changes", async () => {
		const spy = vi.spyOn(convert, "convertDocument")
		await load("security.md")
		clearDocumentMemoryForTest()
		await load("security.md")
		expect(spy).toHaveBeenCalledTimes(1)

		fs.writeFileSync(path.join(docs, "policies", "security.md"), "# New\nThe text is different now.")
		expect((await load("security.md")).sections[0].text).toContain("different")
		spy.mockRestore()
	})

	it("reports a damaged document and still searches the others", async () => {
		fs.writeFileSync(path.join(docs, "bad.pdf"), "not a PDF file")
		const loaded = []
		for (const document of await listDocuments(workspace)) {
			loaded.push(await loadDocument(document, storage))
		}
		const text = formatSearch(loaded, "reversal retry")
		expect(text).toContain('[spec.docx, section 2, "Reversal & retry"] (page: 2)')
		expect(text).toContain("- bad.pdf: ")
	})

	it("reads a page, and lists the pages when the number is wrong", async () => {
		const document = await load("spec.docx")
		expect(formatPage(document, 2)).toContain("after 30 seconds")
		expect(formatPage(document, 9)).toContain("has no text on page or section 9")
		expect(formatPage(document)).toContain('section 2, "Reversal & retry"')
	})

	it("finds a document by a part of its name only if one matches", async () => {
		const documents = await listDocuments(workspace)
		expect(findDocument(documents, "SECURITY")?.name).toBe("policies/security.md")
		expect(findDocument(documents, ".kitpilot/docs/spec.docx")?.name).toBe("spec.docx")
		expect(findDocument(documents, "p")).toBeUndefined()
	})
})

describe("searchSections", () => {
	const document = (name: string, ...texts: string[]) => ({
		name,
		sections: texts.map((text, index) => ({ number: index + 1, label: `page ${index + 1}`, text })),
	})

	it("puts the passage with all the words first", () => {
		const documents = [
			document("a", "timeout timeout timeout timeout", "The terminal sends a reversal after a timeout."),
			document("b", "Nothing here."),
		]
		expect(searchSections(documents, "reversal timeout", 5).map(({ section }) => section.number)).toEqual([2, 1])
	})

	it("matches plurals and codes", () => {
		const documents = [document("a", "Tag 9F27 holds the cryptogram.", "Other text.")]
		expect(searchSections(documents, "9f27", 5)).toHaveLength(1)
		expect(searchSections(documents, "cryptograms", 5)).toHaveLength(1)
		expect(searchSections(documents, "?!", 5)).toEqual([])
	})

	it("finds a word that a line break divides", () => {
		const documents = [document("a", "the authori-\nzation request", "other")]
		expect(searchSections(documents, "authorization", 5)).toHaveLength(1)
	})

	it("finds text at the end of a long page", () => {
		const long = `${"filler words\n".repeat(500)}the needle`
		const [first] = searchSections([document("a", long)], "needle", 5)
		expect(first.text).toContain("the needle")
		expect(first.text.length).toBeLessThan(1_300)
	})
})
