import { memo, useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useEvent } from "react-use"

import {
	type ClineMessage,
	type ExtensionMessage,
	type TaskReviewClaimStatus,
	type TaskReviewRecord,
	type TaskReviewFinding,
	type TaskReviewPoint,
	type TaskReviewResponse,
	type TaskReviewRuling,
	MAX_COMPLETED_REVIEWS,
	OTHER_FAMILY,
	getReviewPoints,
	getSelection,
	selectReviewer,
} from "@kit-pilot/types"

import { cn } from "@src/lib/utils"
import { vscode } from "@src/utils/vscode"
import { Button, Popover, PopoverContent, PopoverTrigger, StandardTooltip } from "@src/components/ui"
import { useKitPilotPortal } from "@src/components/ui/hooks/useKitPilotPortal"
import { useExtensionState } from "@src/context/ExtensionStateContext"

import { type ChatModel, ModelContextLength, getContextLength } from "./ModelSelector"

/** "claude", "gpt" or "other". A reviewer of the same group shares the blind spots of the task model. */
function familyGroup(family: string): string {
	const lower = family.toLowerCase()
	if (lower.startsWith("claude")) return "claude"
	if (lower.startsWith("gpt") || /^o\d/.test(lower)) return "gpt"
	return lower.split("-")[0]
}

