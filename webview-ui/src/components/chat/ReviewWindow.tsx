import { type ReactNode, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import {
	type ClineMessage,
	type TaskReviewClaimStatus,
	type TaskReviewLogEntry,
	type TaskReviewPhase,
	type TaskReviewPoint,
	type TaskReviewRecord,
	getReviewPoints,
	getSelection,
} from "@kit-pilot/types"

import { cn } from "@src/lib/utils"
import { vscode } from "@src/utils/vscode"
import { Button, StandardTooltip } from "@src/components/ui"

import {
	CLAIM_ICONS,
	VERDICT_COLORS,
	isCompletionPending,
	parseReviewRecord,
	sendReviewAction,
	useReviewResult,
} from "./TaskReview"
import { setReviewWindow, useReviewWindowState } from "./reviewWindowStore"

/**
 * The review window: the discussion of the reviewer and the task model, in a
 * window above the chat box. See docs/design/2026-12-25-review-window.md.
 */

interface ShownReview {
	message: ClineMessage
	record: TaskReviewRecord
}

/** The review that waits for the user or that runs: its completion prompt has no answer yet. */
export function findActiveReview(messages: ClineMessage[]): ShownReview | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const record = parseReviewRecord(messages[i])
		if (!record) continue
		const active = !record.decision && !record.stale && isCompletionPending(messages, record.askTs)
		return active ? { message: messages[i], record } : undefined
	}
	return undefined
}

/** The review in the window, and if the window is minimized. */
export function useShownReview(messages: ClineMessage[]) {
	const { openedTs, minimizedTs } = useReviewWindowState()
	return useMemo(() => {
		const active = findActiveReview(messages)
		const openedMessage = openedTs === undefined ? undefined : messages.find(({ ts }) => ts === openedTs)
		const openedRecord = openedMessage && parseReviewRecord(openedMessage)
		const shown = openedMessage && openedRecord ? { message: openedMessage, record: openedRecord } : active
		return {
			active,
			shown,
			minimized: !!shown && shown.message.ts === minimizedTs,
			// The decision buttons of the window replace Start New Task while the review runs or waits.
			hidesTaskButtons:
				!!active &&
				shown?.message.ts === active.message.ts &&
				active.message.ts !== minimizedTs &&
				(active.record.status === "running" || active.record.status === "done"),
		}
	}, [messages, openedTs, minimizedTs])
}

type LogGroup = { kind: "steps"; steps: string[] } | { kind: "text"; text: string }

/** The log of one part of the review. Steps in a row become one group. */
export function groupLog(log: TaskReviewLogEntry[] | undefined, phase: TaskReviewPhase): LogGroup[] {
	const groups: LogGroup[] = []
	for (const entry of log ?? []) {
		if (entry.phase !== phase) continue
		const last = groups.at(-1)
		if (entry.kind === "text") groups.push({ kind: "text", text: entry.text })
		else if (last?.kind === "steps") last.steps.push(entry.text)
		else groups.push({ kind: "steps", steps: [entry.text] })
	}
	return groups
}

type Speaker = "reviewer" | "author"

const SPEAKERS: Record<Speaker, { icon: string; color: string }> = {
	reviewer: { icon: "codicon-checklist", color: "var(--vscode-charts-yellow)" },
	author: { icon: "codicon-sparkle", color: "var(--vscode-charts-green)" },
}

function Avatar({ speaker, small }: { speaker: Speaker; small?: boolean }) {
	const { icon, color } = SPEAKERS[speaker]
	return (
		<span
			className={cn("grid place-items-center rounded-md shrink-0", small ? "size-5" : "size-6")}
			style={{ color, background: `color-mix(in srgb, ${color} 16%, transparent)` }}>
			<span className={`codicon ${icon}`} style={{ fontSize: small ? 12 : 14 }} />
		</span>
	)
}

/** One turn: all that a model says before the other model speaks. */
function Turn({ speaker, name, children }: { speaker: Speaker; name: string; children: ReactNode }) {
	const { t } = useTranslation()
	return (
		<div className="flex gap-2 py-2 border-t border-vscode-panel-border first:border-t-0">
			<Avatar speaker={speaker} />
			<div className="flex flex-col gap-1.5 min-w-0 flex-1 break-words">
				<div>
					<span className="font-bold" style={{ color: SPEAKERS[speaker].color }}>
						{name}
					</span>{" "}
					<span className="opacity-60">{t(`chat:taskReview.window.role.${speaker}`)}</span>
				</div>
				{children}
			</div>
		</div>
	)
}

