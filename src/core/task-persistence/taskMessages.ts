import { safeWriteJson } from "../../utils/safeWriteJson"
import * as path from "path"
import * as fs from "fs/promises"

import type { ClineMessage } from "@kit-pilot/types"

import { fileExistsAtPath } from "../../utils/fs"

import { GlobalFileNames } from "../../shared/globalFileNames"
import { getTaskDirectoryPath } from "../../utils/storage"

export type ReadTaskMessagesOptions = {
	taskId: string
	globalStoragePath: string
}

export async function readTaskMessages({
	taskId,
	globalStoragePath,
}: ReadTaskMessagesOptions): Promise<ClineMessage[]> {
	const taskDir = await getTaskDirectoryPath(globalStoragePath, taskId)
	const filePath = path.join(taskDir, GlobalFileNames.uiMessages)
	const fileExists = await fileExistsAtPath(filePath)

	if (fileExists) {
		try {
			const parsedData = JSON.parse(await fs.readFile(filePath, "utf8"))
			if (!Array.isArray(parsedData)) {
				console.warn(
					`[readTaskMessages] Parsed data is not an array (got ${typeof parsedData}), returning empty. TaskId: ${taskId}, Path: ${filePath}`,
				)
				return []
			}
			return parsedData
		} catch (error) {
			console.warn(
				`[readTaskMessages] Failed to parse ${filePath} for task ${taskId}, returning empty: ${error instanceof Error ? error.message : String(error)}`,
			)
			return []
		}
	}

	return []
}

export type SaveTaskMessagesOptions = {
	messages: ClineMessage[]
	taskId: string
	globalStoragePath: string
}

/** The write that did not start yet and the last write, by file. */
const writes = new Map<string, { last: Promise<void>; waiting?: { messages: ClineMessage[]; done: Promise<void> } }>()

/**
 * Writes the messages of a task. The writes of one file are in order. Without
 * the order, an older list that waits for the file lock can replace a newer
 * list, and the last messages of the task are lost. A write that waits takes
 * the newest list.
 */
export async function saveTaskMessages({ messages, taskId, globalStoragePath }: SaveTaskMessagesOptions) {
	const key = path.join(globalStoragePath, taskId)
	const entry = writes.get(key) ?? { last: Promise.resolve() }
	writes.set(key, entry)
	if (entry.waiting) {
		entry.waiting.messages = messages
		return entry.waiting.done
	}

	const waiting = { messages, done: Promise.resolve() }
	waiting.done = entry.last.then(async () => {
		entry.waiting = undefined
		const taskDir = await getTaskDirectoryPath(globalStoragePath, taskId)
		await safeWriteJson(path.join(taskDir, GlobalFileNames.uiMessages), waiting.messages)
	})
	entry.waiting = waiting
	// A failed write rejects for its callers only. The next write still runs.
	const last = waiting.done.catch(() => {})
	entry.last = last
	void last.then(() => {
		if (entry.last === last && !entry.waiting) writes.delete(key)
	})
	return waiting.done
}
