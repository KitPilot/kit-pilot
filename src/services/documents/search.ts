import type { DocumentSection } from "./convert"

export interface Passage {
	document: string
	section: DocumentSection
	text: string
	score: number
}

const PASSAGE_CHARS = 1_200
const MAX_PER_SECTION = 2

// The usual constants of the BM25 rank function.
const K1 = 1.2
const B = 0.75

/** Split text into words. A simple plural has the same form as the singular. */
export function toTerms(text: string): string[] {
	// A PDF file can break a word at the end of a line. Add the full word also.
	const joined = text.replace(/(\p{L}+)-\n(\p{L}+)/gu, "$1 $2 $1$2")
	return (joined.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) =>
		word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word,
	)
}

/** Split a section at line breaks into passages. Each passage repeats the last line of the one before it. */
export function toPassages(text: string): string[] {
	const passages: string[] = []
	let lines: string[] = []
	let length = 0
	const pieces = text.split("\n").flatMap((line) => line.match(new RegExp(`.{1,${PASSAGE_CHARS}}`, "gu")) ?? [])
	for (const line of pieces) {
		if (length + line.length > PASSAGE_CHARS && lines.length) {
			passages.push(lines.join("\n"))
			const last = lines[lines.length - 1]
			lines = last.length < PASSAGE_CHARS / 4 ? [last] : []
			length = lines.length ? last.length : 0
		}
		lines.push(line)
		length += line.length + 1
	}
	if (lines.length) {
		passages.push(lines.join("\n"))
	}
	return passages
}

/** Find the passages that match the query best. */
export function searchSections(
	documents: { name: string; sections: DocumentSection[] }[],
	query: string,
	limit: number,
): Passage[] {
	const queryTerms = [...new Set(toTerms(query))]
	if (!queryTerms.length) {
		return []
	}

	const candidates: (Passage & { counts: Map<string, number>; length: number })[] = []
	const passagesWithTerm = new Map<string, number>()
	let totalLength = 0
	let total = 0

	for (const { name, sections } of documents) {
		for (const section of sections) {
			for (const text of toPassages(section.text)) {
				const terms = toTerms(text)
				total++
				totalLength += terms.length
				const counts = new Map<string, number>()
				for (const term of terms) {
					if (queryTerms.includes(term)) {
						counts.set(term, (counts.get(term) ?? 0) + 1)
					}
				}
				if (counts.size) {
					counts.forEach((_, term) => passagesWithTerm.set(term, (passagesWithTerm.get(term) ?? 0) + 1))
					candidates.push({ document: name, section, text, score: 0, counts, length: terms.length })
				}
			}
		}
	}

	const averageLength = totalLength / total
	const phrase = query.trim().toLowerCase()
	for (const candidate of candidates) {
		for (const [term, count] of candidate.counts) {
			const matches = passagesWithTerm.get(term)!
			const rarity = Math.log(1 + (total - matches + 0.5) / (matches + 0.5))
			const lengthFactor = K1 * (1 - B + (B * candidate.length) / averageLength)
			candidate.score += (rarity * count * (K1 + 1)) / (count + lengthFactor)
		}
		// A passage with all the words is better than one that repeats a single word.
		candidate.score *= 0.5 + candidate.counts.size / queryTerms.length
		if (queryTerms.length > 1 && candidate.text.toLowerCase().includes(phrase)) {
			candidate.score *= 1.5
		}
	}

	const perSection = new Map<DocumentSection, number>()
	return candidates
		.sort((a, b) => b.score - a.score)
		.filter(({ section }) => {
			const count = (perSection.get(section) ?? 0) + 1
			perSection.set(section, count)
			return count <= MAX_PER_SECTION
		})
		.slice(0, limit)
		.map(({ document, section, text, score }) => ({ document, section, text, score }))
}
