import { type ClineSayTool } from "@kit-pilot/types"

import {
	findDocument,
	listDocuments,
	loadDocument,
	searchSections,
	type DocumentFile,
	type LoadedDocument,
} from "../../services/documents"
import type { ToolUse } from "../../shared/tools"
import { formatResponse } from "../prompts/responses"
import { Task } from "../task/Task"

import { BaseTool, ToolCallbacks } from "./BaseTool"

const MAX_PASSAGES = 8
const MAX_PAGE_CHARS = 20_000

interface SearchDocumentsParams {
	query?: string | null
	document?: string | null
	page?: number | null
}

export class SearchDocumentsTool extends BaseTool<"search_documents"> {
	readonly name = "search_documents" as const

	async execute(params: SearchDocumentsParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { askApproval, handleError, pushToolResult } = callbacks
		const query = params.query?.trim() || undefined
		const documentName = params.document?.trim() || undefined
		const page = params.page ?? undefined

		const fail = (message: string) => {
			task.consecutiveMistakeCount++
			task.recordToolError("search_documents")
			task.didToolFailInCurrentTurn = true
			pushToolResult(formatResponse.toolError(message))
		}

		try {
			if (!query && !documentName) {
				fail("Give a query, or give a document and a page.")
				return
			}

			const all = await listDocuments(task.cwd)
			const documents = all.filter(
				(document) => task.kitpilotIgnoreController?.validateAccess(document.filePath) ?? true,
			)

			let selected: DocumentFile[] = documents
			if (documentName) {
				const match = findDocument(documents, documentName)
				if (!match) {
					fail(
						`No single document matches "${documentName}". The documents are:\n${listNames(documents) || "(none)"}`,
					)
					return
				}
				selected = [match]
			}

			task.consecutiveMistakeCount = 0

			// Convert one document at a time. The conversion of a large PDF file uses much memory.
			const loaded: LoadedDocument[] = []
			for (const document of selected) {
				if (task.abort) {
					return
				}
				loaded.push(await loadDocument(document, task.globalStoragePath))
			}

			const text = query ? formatSearch(loaded, query) : formatPage(loaded[0], page)

			const didApprove = await askApproval(
				"tool",
				JSON.stringify({
					tool: "searchDocuments",
					query,
					document: documentName ? selected[0].name : undefined,
					page,
					content: text,
				} satisfies ClineSayTool),
			)
			if (didApprove) {
				pushToolResult(text)
			}
		} catch (error) {
			await handleError("searching the documents", error as Error)
		}
	}

	override async handlePartial(task: Task, block: ToolUse<"search_documents">): Promise<void> {
		const partialMessage = JSON.stringify({
			tool: "searchDocuments",
			query: block.params.query ?? "",
			document: block.params.document ?? "",
			content: "",
		} satisfies ClineSayTool)

		await task.ask("tool", partialMessage, block.partial).catch(() => {})
	}
}

const listNames = (documents: DocumentFile[]) => documents.map((document) => `- ${document.name}`).join("\n")

/** Format the search result for the model. */
export function formatSearch(documents: LoadedDocument[], query: string): string {
	const passages = searchSections(documents, query, MAX_PASSAGES)
	const blocks = passages.map(
		({ document, section, text }) => `[${document}, ${section.label}] (page: ${section.number})\n${text}`,
	)

	const lines = passages.length
		? [
				`${passages.length} passages for "${query}", the best match first:`,
				...blocks,
				"To read a full page or section, pass its document and page number without a query. Name the document and the page or section in your answer.",
			]
		: [
				`No passage contains the words "${query}". This is a keyword search. Try other words that the document can use. If nothing matches, tell the user that the documents do not contain the answer.`,
			]

	const unread = documents.filter((document) => document.error)
	if (unread.length) {
		lines.push(
			`KitPilot could not read these documents. Tell the user if they are important for the answer:\n${unread
				.map((document) => `- ${document.name}: ${document.error}`)
				.join("\n")}`,
		)
	}
	return lines.join("\n\n")
}

/** Format one page or section, or the list of sections when there is no page number. */
export function formatPage(document: LoadedDocument, page?: number): string {
	if (document.error) {
		return `KitPilot could not read ${document.name}: ${document.error}`
	}
	const section = document.sections.find(({ number }) => number === page)
	if (section) {
		const isCut = section.text.length > MAX_PAGE_CHARS
		const note = isCut ? "\n\nThe section continues. Use a query with this document to find the other parts." : ""
		return `[${document.name}, ${section.label}]\n${section.text.slice(0, MAX_PAGE_CHARS)}${note}`
	}

	const intro =
		page === undefined
			? `${document.name} has ${document.sections.length} pages or sections with text.`
			: `${document.name} has no text on page or section ${page}.`
	const shown = document.sections.slice(0, 100).map(({ label, text }) => {
		const firstLine = text.split("\n").find((line) => line.trim()) ?? ""
		return `- ${label}: ${firstLine.trim().slice(0, 80)}`
	})
	return `${intro} The first line of each one:\n${shown.join("\n")}`
}

export const searchDocumentsTool = new SearchDocumentsTool()