function LogGroups({ groups }: { groups: LogGroup[] }) {
	const { t } = useTranslation()
	return groups.map((group, index) =>
		group.kind === "text" ? (
			<div key={index} className="whitespace-pre-wrap">
				{group.text}
			</div>
		) : (
			<details key={index} className="opacity-70">
				<summary className="cursor-pointer">
					{t("chat:taskReview.window.steps", { count: group.steps.length })}
				</summary>
				<ul className="m-0 mt-1 pl-5">
					{group.steps.map((step, stepIndex) => (
						<li key={stepIndex}>{step}</li>
					))}
				</ul>
			</details>
		),
	)
}

/** The definition of a point, for the tooltip of its ID. */
function PointDefinition({ point, claimStatus }: { point: TaskReviewPoint; claimStatus?: TaskReviewClaimStatus }) {
	const { t } = useTranslation()
	return (
		<div className="flex flex-col gap-1 text-left">
			<div className="opacity-70">
				{point.id} ·{" "}
				{point.kind === "claim"
					? t("chat:taskReview.window.claim", {
							status: t(`chat:taskReview.claimStatus.${claimStatus ?? "not_supported"}`),
						})
					: t(`chat:taskReview.window.finding.${point.severity}`)}
			</div>
			<div className="font-bold">{point.title}</div>
			{point.detail && <div>{point.detail}</div>}
			{point.file && <div className="opacity-70">{point.line ? `${point.file}:${point.line}` : point.file}</div>}
		</div>
	)
}

const DEFAULT_HEIGHT = 300
const MIN_HEIGHT = 160
const HEIGHT_KEY = "kitpilot.reviewWindow.height"

function readHeight(): number {
	try {
		return Math.max(MIN_HEIGHT, Number(localStorage.getItem(HEIGHT_KEY)) || DEFAULT_HEIGHT)
	} catch {
		return DEFAULT_HEIGHT
	}
}

interface ReviewWindowProps {
	messages: ClineMessage[]
	/** Called when the window changes its height, so the chat can stay at its end. */
	onHeightChange?: () => void
}

