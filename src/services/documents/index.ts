import { createHash } from "crypto"
import fs from "fs/promises"
import path from "path"

import { getCacheDirectoryPath } from "../../utils/storage"
import { convertDocument, SUPPORTED_EXTENSIONS, type DocumentSection } from "./convert"

export type { DocumentSection } from "./convert"
export { searchSections, type Passage } from "./search"

/** The folder for documents, relative to the workspace. */
export const DOCUMENTS_FOLDER = path.join(".kitpilot", "docs")

/** Increase this number when the conversion changes, so that old results are not used. */
const CACHE_VERSION = 1
const MAX_DOCUMENTS = 2_000

export interface DocumentFile {
	/** The path relative to the documents folder, with forward slashes. */
	name: string
	filePath: string
}

export interface LoadedDocument extends DocumentFile {
	sections: DocumentSection[]
	/** The reason that KitPilot cannot read the document. */
	error?: string
}

interface CacheEntry {
	version: number
	mtimeMs: number
	size: number
	sections: DocumentSection[]
}

const memory = new Map<string, CacheEntry>()
const conversions = new Map<string, Promise<DocumentSection[]>>()

/** List the documents of a workspace that KitPilot can read. */
export async function listDocuments(cwd: string): Promise<DocumentFile[]> {
	const root = path.join(cwd, DOCUMENTS_FOLDER)
	const documents: DocumentFile[] = []
	const folders = [root]

	for (let folder = folders.shift(); folder !== undefined; folder = folders.shift()) {
		const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => [])
		for (const entry of entries ?? []) {
			const filePath = path.join(folder, entry.name)
			// Word makes a temporary "~$" file while a document is open.
			if (entry.name.startsWith(".") || entry.name.startsWith("~$")) {
				continue
			}
			if (entry.isDirectory()) {
				folders.push(filePath)
			} else if (entry.isFile() && SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
				documents.push({ name: path.relative(root, filePath).split(path.sep).join("/"), filePath })
			}
			if (documents.length >= MAX_DOCUMENTS) {
				return sortByName(documents)
			}
		}
	}
	return sortByName(documents)
}

// The order must not change between requests, because the model caches the tool list.
const sortByName = (documents: DocumentFile[]) => documents.sort((a, b) => (a.name < b.name ? -1 : 1))

/** Find one document by its name. A part of the name is sufficient if only one document matches. */
export function findDocument<T extends DocumentFile>(documents: T[], name: string): T | undefined {
	const wanted = name
		.trim()
		.toLowerCase()
		.replace(/\\/g, "/")
		.replace(/^(\.\/)?\.kitpilot\/docs\//, "")
	const exact = documents.find((document) => document.name.toLowerCase() === wanted)
	if (exact || !wanted) {
		return exact
	}
	const partial = documents.filter((document) => document.name.toLowerCase().includes(wanted))
	return partial.length === 1 ? partial[0] : undefined
}

/** Get the text of a document. KitPilot converts a document again only after the file changes. */
export async function loadDocument(document: DocumentFile, globalStoragePath: string): Promise<LoadedDocument> {
	try {
		const { mtimeMs, size } = await fs.stat(document.filePath)
		const key = `${document.filePath}\n${mtimeMs}\n${size}`
		let conversion = conversions.get(key)
		if (!conversion) {
			conversion = readOrConvert(document.filePath, mtimeMs, size, globalStoragePath).finally(() =>
				conversions.delete(key),
			)
			conversions.set(key, conversion)
		}
		const sections = await conversion
		return {
			...document,
			sections,
			error: sections.length ? undefined : "It has no text. It can be a scanned document.",
		}
	} catch (error) {
		return { ...document, sections: [], error: error instanceof Error ? error.message : String(error) }
	}
}

async function readOrConvert(
	filePath: string,
	mtimeMs: number,
	size: number,
	globalStoragePath: string,
): Promise<DocumentSection[]> {
	const isCurrent = (entry: CacheEntry | undefined): entry is CacheEntry =>
		entry?.version === CACHE_VERSION &&
		entry.mtimeMs === mtimeMs &&
		entry.size === size &&
		Array.isArray(entry.sections)

	const inMemory = memory.get(filePath)
	if (isCurrent(inMemory)) {
		return inMemory.sections
	}

	const folder = path.join(await getCacheDirectoryPath(globalStoragePath), "documents")
	const cachePath = path.join(folder, `${createHash("sha256").update(filePath).digest("hex")}.json`)
	const stored = await fs
		.readFile(cachePath, "utf8")
		.then((text) => JSON.parse(text) as CacheEntry)
		.catch(() => undefined)
	if (isCurrent(stored)) {
		memory.set(filePath, stored)
		return stored.sections
	}

	const entry: CacheEntry = { version: CACHE_VERSION, mtimeMs, size, sections: await convertDocument(filePath) }
	memory.set(filePath, entry)
	try {
		await fs.mkdir(folder, { recursive: true })
		await fs.writeFile(cachePath, JSON.stringify(entry), { mode: 0o600 })
	} catch (error) {
		// The search still works. KitPilot converts the document again after a restart.
		console.error("Could not save the text of a document:", error)
	}
	return entry.sections
}

/** Forget the documents in memory. For tests only. */
export function clearDocumentMemoryForTest(): void {
	memory.clear()
}
