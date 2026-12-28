import { type ReactNode, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import {
	type ClineMessage,
	type TaskReviewLogEntry,
	type TaskReviewPhase,
	type TaskReviewPoint,
	type TaskReviewQuestion,
	type TaskReviewRecord,
	type TaskReviewSpeaker,
	findWaitingPrompt,
	getReviewPoints,
	getSelection,
	hasTaskContinued,
	isReviewStepLive,
	namePoints,
} from "@kit-pilot/types"

import { cn } from "@src/lib/utils"
import { vscode } from "@src/utils/vscode"
import { Button, StandardTooltip } from "@src/components/ui"

import {
	CLAIM_ICONS,
	VERDICT_COLORS,
	findActiveReview,
	isCompletionPending,
	parseReviewRecord,
	sendReviewAction,
	useReviewResult,
} from "./TaskReview"
import { setReviewChat, setReviewWindow, useReviewChatState, useReviewWindowState } from "./reviewWindowStore"

/**
 * The review window, above the chat box. Each point is a thread: what the
 * reviewer says, what the task model answers, and the questions of the user.
 * See docs/design/2026-12-27-review-questions.md.
 */

/** The review in the window, and if the window is minimized. */
export function useShownReview(messages: ClineMessage[]) {
	const { openedTs, minimizedTs } = useReviewWindowState()
	return useMemo(() => {
		const active = findActiveReview(messages)
		const openedMessage = openedTs === undefined ? undefined : messages.find(({ ts }) => ts === openedTs)
		const openedRecord = openedMessage && parseReviewRecord(openedMessage)
		const shown = openedMessage && openedRecord ? { message: openedMessage, record: openedRecord } : active
		const waitingTs = findWaitingPrompt(messages)
		const isActive = !!active && shown?.message.ts === active.message.ts
		// After the user continues the task, the review is one line until the user opens it.
		const continued = !!shown && hasTaskContinued(messages, shown.record.askTs)
		const minimized =
			!!shown && (shown.message.ts === minimizedTs || (isActive && continued && openedTs !== shown.message.ts))
		const record = shown?.record
		const discussing = isReviewStepLive(record?.deliberation, waitingTs)
		const answering = !!record?.questions?.some((question) => isReviewStepLive(question, waitingTs))
		const reviewed = isActive && record?.status === "done" && !!record.review
		return {
			active,
			shown,
			isActive,
			minimized,
			continued,
			waitingTs,
			discussing,
			answering,
			/** The user can decide, or ask a question. */
			canAct: reviewed && waitingTs !== undefined && !discussing && !answering,
			/** The chat box can send a question, now or after the current step. */
			canChat: reviewed && waitingTs !== undefined && !minimized,
			// The decision buttons of the window replace Start New Task while the review runs or waits.
			hidesTaskButtons:
				isActive &&
				!minimized &&
				waitingTs !== undefined &&
				(record?.status === "running" || record?.status === "done"),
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

type Speaker = TaskReviewSpeaker | "user"

const SPEAKER_COLORS: Record<Speaker, string> = {
	reviewer: "var(--vscode-charts-yellow)",
	author: "var(--vscode-charts-green)",
	user: "var(--vscode-charts-blue)",
}

/** What one speaker says about a point. */
function Line({ speaker, name, children }: { speaker: Speaker; name: string; children: ReactNode }) {
	return (
		<div className="min-w-0 break-words whitespace-pre-wrap">
			<span className="font-bold" style={{ color: SPEAKER_COLORS[speaker] }}>
				{name}:
			</span>{" "}
			{children}
		</div>
	)
}

function Live({ children }: { children: ReactNode }) {
	return (
		<div className="flex items-center gap-2 opacity-80" role="status">
			<span className="codicon codicon-loading codicon-modifier-spin" />
			<span className="min-w-0 break-words">{children}</span>
		</div>
	)
}

/** The state of a point after the discussion. */
function getOutcome(record: TaskReviewRecord, id: string) {
	const response = record.deliberation?.responses.find((item) => item.id === id)
	if (!response) return undefined
	if (response.position === "agree") return { key: "agreed", color: "var(--vscode-charts-green)" }
	const ruling = record.deliberation?.rulings.find((item) => item.id === id)
	if (ruling?.ruling === "withdrawn") return { key: "withdrawn", color: "var(--vscode-descriptionForeground)" }
	return { key: "disputed", color: "var(--vscode-charts-yellow)" }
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

const DEFAULT_HEIGHT = 360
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
	/** Sends the text of a question to the task instead. */
	onSendToTask?: (text: string) => void
	/** Called when the user selects a point to ask about, so the chat box gets the focus. */
	onAsk?: () => void
}

export const ReviewWindow = memo(({ messages, onHeightChange, onSendToTask, onAsk }: ReviewWindowProps) => {
	const { t } = useTranslation()
	const { active, shown, isActive, minimized, continued, waitingTs, discussing, answering, canAct } =
		useShownReview(messages)
	const { resultText } = useReviewResult()
	const chat = useReviewChatState()
	const [height, setHeight] = useState(readHeight)
	const [large, setLarge] = useState(false)
	/** The points that the user opened or closed. The other points use the default. */
	const [folds, setFolds] = useState<Record<string, boolean>>({})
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
	const reviewStatus = shown?.record.status
	useEffect(() => setFolds({}), [shownTs])
	useLayoutEffect(() => {
		atEnd.current = true
		// The points start at the top.
		if (reviewStatus !== "running" && logRef.current) logRef.current.scrollTop = 0
	}, [shownTs, minimized, reviewStatus])
	// Follow the steps of the reviewer while it works.
	useLayoutEffect(() => {
		if (reviewStatus === "running" && atEnd.current && logRef.current) {
			logRef.current.scrollTop = logRef.current.scrollHeight
		}
	}, [text, reviewStatus, minimized, height, large])

	// Show a new question and its answer.
	const questions = shown?.record.questions ?? []
	const lastQuestion = questions.at(-1)
	const questionState = lastQuestion && `${shownTs}/${questions.length}/${lastQuestion.text}/${lastQuestion.status}`
	const previousQuestion = useRef({ shownTs, questionState })
	useEffect(() => {
		const previous = previousQuestion.current
		previousQuestion.current = { shownTs, questionState }
		if (previous.shownTs !== shownTs || previous.questionState === questionState || !lastQuestion) return
		const { pointId } = lastQuestion
		if (pointId && lastQuestion.status === "running") setFolds((current) => ({ ...current, [pointId]: true }))
		requestAnimationFrame(() =>
			logRef.current
				?.querySelector(`[data-question="${questions.length - 1}"]`)
				?.scrollIntoView?.({ block: "nearest" }),
		)
	}, [shownTs, questionState, lastQuestion, questions.length])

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
	const failed = record.status === "failed" || record.status === "cancelled"
	const points = review ? getReviewPoints(review) : []
	const supported = review ? review.claims.filter((claim) => claim.status === "supported") : []
	const selection = getSelection(record)
	const canDiscuss = points.length > 0 && deliberation?.status !== "done"
	const reviewerName = reviewer?.name ?? t("chat:taskReview.discussion.reviewer")
	const authorName = deliberation?.author ?? t("chat:taskReview.discussion.taskModel")
	const named = (value: string) => namePoints(value, points)

	const toggle = (id: string) => {
		const ids = selection.includes(id) ? selection.filter((item) => item !== id) : [...selection, id]
		vscode.postMessage({ type: "taskReview", reviewAction: "select", messageTs: ts, values: { ids } })
	}

	const ask = (question: TaskReviewQuestion) =>
		vscode.postMessage({
			type: "taskReview",
			reviewAction: "ask",
			messageTs: ts,
			text: question.text,
			values: { pointId: question.pointId, to: question.to },
		})

	const linkButton = (label: string, onClick: () => void) => (
		<button
			type="button"
			className="bg-transparent border-none p-0 cursor-pointer text-vscode-textLink-foreground hover:underline"
			onClick={onClick}>
			{label}
		</button>
	)

	const renderQuestions = (pointId: string | undefined) =>
		questions.map((question, index) => {
			if (question.pointId !== pointId) return null
			const live = isReviewStepLive(question, waitingTs)
			const name = question.name ?? (question.to === "author" ? authorName : reviewerName)
			return (
				<div key={index} data-question={index} className="flex flex-col gap-1">
					<Line speaker="user" name={t("chat:taskReview.window.you")}>
						{question.text}
					</Line>
					{live && <Live>{question.progress ?? t("chat:taskReview.window.answering")}</Live>}
					{question.answer && (
						<Line speaker={question.to} name={name}>
							{named(question.answer)}
						</Line>
					)}
					{question.status === "failed" && (
						<div className="text-vscode-errorForeground">
							{question.error ?? t("chat:taskReview.window.noAnswer")}
						</div>
					)}
					{(question.status === "cancelled" || (question.status === "running" && !live)) && (
						<div className="opacity-80">{t("chat:taskReview.window.noAnswer")}</div>
					)}
					{isActive && waitingTs !== undefined && (
						<div className="flex flex-wrap gap-x-3 text-xs">
							{canAct &&
								question.status !== "done" &&
								linkButton(t("chat:taskReview.window.askAgain"), () => ask(question))}
							{index === questions.length - 1 &&
								onSendToTask &&
								linkButton(t("chat:taskReview.window.sendToTaskInstead"), () =>
									onSendToTask(question.text),
								)}
						</div>
					)}
				</div>
			)
		})

	// The first point that is not withdrawn shows its text.
	const firstOpen = points.findIndex((point) => getOutcome(record, point.id)?.key !== "withdrawn")

	const renderPoint = (point: TaskReviewPoint, index: number) => {
		const finding = point.kind === "finding" ? review?.findings[Number(point.id.slice(1)) - 1] : undefined
		const response = deliberation?.responses.find((item) => item.id === point.id)
		const ruling = deliberation?.rulings.find((item) => item.id === point.id)
		const outcome = getOutcome(record, point.id)
		const withdrawn = outcome?.key === "withdrawn"
		const open = folds[point.id] ?? (index === firstOpen || points.length <= 2 || outcome?.key === "disputed")
		const count = questions.filter((question) => question.pointId === point.id).length
		const kind = point.kind === "claim" ? "claim" : point.severity
		return (
			<div
				key={point.id}
				className="py-2 border-t border-vscode-panel-border"
				data-testid={`review-point-${index + 1}`}>
				<div className="flex gap-2 items-start">
					<input
						type="checkbox"
						className="shrink-0 m-0 mt-1"
						checked={selection.includes(point.id)}
						disabled={!canAct}
						onChange={() => toggle(point.id)}
						aria-label={t("chat:taskReview.selectPoint", { number: index + 1 })}
					/>
					<button
						type="button"
						aria-expanded={open}
						className={cn(
							"flex-1 min-w-0 bg-transparent border-none p-0 text-left text-inherit cursor-pointer font-bold break-words hover:underline",
							withdrawn && "line-through opacity-60",
						)}
						onClick={() => setFolds({ ...folds, [point.id]: !open })}>
						{index + 1}. {named(point.title)}
					</button>
					{outcome && (
						<span
							className="shrink-0 rounded-full px-2 text-xs leading-5"
							style={{
								color: outcome.color,
								background: `color-mix(in srgb, ${outcome.color} 14%, transparent)`,
							}}>
							{t(`chat:taskReview.window.outcome.${outcome.key}`)}
						</span>
					)}
				</div>
				<div className="ml-5.5 mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
					<span className="opacity-70">
						{t(`chat:taskReview.window.kind.${kind}`)}
						{count > 0 && !open && ` · ${t("chat:taskReview.window.questions", { count })}`}
					</span>
					{isActive && waitingTs !== undefined && (
						<Button
							variant="outline"
							size="sm"
							className="h-6 px-2"
							onClick={() => {
								setReviewChat({ ...chat, reviewTs: ts, target: "ask", pointId: point.id })
								onAsk?.()
							}}>
							{t("chat:taskReview.window.askAbout")}
						</Button>
					)}
				</div>
				{open && (
					<div className="ml-5.5 mt-1.5 flex flex-col gap-1.5">
						<Line speaker="reviewer" name={reviewerName}>
							{named(point.detail)}
							{finding && (
								<>
									{" "}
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
											{finding.line ? `${finding.file}:${finding.line}` : finding.file}
										</a>
									)}
								</>
							)}
							{point.suggestion && (
								<div className="opacity-80">
									{t("chat:taskReview.suggestion")} {named(point.suggestion)}
								</div>
							)}
						</Line>
						{response && (
							<Line speaker="author" name={authorName}>
								{t(`chat:taskReview.window.${response.position}`)} {named(response.argument)}
							</Line>
						)}
						{ruling && (
							<Line speaker="reviewer" name={reviewerName}>
								{t(`chat:taskReview.window.${ruling.ruling}`)} {named(ruling.reason)}
							</Line>
						)}
						{renderQuestions(point.id)}
					</div>
				)}
			</div>
		)
	}

	const reviewLog = groupLog(record.log, "review")
	// After the review, the points come first. The steps are at the end.
	const doneLog = [...(review ? reviewLog : []), ...groupLog(record.log, "answer"), ...groupLog(record.log, "ruling")]
	const hasGeneralQuestions = questions.some((question) => question.pointId === undefined)

	const status = reviewing
		? t("chat:taskReview.window.status.reviewing")
		: discussing || answering
			? t("chat:taskReview.window.status.answering")
			: isActive && record.status === "done"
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
			className="kitpilot-review-window mx-3 mb-3 flex flex-col overflow-hidden rounded-xl bg-vscode-editor-background text-sm"
			// In a low panel, the window becomes smaller, so the chat box stays visible.
			style={
				minimized
					? { flexShrink: 0 }
					: { height: large ? "65vh" : height, maxHeight: "70vh", minHeight: MIN_HEIGHT, flexShrink: 1 }
			}>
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
				<span className="font-bold truncate">
					{reviewer
						? t("chat:taskReview.window.by", { name: reviewerName })
						: t("chat:taskReview.window.title")}
				</span>
				{/* The Fix button shows the same number, and a narrow panel has no space for both. */}
				<span className="ml-auto shrink-0 opacity-70">{canAct && !minimized ? "" : status}</span>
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
							() => setReviewWindow(minimized ? { openedTs: ts } : { minimizedTs: ts }),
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
					<div className="flex flex-col gap-1.5 py-2 break-words">
						{isActive && continued && record.status === "done" && (
							<div className="kitpilot-review-window__note rounded-md px-2.5 py-1.5">
								{t("chat:taskReview.window.continued")}
							</div>
						)}
						{reviewer?.sameAsWorking && <div className="opacity-80">{t("chat:taskReview.sameModel")}</div>}
						{!review && <LogGroups groups={reviewLog} />}
						{review && (
							<>
								<div>
									<span className="font-bold" style={{ color: VERDICT_COLORS[review.verdict] }}>
										{t(`chat:taskReview.verdict.${review.verdict}`)}:
									</span>{" "}
									{named(review.summary)}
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
							</>
						)}
						{discussing && <Live>{deliberation?.progress ?? t("chat:taskReview.discussion.running")}</Live>}
						{deliberation?.status === "failed" && (
							<div className="text-vscode-errorForeground">
								{deliberation.error ?? t("chat:taskReview.discussion.failed")}
							</div>
						)}
						{(deliberation?.status === "cancelled" ||
							(deliberation?.status === "running" && !discussing)) && (
							<div className="opacity-80">{t("chat:taskReview.discussion.cancelled")}</div>
						)}
						{reviewing && <Live>{record.progress ?? t("chat:taskReview.running")}</Live>}
						{(failed || (record.status === "running" && !pending)) && (
							<div className={record.status === "failed" ? "text-vscode-errorForeground" : "opacity-80"}>
								{resultText(record, pending)}
							</div>
						)}
					</div>
					{points.map(renderPoint)}
					{hasGeneralQuestions && (
						<div className="py-2 border-t border-vscode-panel-border flex flex-col gap-1.5">
							<span className="font-bold">{t("chat:taskReview.window.generalQuestions")}</span>
							{renderQuestions(undefined)}
						</div>
					)}
					{doneLog.length > 0 && (
						<details className="py-2 border-t border-vscode-panel-border">
							<summary className="cursor-pointer opacity-70">
								{t("chat:taskReview.window.discussionLog")}
							</summary>
							<div className="flex flex-col gap-1.5 mt-1.5">
								<LogGroups groups={doneLog} />
							</div>
						</details>
					)}
				</div>
			)}

			{!minimized && isActive && (
				<footer className="flex flex-wrap items-center gap-1.5 px-3 py-2 shrink-0 border-t border-vscode-panel-border">
					{(reviewing || discussing || answering) && (
						<Button variant="outline" size="sm" onClick={() => sendReviewAction("stop", ts)}>
							{t("chat:taskReview.discussion.stop")}
						</Button>
					)}
					{failed && (
						<Button variant="secondary" size="sm" onClick={() => sendReviewAction("retry", ts)}>
							{t("chat:taskReview.retry")}
						</Button>
					)}
					{record.status === "done" && waitingTs === undefined && (
						<span className="opacity-80">{t("chat:taskReview.window.taskRuns")}</span>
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
							{/* A restore also removes the work after the review, so Reject is not available then. */}
							{!continued && (
								<StandardTooltip content={t("chat:taskReview.rejectTooltip")}>
									<Button
										variant="destructive"
										size="sm"
										onClick={() => sendReviewAction("reject", ts)}>
										{t("chat:taskReview.reject")}
									</Button>
								</StandardTooltip>
							)}
						</>
					)}
				</footer>
			)}
		</section>
	)
})
