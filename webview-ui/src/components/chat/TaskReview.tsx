import { memo, useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useEvent } from "react-use"

import {
	type ClineMessage,
	type ExtensionMessage,
	type TaskReviewClaimStatus,
	type TaskReviewRecord,
	MAX_COMPLETED_REVIEWS,
	OTHER_FAMILY,
	getReviewPoints,
	hasTaskContinued,
	selectReviewer,
} from "@kit-pilot/types"

import { cn } from "@src/lib/utils"
import { vscode } from "@src/utils/vscode"
import { Button, Popover, PopoverContent, PopoverTrigger, StandardTooltip } from "@src/components/ui"
import { useKitPilotPortal } from "@src/components/ui/hooks/useKitPilotPortal"
import { useExtensionState } from "@src/context/ExtensionStateContext"

import { type ChatModel, ModelContextLength, getContextLength } from "./ModelSelector"
import { setReviewWindow, useReviewWindowState } from "./reviewWindowStore"

/** "claude", "gpt" or "other". A reviewer of the same group shares the blind spots of the task model. */
function familyGroup(family: string): string {
	const lower = family.toLowerCase()
	if (lower.startsWith("claude")) return "claude"
	if (lower.startsWith("gpt") || /^o\d/.test(lower)) return "gpt"
	return lower.split("-")[0]
}

/**
 * The task review in the chat: the Review button under a completed task, and
 * the card with its result. `ReviewWindow` shows the discussion and the
 * decisions. See docs/design/2026-12-25-review-window.md.
 */

type ReviewAction =
	| "start"
	| "approve"
	| "requestChanges"
	| "reject"
	| "openChanges"
	| "copy"
	| "retry"
	| "discuss"
	| "stop"

export function sendReviewAction(reviewAction: ReviewAction, messageTs: number) {
	vscode.postMessage({ type: "taskReview", reviewAction, messageTs })
}

export function parseReviewRecord(message: ClineMessage): TaskReviewRecord | undefined {
	if (message.type !== "say" || message.say !== "task_review" || !message.text) return undefined
	try {
		return JSON.parse(message.text) as TaskReviewRecord
	} catch {
		return undefined
	}
}

/** The `completion_result` ask that follows a completion summary. */
export function findCompletionAsk(messages: ClineMessage[], sayTs: number): ClineMessage | undefined {
	const index = messages.findIndex((message) => message.ts === sayTs)
	if (index === -1) return undefined
	for (let i = index + 1; i < messages.length; i++) {
		const message = messages[i]
		if (message.type === "ask") return message.ask === "completion_result" ? message : undefined
		if (message.say === "completion_result") return undefined
	}
	return undefined
}

/**
 * True while the completion prompt waits for an answer: only review messages
 * and checkpoints come after it. The extension checks this again before it acts.
 */
export function isCompletionPending(messages: ClineMessage[], askTs: number): boolean {
	const index = messages.findIndex((message) => message.ts === askTs)
	if (index === -1 || messages[index].partial) return false
	return messages
		.slice(index + 1)
		.every(
			(message) =>
				message.type === "say" && (message.say === "task_review" || message.say === "checkpoint_saved"),
		)
}

export interface ShownReview {
	message: ClineMessage
	record: TaskReviewRecord
}

/**
 * The review that the user can act on now or later: the latest review, if it
 * has no decision. A completed review with points stays open when the user
 * continues the task.
 */
export function findActiveReview(messages: ClineMessage[]): ShownReview | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const record = parseReviewRecord(messages[i])
		if (!record) continue
		const pending = isCompletionPending(messages, record.askTs)
		if (record.status !== "done" && !pending) continue
		const open = !record.decision && !record.stale && (pending || hasPoints(record))
		return open ? { message: messages[i], record } : undefined
	}
	return undefined
}

function hasPoints(record: TaskReviewRecord): boolean {
	return !!record.review && getReviewPoints(record.review).length > 0
}

/** The models that can review: the same vendor as the task model, and not the "auto" model. */
function reviewCandidates(models: ChatModel[], vendor?: string): ChatModel[] {
	return models.filter((model) => model.family && model.vendor === vendor && !/auto$/i.test(model.family))
}

/**
 * The Review button under the completion summary with this `ts`. The arrow next
 * to it opens a list of reviewer models. A model from the list starts the
 * review and becomes the default reviewer.
 */