export const ReviewWindow = memo(({ messages, onHeightChange }: ReviewWindowProps) => {
	const { t } = useTranslation()
	const { active, shown, minimized } = useShownReview(messages)
	const { resultText } = useReviewResult()
	const [height, setHeight] = useState(readHeight)
	const [large, setLarge] = useState(false)
	const windowRef = useRef<HTMLElement>(null)
	const logRef = useRef<HTMLDivElement>(null)
	const atEnd = useRef(true)

	// A new review replaces an older review that the user opened.
	const activeTs = active?.message.ts
	const previousActiveTs = useRef(activeTs)
	useEffect(() => {
		if (activeTs !== undefined && activeTs !== previousActiveTs.current) setReviewWindow({})
		previousActiveTs.current = activeTs
	}, [activeTs])

	const shownTs = shown?.message.ts
	const text = shown?.message.text
	useLayoutEffect(() => {
		atEnd.current = true
	}, [shownTs, minimized])
	useLayoutEffect(() => {
		if (atEnd.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
	}, [shownTs, text, minimized, height, large])

	const onHeightChangeRef = useRef(onHeightChange)
	onHeightChangeRef.current = onHeightChange
	useEffect(() => {
		onHeightChangeRef.current?.()
	}, [shownTs, minimized, height, large])

	if (!shown) return null

	const { message, record } = shown
	const { ts } = message
	const { review, deliberation, reviewer } = record
	const pending = isCompletionPending(messages, record.askTs)
	const reviewing = record.status === "running" && pending
	const discussing = deliberation?.status === "running" && pending
	const isActive = active?.message.ts === ts
	const canAct = isActive && record.status === "done" && !!review && !discussing
	const failed = record.status === "failed" || record.status === "cancelled"
	const points = review ? getReviewPoints(review) : []
	const supported = review ? review.claims.filter((claim) => claim.status === "supported") : []
	const selection = getSelection(record)
	const canDiscuss = points.length > 0 && deliberation?.status !== "done"
	const reviewerName = reviewer?.name ?? t("chat:taskReview.discussion.reviewer")
	const authorName = deliberation?.author ?? t("chat:taskReview.discussion.taskModel")
	const claimStatusOf = (point: TaskReviewPoint) =>
		point.kind === "claim" ? review?.claims[Number(point.id.slice(1)) - 1]?.status : undefined

	const toggle = (id: string) => {
		const ids = selection.includes(id) ? selection.filter((item) => item !== id) : [...selection, id]
		vscode.postMessage({ type: "taskReview", reviewAction: "select", messageTs: ts, values: { ids } })
	}

	const pointCheckbox = (point: TaskReviewPoint, className?: string) => (
		<input
			type="checkbox"
			className={cn("shrink-0 m-0", className)}
			checked={selection.includes(point.id)}
			disabled={!canAct}
			onChange={() => toggle(point.id)}
			aria-label={t("chat:taskReview.selectPoint", { id: point.id })}
		/>
	)

	/** The ID of a point in an answer, with the definition of the point as its tooltip. */
	const reference = (id: string) => {
		const point = points.find((item) => item.id === id)
		if (!point) return <span className="font-bold">{id}</span>
		return (
			<StandardTooltip delay={200} content={<PointDefinition point={point} claimStatus={claimStatusOf(point)} />}>
				<span tabIndex={0} className="font-bold cursor-help underline decoration-dotted underline-offset-2">
					{id}
				</span>
			</StandardTooltip>
		)
	}

	const live = (progress: string) => (
		<div className="flex items-center gap-2 opacity-80" role="status">
			<span className="codicon codicon-loading codicon-modifier-spin" />
			<span className="min-w-0 break-words">{progress}</span>
		</div>
	)

	const renderPoint = (point: TaskReviewPoint) => {
		const finding = point.kind === "finding" ? review?.findings[Number(point.id.slice(1)) - 1] : undefined
		const claimStatus = claimStatusOf(point)
		const withdrawn = deliberation?.rulings.some((item) => item.id === point.id && item.ruling === "withdrawn")
		const place = finding ? (finding.line ? `${finding.file}:${finding.line}` : finding.file) : undefined
		return (
			<div
				key={point.id}
				className={cn("flex gap-2 items-start", withdrawn && "opacity-60")}
				data-testid={`review-point-${point.id}`}>
				{pointCheckbox(point, "mt-1")}
				<div className="min-w-0">
					<span className={cn("font-bold", withdrawn && "line-through")}>
						{point.id}:{" "}
						{point.kind === "claim"
							? `${t(`chat:taskReview.claimStatus.${claimStatus ?? "not_supported"}`)}: `
							: ""}
						{point.title}
					</span>{" "}
					{point.kind === "finding" && point.severity === "advisory" && (
						<span className="opacity-60">({t("chat:taskReview.window.advisory")}) </span>
					)}
					{point.detail}
					{finding && (
						<div>
							{finding.linkable === false ? (
								<span className="opacity-70">{finding.file}</span>
							) : (
								<a
									href="#"
									onClick={(event) => {
										event.preventDefault()
										vscode.postMessage({
											type: "openFile",
											text: `./${finding.file}`,
											values: finding.line ? { line: finding.line } : undefined,
										})
									}}>
									{place}
								</a>
							)}
						</div>
					)}
					{point.suggestion && (
						<div className="opacity-80">
							{t("chat:taskReview.suggestion")} {point.suggestion}
						</div>
					)}
				</div>
			</div>
		)
	}

	const answerLog = groupLog(record.log, "answer")
	const rulingLog = groupLog(record.log, "ruling")
	const hasAnswers = !!deliberation && deliberation.responses.length > 0

	const status = reviewing
		? t("chat:taskReview.window.status.reviewing")
		: discussing
			? t("chat:taskReview.window.status.discussing")
			: canAct
				? t("chat:taskReview.window.status.toFix", { count: selection.length })
				: failed || record.status === "running"
					? t("chat:taskReview.window.status.stopped")
					: t("chat:taskReview.window.status.closed")

	const iconButton = (icon: string, label: string, onClick: () => void) => (
		<StandardTooltip content={label}>
			<Button variant="ghost" size="icon" className="size-6 shrink-0" aria-label={label} onClick={onClick}>
				<span className={`codicon ${icon}`} />
			</Button>
		</StandardTooltip>
	)

	const resize = (next: number, save: boolean) => {
		const clamped = Math.round(Math.max(MIN_HEIGHT, Math.min(window.innerHeight * 0.7, next)))
		setLarge(false)
		setHeight(clamped)
		if (!save) return
		try {
			localStorage.setItem(HEIGHT_KEY, String(clamped))
		} catch {
			// The height is not saved. The window still works.
		}
	}

	const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
		const handle = event.currentTarget
		const startY = event.clientY
		const startHeight = windowRef.current?.offsetHeight ?? height
		let last = startHeight
		let moved = false
		handle.setPointerCapture(event.pointerId)
		const move = (moveEvent: PointerEvent) => {
			moved = true
			last = startHeight + startY - moveEvent.clientY
			resize(last, false)
		}
		const end = () => {
			handle.removeEventListener("pointermove", move)
			if (moved) resize(last, true)
		}
		handle.addEventListener("pointermove", move)
		handle.addEventListener("lostpointercapture", end, { once: true })
	}

	return (
		<section
			ref={windowRef}
			data-testid="review-window"
			aria-label={t("chat:taskReview.title")}
			className="kitpilot-review-window mx-3 mb-3 shrink-0 flex flex-col overflow-hidden rounded-xl bg-vscode-editor-background text-sm"
			style={minimized ? undefined : { height: large ? "65vh" : height, maxHeight: "70vh" }}>
			{!minimized && (
				<div
					role="separator"
					aria-orientation="horizontal"
					aria-label={t("chat:taskReview.window.height")}
					aria-valuenow={height}
					tabIndex={0}
					className="h-2.5 shrink-0 grid place-items-center cursor-ns-resize touch-none"
					onPointerDown={startDrag}
					onKeyDown={(event) => {
						if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
						event.preventDefault()
						const current = windowRef.current?.offsetHeight || height
						resize(current + (event.key === "ArrowUp" ? 20 : -20), true)
					}}>
					<span className="kitpilot-review-window__grip w-9 h-[3px] rounded" />
				</div>
			)}
			<header
				className={cn(
					"flex items-center gap-1.5 pl-3 pr-1.5 shrink-0",
					minimized ? "py-1" : "pb-1.5 border-b border-vscode-panel-border",
				)}>
				<span className="font-bold">{t("chat:taskReview.window.title")}</span>
				<StandardTooltip content={`${authorName}: ${t("chat:taskReview.window.role.author")}`}>
					<span className="inline-flex">
						<Avatar speaker="author" small />
					</span>
				</StandardTooltip>
				<StandardTooltip content={`${reviewerName}: ${t("chat:taskReview.window.role.reviewer")}`}>
					<span className="inline-flex">
						<Avatar speaker="reviewer" small />
					</span>
				</StandardTooltip>
				{/* Fix selected shows the same number, and a narrow panel has no space for both. */}
				<span className="ml-auto truncate opacity-70">{canAct && !minimized ? "" : status}</span>
				{review &&
					!minimized &&
					!record.noDiff &&
					iconButton("codicon-diff", t("chat:taskReview.openChanges"), () =>
						sendReviewAction("openChanges", ts),
					)}
				{review &&
					!minimized &&
					iconButton("codicon-copy", t("chat:taskReview.copy"), () => sendReviewAction("copy", ts))}
				{!minimized &&
					iconButton(
						large ? "codicon-screen-normal" : "codicon-screen-full",
						t(large ? "chat:taskReview.window.smaller" : "chat:taskReview.window.larger"),
						() => setLarge(!large),
					)}
				{isActive
					? iconButton(
							minimized ? "codicon-chevron-up" : "codicon-chevron-down",
							t(minimized ? "chat:taskReview.window.open" : "chat:taskReview.window.minimize"),
							() => setReviewWindow(minimized ? {} : { minimizedTs: ts }),
						)
					: iconButton("codicon-close", t("chat:taskReview.window.close"), () => setReviewWindow({}))}
			</header>

			{!minimized && (
				<div
					ref={logRef}
					className="flex-1 min-h-0 overflow-y-auto px-3"
					onScroll={({ currentTarget: log }) => {
						atEnd.current = log.scrollHeight - log.scrollTop - log.clientHeight < 24
					}}>
					<Turn speaker="reviewer" name={reviewerName}>
						{reviewer?.sameAsWorking && <div className="opacity-80">{t("chat:taskReview.sameModel")}</div>}
						<LogGroups groups={groupLog(record.log, "review")} />
						{review && (
							<>
								<div>
									<span className="font-bold" style={{ color: VERDICT_COLORS[review.verdict] }}>
										{t(`chat:taskReview.verdict.${review.verdict}`)}:
									</span>{" "}
									{review.summary}
								</div>
								{record.noDiff && <div className="opacity-80">{t("chat:taskReview.noDiff")}</div>}
								{supported.length > 0 && (
									<details>
										<summary className="cursor-pointer opacity-70">
											{t("chat:taskReview.window.supported", { count: supported.length })}
										</summary>
										{supported.map((claim, index) => (
											<div key={index} className="flex gap-2 mt-1">
												<span
													className={`codicon ${CLAIM_ICONS.supported.icon} shrink-0`}
													style={{ color: CLAIM_ICONS.supported.color }}
												/>
												<span className="min-w-0">
													{claim.claim}
													{claim.evidence && (
														<span className="opacity-70"> {claim.evidence}</span>
													)}
												</span>
											</div>
										))}
									</details>
								)}
								{points.map(renderPoint)}
							</>
						)}
						{reviewing && live(record.progress ?? t("chat:taskReview.running"))}
						{(failed || (record.status === "running" && !pending)) && (
							<div className={record.status === "failed" ? "text-vscode-errorForeground" : "opacity-80"}>
								{resultText(record, pending)}
							</div>
						)}
					</Turn>

					{(answerLog.length > 0 || hasAnswers) && (
						<Turn speaker="author" name={authorName}>
							<LogGroups groups={answerLog} />
							{deliberation?.responses.map((response) => (
								<div key={response.id}>
									{reference(response.id)}: {t(`chat:taskReview.window.${response.position}`)}{" "}
									{response.argument}
								</div>
							))}
						</Turn>
					)}

					{(rulingLog.length > 0 || !!deliberation?.rulings.length) && (
						<Turn speaker="reviewer" name={reviewerName}>
							<LogGroups groups={rulingLog} />
							{deliberation?.rulings.map((ruling) => (
								<div key={ruling.id}>
									{reference(ruling.id)}: {t(`chat:taskReview.window.${ruling.ruling}`)}{" "}
									{ruling.reason}
								</div>
							))}
						</Turn>
					)}

					{discussing && (
						<div className="pb-2">
							{live(deliberation?.progress ?? t("chat:taskReview.discussion.running"))}
						</div>
					)}
					{deliberation?.status === "failed" && (
						<div className="pb-2 text-vscode-errorForeground">
							{deliberation.error ?? t("chat:taskReview.discussion.failed")}
						</div>
					)}
					{(deliberation?.status === "cancelled" || (deliberation?.status === "running" && !pending)) && (
						<div className="pb-2 opacity-80">{t("chat:taskReview.discussion.cancelled")}</div>
					)}
				</div>
			)}

			{!minimized && isActive && (
				<footer className="flex flex-wrap items-center gap-1.5 px-3 py-2 shrink-0 border-t border-vscode-panel-border">
					{(reviewing || discussing) && (
						<Button variant="outline" size="sm" onClick={() => sendReviewAction("stop", ts)}>
							{t("chat:taskReview.discussion.stop")}
						</Button>
					)}
					{failed && (
						<Button variant="secondary" size="sm" onClick={() => sendReviewAction("retry", ts)}>
							{t("chat:taskReview.retry")}
						</Button>
					)}
					{canAct && points.length > 0 && (
						<div className="basis-full flex flex-wrap items-center gap-x-3.5 gap-y-1 max-h-20 overflow-y-auto">
							<span className="opacity-70">{t("chat:taskReview.window.fix")}</span>
							{points.map((point) => (
								<StandardTooltip
									key={point.id}
									delay={200}
									content={<PointDefinition point={point} claimStatus={claimStatusOf(point)} />}>
									<label
										className="inline-flex items-center gap-1 cursor-pointer"
										data-testid={`review-choice-${point.id}`}>
										{pointCheckbox(point)}
										{point.id}
									</label>
								</StandardTooltip>
							))}
						</div>
					)}
					{canAct && (
						<>
							{canDiscuss &&
								(deliberation?.status === "failed" ? (
									<Button variant="secondary" size="sm" onClick={() => sendReviewAction("retry", ts)}>
										{t("chat:taskReview.retry")}
									</Button>
								) : (
									<StandardTooltip
										content={
											reviewer?.sameAsWorking
												? t("chat:taskReview.discussion.sameModel")
												: t("chat:taskReview.discussion.tooltip")
										}>
										<Button
											variant="secondary"
											size="sm"
											onClick={() => sendReviewAction("discuss", ts)}>
											{t("chat:taskReview.discuss")}
										</Button>
									</StandardTooltip>
								))}
							{points.length > 0 && (
								<StandardTooltip content={t("chat:taskReview.fixSelectedTooltip")}>
									<Button
										variant="primary"
										size="sm"
										disabled={selection.length === 0}
										onClick={() => sendReviewAction("requestChanges", ts)}>
										{t("chat:taskReview.fixSelected", { count: selection.length })}
									</Button>
								</StandardTooltip>
							)}
							<StandardTooltip content={t("chat:taskReview.acceptTooltip")}>
								<Button variant="secondary" size="sm" onClick={() => sendReviewAction("approve", ts)}>
									{t("chat:taskReview.accept")}
								</Button>
							</StandardTooltip>
							<StandardTooltip content={t("chat:taskReview.rejectTooltip")}>
								<Button variant="destructive" size="sm" onClick={() => sendReviewAction("reject", ts)}>
									{t("chat:taskReview.reject")}
								</Button>
							</StandardTooltip>
						</>
					)}
				</footer>
			)}
		</section>
	)
})
