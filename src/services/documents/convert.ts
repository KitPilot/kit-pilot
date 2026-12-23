import fs from "fs/promises"
import path from "path"

import { loadDocumentParsers } from "../../integrations/misc/document-parsers-loader"

/** One page of a PDF file, or one section of another document. */
export interface DocumentSection {
	/** The number that the model uses to read this section. It starts at 1. */
	number: number
	/** The place that an answer cites, for example `page 12`. */
	label: string
	text: string
}

const TEXT_SECTION_LINES = 100
const MAX_TEXT_BYTES = 20 * 1024 * 1024

export const SUPPORTED_EXTENSIONS = new Set([
	".pdf",
	".docx",
	".xlsx",
	".md",
	".markdown",
	".txt",
	".csv",
	".rst",
	".adoc",
])

/** Convert a document to text, and keep the pages or the sections apart. */
export async function convertDocument(filePath: string): Promise<DocumentSection[]> {
	switch (path.extname(filePath).toLowerCase()) {
		case ".pdf": {
			const pages = await (await loadDocumentParsers()).extractPagesFromPDF(filePath)
			return pages
				.map((text, index) => ({ number: index + 1, label: `page ${index + 1}`, text: text.trim() }))
				.filter((section) => section.text)
		}
		case ".docx":
			return fromTitledParts(splitHtml(await (await loadDocumentParsers()).extractHtmlFromDOCX(filePath)))
		case ".xlsx": {
			const text = await (await loadDocumentParsers()).extractTextFromXLSX(filePath)
			const parts = text.split(/^--- Sheet: (.*) ---$/m)
			const sheets: TitledPart[] = []
			for (let i = 1; i < parts.length; i += 2) {
				sheets.push({ title: `sheet ${parts[i]}`, text: parts[i + 1] })
			}
			return fromTitledParts(sheets.length ? sheets : [{ title: "", text }])
		}
		case ".md":
		case ".markdown":
			return fromTitledParts(splitMarkdown(await readText(filePath)))
		default:
			return splitLines(await readText(filePath))
	}
}

interface TitledPart {
	title: string
	text: string
}

async function readText(filePath: string): Promise<string> {
	const { size } = await fs.stat(filePath)
	if (size > MAX_TEXT_BYTES) {
		throw new Error("The text file is larger than 20 MB.")
	}
	return fs.readFile(filePath, "utf8")
}

function fromTitledParts(parts: TitledPart[]): DocumentSection[] {
	return parts
		.map((part) => ({ title: part.title.trim(), text: part.text.trim() }))
		.filter((part) => part.title || part.text)
		.map(({ title, text }, index) => ({
			number: index + 1,
			label: title ? `section ${index + 1}, "${title}"` : `section ${index + 1}`,
			// The title is a part of the text, so that a search finds it.
			text: title ? `${title}\n${text}` : text,
		}))
}

function splitMarkdown(text: string): TitledPart[] {
	const parts: TitledPart[] = [{ title: "", text: "" }]
	let isCode = false
	for (const line of text.split(/\r?\n/)) {
		if (/^\s*(```|~~~)/.test(line)) {
			isCode = !isCode
		}
		const heading = isCode ? undefined : /^#{1,6}\s+(.*?)\s*#*$/.exec(line)?.[1]
		if (heading) {
			parts.push({ title: heading, text: "" })
		} else {
			parts[parts.length - 1].text += `${line}\n`
		}
	}
	return parts
}

function splitHtml(html: string): TitledPart[] {
	const pieces = html.split(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/)
	const parts: TitledPart[] = [{ title: "", text: htmlToText(pieces[0]) }]
	for (let i = 1; i < pieces.length; i += 2) {
		parts.push({ title: htmlToText(pieces[i]).replace(/\s+/g, " "), text: htmlToText(pieces[i + 1] ?? "") })
	}
	return parts
}

function htmlToText(html: string): string {
	const withBreaks = html.replace(/(<\/p>\s*)?<\/t[dh]>/g, " | ").replace(/<\/(p|tr|li)>|<br\s*\/?>/g, "\n")

	// Remove each tag. No "<" character stays, also when a tag is not complete.
	const text = withBreaks
		.split("<")
		.map((part, index) => (index === 0 ? part : part.slice(part.indexOf(">") + 1)))
		.join("")

	return text
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
}

function splitLines(text: string): DocumentSection[] {
	const lines = text.split(/\r?\n/)
	const sections: DocumentSection[] = []
	for (let start = 0; start < lines.length; start += TEXT_SECTION_LINES) {
		const part = lines.slice(start, start + TEXT_SECTION_LINES)
		sections.push({
			number: sections.length + 1,
			label: `section ${sections.length + 1}, lines ${start + 1}-${start + part.length}`,
			text: part.join("\n").trimEnd(),
		})
	}
	return sections.filter((section) => section.text.trim())
}
