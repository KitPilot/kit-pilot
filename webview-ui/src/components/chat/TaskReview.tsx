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

type ReviewAction = "start" | "approve" | "requestChanges" | "reject" | "openChanges" | "copy" | "retry"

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

	const start = (reviewer?: string) => {
		setOpen(false)
		vscode.postMessage({ type: "taskReview", reviewAction: "start", messageTs: ask.ts, text: reviewer })
	}

	return (
		<div className="flex items-center mt-2 ml-6">
			<StandardTooltip content={t("chat:taskReview.button.tooltip")}>
				<Button
					variant="secondary"
					size="sm"
					className={candidates.length > 0 ? "rounded-r-none" : undefined}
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
								variant="secondary"
								size="sm"
								className="rounded-l-none border-l border-vscode-editor-background px-1"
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
								onClick={() => start(OTHER_FAMILY)}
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
										onClick={() => start(model.family)}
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

/** The card of a `task_review` message. */
export const TaskReviewCard = memo(({ message }: { message: ClineMessage }) => {
	const { t } = useTranslation()
	const { clineMessages } = useExtensionState()
	const record = parseReviewRecord(message)
	if (!record) return null

	const pending = isCompletionPending(clineMessages, record.askTs)
	const review = record.review
	const canDecide = record.status === "done" && !!review && !record.decision && !record.stale && pending
	const isStale = record.status === "done" && !record.decision && (record.stale || !pending)
	const reviewer = record.reviewer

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

					{review.claims.length > 0 && (
						<div className="flex flex-col gap-1">
							<div className="font-bold text-sm">{t("chat:taskReview.claims")}</div>
							{review.claims.map((claim, index) => (
								<div key={index} className="flex gap-2 text-sm">
									<span
										className={`codicon ${CLAIM_ICONS[claim.status].icon} shrink-0`}
										style={{ color: CLAIM_ICONS[claim.status].color }}
										title={t(`chat:taskReview.claimStatus.${claim.status}`)}
									/>
									<span>
										{claim.claim}
										{claim.evidence && <span className="opacity-70"> {claim.evidence}</span>}
									</span>
								</div>
							))}
						</div>
					)}

					{review.findings.length > 0 && (
						<div className="flex flex-col gap-1">
							<div className="font-bold text-sm">{t("chat:taskReview.findings")}</div>
							{review.findings.map((finding, index) => (
								<div key={index} className="flex flex-col text-sm">
									<div className="flex gap-2">
										<span
											className={`codicon ${finding.severity === "blocking" ? "codicon-error" : "codicon-info"} shrink-0`}
											style={{
												color:
													finding.severity === "blocking"
														? "var(--vscode-errorForeground)"
														: "var(--vscode-charts-blue)",
											}}
										/>
										<span className="font-bold">{finding.title}</span>
									</div>
									<div className="ml-6">
										{finding.linkable !== false ? (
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
										) : (
											<span className="opacity-70">{finding.file}</span>
										)}
										<div>{finding.detail}</div>
										{finding.suggestion && (
											<div className="opacity-80">
												{t("chat:taskReview.suggestion")} {finding.suggestion}
											</div>
										)}
									</div>
								</div>
							))}
						</div>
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

					{canDecide && (
						<div className="flex flex-wrap gap-2">
							<Button variant="primary" size="sm" onClick={() => send("approve", message.ts)}>
								{t("chat:taskReview.approve")}
							</Button>
							<StandardTooltip content={t("chat:taskReview.requestChangesTooltip")}>
								<Button
									variant="secondary"
									size="sm"
									onClick={() => send("requestChanges", message.ts)}>
									{t("chat:taskReview.requestChanges")}
								</Button>
							</StandardTooltip>
							<StandardTooltip content={t("chat:taskReview.rejectTooltip")}>
								<Button variant="destructive" size="sm" onClick={() => send("reject", message.ts)}>
									{t("chat:taskReview.reject")}
								</Button>
							</StandardTooltip>
						</div>
					)}

					{record.decision && (
						<div className="text-sm opacity-80">
							{t(`chat:taskReview.decided.${record.decision}`)}
							{record.decision === "reject" &&
								(record.restored
									? ` ${t("chat:taskReview.restored")}`
									: ` ${t("chat:taskReview.notRestored")}`)}
						</div>
					)}

					{isStale && <div className="text-sm opacity-80">{t("chat:taskReview.stale")}</div>}
				</div>
			)}
		</div>
	)
})