/**
 * The task review in the chat: the Review button under a completed task, and
 * the card that shows the review. See docs/design/2026-12-08-task-review.md.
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

function send(reviewAction: ReviewAction, messageTs: number) {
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

/** The Review button under the completion summary with this `ts`. */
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
		<div className="flex items-center mt-2 ml-6">
			<StandardTooltip content={t("chat:taskReview.button.tooltip")}>
				<Button
					variant="ghost"
					size="sm"
					className={cn("kitpilot-glass-button", candidates.length > 0 && "kitpilot-glass-left")}
					onClick={() => start()}>
					<span className="codicon codicon-checklist mr-1" />
					{again ? t("chat:taskReview.button.again") : t("chat:taskReview.button.review")}
					{reviewerName && <span className="ml-1 opacity-70">· {reviewerName}</span>}
				</Button>
			</StandardTooltip>
			{candidates.length > 0 && (
				<Popover open={open} onOpenChange={setOpen}>
					<StandardTooltip content={t("chat:taskReview.picker.tooltip")}>
						<PopoverTrigger asChild>
							<Button
								variant="ghost"
								size="sm"
								className="kitpilot-glass-button kitpilot-glass-right px-1.5"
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

const CLAIM_ICONS: Record<TaskReviewClaimStatus, { icon: string; color: string }> = {
	supported: { icon: "codicon-pass", color: "var(--vscode-charts-green)" },
	not_supported: { icon: "codicon-question", color: "var(--vscode-charts-yellow)" },
	contradicted: { icon: "codicon-error", color: "var(--vscode-errorForeground)" },
}

const VERDICT_COLORS: Record<string, string> = {
	approve: "var(--vscode-charts-green)",
	changes_requested: "var(--vscode-charts-yellow)",
	reject: "var(--vscode-errorForeground)",
}

interface ReviewPointRowProps {
	point: TaskReviewPoint
	finding?: TaskReviewFinding
	claimStatus?: TaskReviewClaimStatus
	checked: boolean
	canSelect: boolean
	onToggle: () => void
	response?: TaskReviewResponse
	ruling?: TaskReviewRuling
	author?: string
}

/** One point of the review: a checkbox, the point, and its discussion. */
function ReviewPointRow({
	point,
	finding,
	claimStatus,
	checked,
	canSelect,
	onToggle,
	response,
	ruling,
	author,
}: ReviewPointRowProps) {
	const { t } = useTranslation()
	const icon =
		point.kind === "claim"
			? CLAIM_ICONS[claimStatus ?? "not_supported"]
			: point.severity === "blocking"
				? { icon: "codicon-error", color: "var(--vscode-errorForeground)" }
				: { icon: "codicon-info", color: "var(--vscode-charts-blue)" }

	return (
		<div className="flex gap-2 text-sm" data-testid={`review-point-${point.id}`}>
			<input
				type="checkbox"
				className="mt-0.5 shrink-0"
				checked={checked}
				disabled={!canSelect}
				onChange={onToggle}
				aria-label={t("chat:taskReview.selectPoint", { id: point.id })}
			/>
			<div className="flex flex-col min-w-0">
				<div className="flex gap-2 items-start">
					<span className={`codicon ${icon.icon} shrink-0 mt-0.5`} style={{ color: icon.color }} />
					<span className="opacity-60 shrink-0">{point.id}</span>
					<span className="font-bold">
						{point.kind === "claim"
							? `${t(`chat:taskReview.claimStatus.${claimStatus ?? "not_supported"}`)}: `
							: ""}
						{point.title}
					</span>
				</div>
				<div className="ml-6">
					{finding && finding.linkable !== false && (
						<a
							href="#"
							onClick={(e) => {
								e.preventDefault()
								vscode.postMessage({
									type: "openFile",
									text: `./${finding.file}`,
									values: finding.line ? { line: finding.line } : undefined,
								})
							}}>
							{finding.line ? `${finding.file}:${finding.line}` : finding.file}
						</a>
					)}
					{finding && finding.linkable === false && <span className="opacity-70">{finding.file}</span>}
					{point.detail && <div>{point.detail}</div>}
					{point.suggestion && (
						<div className="opacity-80">
							{t("chat:taskReview.suggestion")} {point.suggestion}
						</div>
					)}
					{response && (
						<div className="mt-1">
							<span className="font-bold">
								{author ?? t("chat:taskReview.discussion.taskModel")}:{" "}
								{t(`chat:taskReview.discussion.${response.position}`)}
							</span>{" "}
							<span className="opacity-80">{response.argument}</span>
						</div>
					)}
					{ruling && (
						<div>
							<span className="font-bold">
								{t("chat:taskReview.discussion.reviewer")}:{" "}
								{t(`chat:taskReview.discussion.${ruling.ruling}`)}
							</span>{" "}
							<span className="opacity-80">{ruling.reason}</span>
						</div>
					)}
				</div>
			</div>
		</div>
	)
}

/** The card of a `task_review` message. */
export const TaskReviewCard = memo(({ message }: { message: ClineMessage }) => {
	const { t } = useTranslation()
	const { clineMessages } = useExtensionState()
	const record = parseReviewRecord(message)
	if (!record) return null

	const pending = isCompletionPending(clineMessages, record.askTs)
	const review = record.review
	const deliberation = record.deliberation
	const discussing = deliberation?.status === "running"
	const canAct = record.status === "done" && !!review && !record.decision && !record.stale && pending && !discussing
	// The selection is locked while the discussion runs.
	const canSelect = canAct
	const isStale = record.status === "done" && !record.decision && (record.stale || !pending)
	const reviewer = record.reviewer
	const points = review ? getReviewPoints(review) : []
	const supportedClaims = review ? review.claims.filter((claim) => claim.status === "supported") : []
	const selection = getSelection(record)
	const canDiscuss = points.length > 0 && deliberation?.status !== "done"
	// A review from 0.2.17 or 0.2.18 has no list of the sent points.
	const sentCount = record.sentIds?.length ?? points.filter((point) => point.severity === "blocking").length

	const toggle = (id: string) => {
		const ids = selection.includes(id) ? selection.filter((item) => item !== id) : [...selection, id]
		vscode.postMessage({ type: "taskReview", reviewAction: "select", messageTs: message.ts, values: { ids } })
	}

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-2 font-bold">
				<span className="codicon codicon-checklist" />
				<span>{t("chat:taskReview.title")}</span>
				{reviewer && <span className="font-normal opacity-70">{reviewer.name}</span>}
				<div className="grow" />
				{record.cost > 0 && <span className="font-normal opacity-70">${record.cost.toFixed(4)}</span>}
			</div>

			{reviewer?.sameAsWorking && <div className="text-sm opacity-80">{t("chat:taskReview.sameModel")}</div>}

			{record.status === "running" && (
				<div className="flex items-center gap-2 text-sm">
					<span className="codicon codicon-loading codicon-modifier-spin" />
					<span>{record.progress ?? t("chat:taskReview.running")}</span>
				</div>
			)}

			{record.status === "cancelled" && (
				<div className="text-sm opacity-80">{t("chat:taskReview.cancelled")}</div>
			)}

			{record.status === "failed" && (
				<div className="flex flex-col gap-2">
					<div className="text-sm text-vscode-errorForeground">
						{record.error ?? t("chat:taskReview.failed")}
					</div>
					{pending && (
						<div>
							<Button variant="secondary" size="sm" onClick={() => send("retry", message.ts)}>
								{t("chat:taskReview.retry")}
							</Button>
						</div>
					)}
				</div>
			)}

			{record.status === "done" && review && (
				<div className="flex flex-col gap-3 border-l border-vscode-panel-border ml-2 pl-4">
					<div>
						<span className="font-bold" style={{ color: VERDICT_COLORS[review.verdict] }}>
							{t(`chat:taskReview.verdict.${review.verdict}`)}
						</span>
						<span className="ml-2">{review.summary}</span>
					</div>

					{record.noDiff && <div className="text-sm opacity-80">{t("chat:taskReview.noDiff")}</div>}

					{supportedClaims.length > 0 && (
						<div className="flex flex-col gap-1">
							<div className="font-bold text-sm">{t("chat:taskReview.supportedClaims")}</div>
							{supportedClaims.map((claim, index) => (
								<div key={index} className="flex gap-2 text-sm">
									<span
										className={`codicon ${CLAIM_ICONS.supported.icon} shrink-0`}
										style={{ color: CLAIM_ICONS.supported.color }}
										title={t("chat:taskReview.claimStatus.supported")}
									/>
									<span>
										{claim.claim}
										{claim.evidence && <span className="opacity-70"> {claim.evidence}</span>}
									</span>
								</div>
							))}
						</div>
					)}

					{points.length > 0 && (
						<div className="flex flex-col gap-2">
							<div className="font-bold text-sm">{t("chat:taskReview.points")}</div>
							{points.map((point) => (
								<ReviewPointRow
									key={point.id}
									point={point}
									finding={
										point.kind === "finding"
											? review.findings[Number(point.id.slice(1)) - 1]
											: undefined
									}
									claimStatus={
										point.kind === "claim"
											? review.claims[Number(point.id.slice(1)) - 1]?.status
											: undefined
									}
									checked={selection.includes(point.id)}
									canSelect={canSelect}
									onToggle={() => toggle(point.id)}
									response={deliberation?.responses.find((item) => item.id === point.id)}
									ruling={deliberation?.rulings.find((item) => item.id === point.id)}
									author={deliberation?.author}
								/>
							))}
						</div>
					)}

					{deliberation?.status === "running" && (
						<div className="flex items-center gap-2 text-sm">
							<span className="codicon codicon-loading codicon-modifier-spin" />
							<span>{deliberation.progress ?? t("chat:taskReview.discussion.running")}</span>
							<Button variant="outline" size="sm" onClick={() => send("stop", message.ts)}>
								{t("chat:taskReview.discussion.stop")}
							</Button>
						</div>
					)}
					{deliberation?.status === "failed" && (
						<div className="flex items-center gap-2 text-sm">
							<span className="text-vscode-errorForeground">
								{deliberation.error ?? t("chat:taskReview.discussion.failed")}
							</span>
							{canAct && (
								<Button variant="secondary" size="sm" onClick={() => send("retry", message.ts)}>
									{t("chat:taskReview.retry")}
								</Button>
							)}
						</div>
					)}
					{deliberation?.status === "cancelled" && (
						<div className="text-sm opacity-80">{t("chat:taskReview.discussion.cancelled")}</div>
					)}
					{deliberation?.status === "done" && (
						<div className="text-sm opacity-80">{t("chat:taskReview.discussion.done")}</div>
					)}

					<div className="flex flex-wrap gap-2">
						{!record.noDiff && (
							<Button variant="outline" size="sm" onClick={() => send("openChanges", message.ts)}>
								{t("chat:taskReview.openChanges")}
							</Button>
						)}
						<Button variant="outline" size="sm" onClick={() => send("copy", message.ts)}>
							{t("chat:taskReview.copy")}
						</Button>
					</div>

					{canAct && (
						<div className="flex flex-wrap gap-2">
							{canDiscuss && (
								<StandardTooltip
									content={
										reviewer?.sameAsWorking
											? t("chat:taskReview.discussion.sameModel")
											: t("chat:taskReview.discussion.tooltip")
									}>
									<Button variant="secondary" size="sm" onClick={() => send("discuss", message.ts)}>
										<span className="codicon codicon-comment-discussion mr-1" />
										{t("chat:taskReview.discuss")}
									</Button>
								</StandardTooltip>
							)}
							<StandardTooltip content={t("chat:taskReview.fixSelectedTooltip")}>
								<Button
									variant="primary"
									size="sm"
									disabled={selection.length === 0}
									onClick={() => send("requestChanges", message.ts)}>
									{t("chat:taskReview.fixSelected", { count: selection.length })}
								</Button>
							</StandardTooltip>
							<StandardTooltip content={t("chat:taskReview.acceptTooltip")}>
								<Button variant="secondary" size="sm" onClick={() => send("approve", message.ts)}>
									{t("chat:taskReview.accept")}
								</Button>
							</StandardTooltip>
							<StandardTooltip content={t("chat:taskReview.rejectTooltip")}>
								<Button variant="destructive" size="sm" onClick={() => send("reject", message.ts)}>
									{t("chat:taskReview.reject")}
								</Button>
							</StandardTooltip>
						</div>
					)}

					{record.decision === "approve" && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<span className="codicon codicon-pass" style={{ color: "var(--vscode-charts-green)" }} />
							<span>{t("chat:taskReview.decided.approve")}</span>
							{pending && (
								<Button
									variant="secondary"
									size="sm"
									onClick={() => vscode.postMessage({ type: "clearTask" })}>
									{t("chat:startNewTask.title")}
								</Button>
							)}
						</div>
					)}
					{record.decision === "changes_requested" && (
						<div className="text-sm opacity-80">
							{t("chat:taskReview.decided.changes_requested", { count: sentCount })}
						</div>
					)}
					{record.decision === "reject" && (
						<div className="text-sm opacity-80">
							{t("chat:taskReview.decided.reject")}{" "}
							{record.restored ? t("chat:taskReview.restored") : t("chat:taskReview.notRestored")}
						</div>
					)}

					{isStale && <div className="text-sm opacity-80">{t("chat:taskReview.stale")}</div>}
				</div>
			)}
		</div>
	)
})
