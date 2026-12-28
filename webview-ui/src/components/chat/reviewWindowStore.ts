import { useSyncExternalStore } from "react"

import type { TaskReviewSpeaker } from "@kit-pilot/types"

function createStore<T>(initial: T) {
	let state = initial
	const listeners = new Set<() => void>()
	const subscribe = (listener: () => void) => {
		listeners.add(listener)
		return () => listeners.delete(listener)
	}
	return {
		set: (next: T) => {
			state = next
			listeners.forEach((listener) => listener())
		},
		get: () => state,
		use: () => useSyncExternalStore(subscribe, () => state),
	}
}

/**
 * The view state of the review window. The review card, the chat view and the
 * window use it. The review itself is in the `task_review` message.
 */
interface ReviewWindowState {
	/** The `ts` of the review that the user opened. It has priority over the active review. */
	openedTs?: number
	/** The `ts` of the review that the user minimized. A new review opens the window again. */
	minimizedTs?: number
}

const windowStore = createStore<ReviewWindowState>({})
export const setReviewWindow = windowStore.set
export const useReviewWindowState = windowStore.use

/** What the chat box does while the window is open for a review. */
export interface ReviewChatState {
	/** The `ts` of the review that this state belongs to. The state of a different review does not apply. */
	reviewTs?: number
	/** `ask`: the message is a question about the review. `task`: the message continues the task. */
	target?: "ask" | "task"
	to?: TaskReviewSpeaker
	/** Undefined means the full review. */
	pointId?: string
}

const chatStore = createStore<ReviewChatState>({})
export const setReviewChat = chatStore.set
export const useReviewChatState = chatStore.use
