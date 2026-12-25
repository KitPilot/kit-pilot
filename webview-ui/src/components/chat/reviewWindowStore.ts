import { useSyncExternalStore } from "react"

/**
 * The view state of the review window. The review card, the chat view and the
 * window use it. The review itself is in the `task_review` message.
 */
interface ReviewWindowState {
	/** The `ts` of the review that the user opened from its card. It has priority over the active review. */
	openedTs?: number
	/** The `ts` of the review that the user minimized. A new review opens the window again. */
	minimizedTs?: number
}

let state: ReviewWindowState = {}
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
	listeners.add(listener)
	return () => listeners.delete(listener)
}

export function setReviewWindow(next: ReviewWindowState) {
	state = next
	listeners.forEach((listener) => listener())
}

export function useReviewWindowState(): ReviewWindowState {
	return useSyncExternalStore(subscribe, () => state)
}