export const TaskReviewButton = memo(({ sayTs }: { sayTs: number }) => {
	const { t } = useTranslation()
	const { clineMessages, taskReviewMode, taskReviewModel, currentTaskItem, apiConfiguration } = useExtensionState()
	const [models, setModels] = useState<ChatModel[]>([])
	const [open, setOpen] = useState(false)
	const portalContainer = useKitPilotPortal("kitpilot-portal")

	const isCopilot = apiConfiguration?.apiProvider === "vscode-lm"
	const working = apiConfiguration?.vsCodeLmModelSelector

	useEffect(() => {
		if (isCopilot) vscode.postMessage({ type: "requestVsCodeLmModels" })
	}, [isCopilot])

	const onMessage = useCallback((event: MessageEvent) => {
		const message: ExtensionMessage = event.data
		if (message.type === "vsCodeLmModels") setModels(message.vsCodeLmModels ?? [])
	}, [])
	useEvent("message", onMessage)

	const candidates = useMemo(() => reviewCandidates(models, working?.vendor), [models, working?.vendor])
	const recommended = useMemo(() => {
		if (!working?.family || candidates.length === 0) return undefined
		const toCandidate = (model: ChatModel) => ({
			vendor: model.vendor ?? "",
			family: model.family ?? "",
			maxInputTokens: model.maxInputTokens,
		})
		return selectReviewer(
			{ vendor: working.vendor ?? "", family: working.family },
			candidates.map(toCandidate),
			OTHER_FAMILY,
		)
	}, [candidates, working?.vendor, working?.family])

	if (!taskReviewMode || taskReviewMode === "off" || currentTaskItem?.parentTaskId) return null
	const ask = findCompletionAsk(clineMessages, sayTs)
	if (!ask || !isCompletionPending(clineMessages, ask.ts)) return null

	const records = clineMessages.map(parseReviewRecord).filter((record): record is TaskReviewRecord => !!record)
	// The review card of this completion shows its own buttons.
	if (records.some((record) => record.askTs === ask.ts)) return null
	if (records.filter((record) => record.status === "done").length >= MAX_COMPLETED_REVIEWS) return null

	const again = records.some((record) => record.decision === "changes_requested")
	const chosen =
		taskReviewModel && taskReviewModel !== OTHER_FAMILY
			? candidates.find((model) => model.family?.toLowerCase() === taskReviewModel.toLowerCase())?.family
			: undefined
	const reviewerName = chosen ?? recommended?.family
	const isSameFamily = (family?: string) =>
		!!family && !!working?.family && familyGroup(family) === familyGroup(working.family)

	const start = () => vscode.postMessage({ type: "taskReview", reviewAction: "start", messageTs: ask.ts })
	// The menu only selects the reviewer. Review starts the review.
	const chooseReviewer = (reviewer: string) => {
		setOpen(false)
		vscode.postMessage({ type: "taskReview", reviewAction: "selectReviewer", text: reviewer })
	}

	return (
		<div className="flex items-center mt-2 ml-6 min-w-0">
			<StandardTooltip content={t("chat:taskReview.button.tooltip")}>
				<Button
					variant="ghost"
					size="sm"
					className={cn("kitpilot-glass-button min-w-0", candidates.length > 0 && "kitpilot-glass-left")}
					onClick={() => start()}>
					<span className="codicon codicon-checklist mr-1 shrink-0" />
					{again ? t("chat:taskReview.button.again") : t("chat:taskReview.button.review")}
					{reviewerName && <span className="ml-1 opacity-70 truncate">· {reviewerName}</span>}
				</Button>
			</StandardTooltip>
			{candidates.length > 0 && (
				<Popover open={open} onOpenChange={setOpen}>
					<StandardTooltip content={t("chat:taskReview.picker.tooltip")}>
						<PopoverTrigger asChild>
							<Button
								variant="ghost"
								size="sm"
								className="kitpilot-glass-button kitpilot-glass-right px-1.5 shrink-0"
								aria-label={t("chat:taskReview.picker.tooltip")}
								data-testid="task-review-picker">
								<span className="codicon codicon-chevron-down" />
							</Button>
						</PopoverTrigger>
					</StandardTooltip>
					<PopoverContent
						align="start"
						sideOffset={4}
						container={portalContainer}
						className="p-0 overflow-hidden w-[300px]">
						<div className="px-3 pt-2 pb-1 text-xs opacity-70">{t("chat:taskReview.picker.title")}</div>
						<div className="max-h-[300px] overflow-y-auto pb-1">
							<div
								onClick={() => chooseReviewer(OTHER_FAMILY)}
								className={cn(
									"px-3 py-1 text-sm cursor-pointer flex items-center gap-2 hover:bg-vscode-list-hoverBackground",
									!chosen &&
										"bg-vscode-list-activeSelectionBackground text-vscode-list-activeSelectionForeground",
								)}>
								<span className="flex-1 min-w-0 truncate">
									{t("chat:taskReview.picker.automatic")}
									{recommended && <span className="opacity-70"> ({recommended.family})</span>}
								</span>
								{!chosen && <span className="codicon codicon-check text-xs shrink-0" />}
							</div>
							<div className="my-1 border-t border-vscode-dropdown-border" />
							{candidates.map((model) => {
								const selected = model.family === chosen
								return (
									<div
										key={`${model.vendor}/${model.family}`}
										onClick={() => chooseReviewer(model.family!)}
										className={cn(
											"px-3 py-1 text-sm cursor-pointer flex items-center gap-2 hover:bg-vscode-list-hoverBackground",
											selected &&
												"bg-vscode-list-activeSelectionBackground text-vscode-list-activeSelectionForeground",
										)}>
										<span className="flex-1 min-w-0 truncate">{model.family}</span>
										{isSameFamily(model.family) && (
											<StandardTooltip content={t("chat:taskReview.picker.sameFamily")}>
												<span className="codicon codicon-warning text-xs shrink-0 text-vscode-charts-yellow" />
											</StandardTooltip>
										)}
										{model.family === recommended?.family && (
											<span className="text-xs shrink-0 opacity-70">
												{t("chat:taskReview.picker.recommended")}
											</span>
										)}
										<ModelContextLength value={getContextLength(model)} />
										{selected && <span className="codicon codicon-check text-xs shrink-0" />}
									</div>
								)
							})}
						</div>
						<div className="px-3 py-2 text-xs opacity-70 border-t border-vscode-dropdown-border">
							{t("chat:taskReview.picker.note")}
						</div>
					</PopoverContent>
				</Popover>
			)}
		</div>
	)
})

export const CLAIM_ICONS: Record<TaskReviewClaimStatus, { icon: string; color: string }> = {
	supported: { icon: "codicon-pass", color: "var(--vscode-charts-green)" },
	not_supported: { icon: "codicon-question", color: "var(--vscode-charts-yellow)" },
	contradicted: { icon: "codicon-error", color: "var(--vscode-errorForeground)" },
}

export const VERDICT_COLORS: Record<string, string> = {
	approve: "var(--vscode-charts-green)",
	changes_requested: "var(--vscode-charts-yellow)",
	reject: "var(--vscode-errorForeground)",
}

/** The text for the state of a review that has no buttons: failed, stopped, decided or stale. */
export function useReviewResult() {
	const { t } = useTranslation()
	const resultText = useCallback(
		(record: TaskReviewRecord, pending: boolean, open = pending): string | undefined => {
			if (record.status === "failed") return record.error ?? t("chat:taskReview.failed")
			if (record.status === "cancelled" || (record.status === "running" && !pending)) {
				return pending ? t("chat:taskReview.stopped") : t("chat:taskReview.cancelled")
			}
			if (record.decision === "approve") return t("chat:taskReview.decided.approve")
			if (record.decision === "changes_requested") {
				// A review from 0.2.17 or 0.2.18 has no list of the sent points.
				const count =
					record.sentIds?.length ??
					(record.review ? getReviewPoints(record.review) : []).filter(
						(point) => point.severity === "blocking",
					).length
				return t("chat:taskReview.decided.changes_requested", { count })
			}
			if (record.decision === "reject") {
				return `${t("chat:taskReview.decided.reject")} ${
					record.restored ? t("chat:taskReview.restored") : t("chat:taskReview.notRestored")
				}`
			}
			if (record.status === "done" && (record.stale || !open)) return t("chat:taskReview.stale")
			return undefined
		},
		[t],
	)
	return { resultText }
}

/** The card of a `task_review` message: the result of the review. The review window shows the discussion. */
export const TaskReviewCard = memo(({ message }: { message: ClineMessage }) => {
	const { t } = useTranslation()
	const { clineMessages } = useExtensionState()
	const { openedTs, minimizedTs } = useReviewWindowState()
	const { resultText } = useReviewResult()
	const record = parseReviewRecord(message)
	if (!record) return null

	const pending = isCompletionPending(clineMessages, record.askTs)
	const active = findActiveReview(clineMessages)?.message.ts === message.ts
	const inWindow =
		openedTs === message.ts ||
		(active &&
			!hasTaskContinued(clineMessages, record.askTs) &&
			openedTs === undefined &&
			minimizedTs !== message.ts)
	const result = resultText(record, pending, active)

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-2 font-bold">
				<span className="codicon codicon-checklist" />
				<span>{t("chat:taskReview.title")}</span>
				{record.reviewer && <span className="font-normal opacity-70 truncate">{record.reviewer.name}</span>}
				<div className="grow" />
				{record.cost > 0 && <span className="font-normal opacity-70">${record.cost.toFixed(4)}</span>}
			</div>
			<div className="flex flex-wrap items-center gap-2 text-sm">
				{result ? (
					<span className={record.status === "failed" ? "text-vscode-errorForeground" : "opacity-80"}>
						{result}
					</span>
				) : record.review ? (
					<span className="font-bold" style={{ color: VERDICT_COLORS[record.review.verdict] }}>
						{t(`chat:taskReview.verdict.${record.review.verdict}`)}
					</span>
				) : (
					<span className="opacity-80">{t("chat:taskReview.running")}</span>
				)}
				{!inWindow && (
					<Button variant="secondary" size="sm" onClick={() => setReviewWindow({ openedTs: message.ts })}>
						<span className="codicon codicon-comment-discussion mr-1" />
						{t("chat:taskReview.window.show")}
					</Button>
				)}
			</div>
		</div>
	)
})
