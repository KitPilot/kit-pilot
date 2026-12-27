import { useTranslation } from "react-i18next"

import { type ClineMessage, type TaskReviewSpeaker, getReviewPoints } from "@kit-pilot/types"

import { cn } from "@src/lib/utils"

import { useShownReview } from "./ReviewWindow"
import { setReviewChat, useReviewChatState } from "./reviewWindowStore"

/** What the chat box does while the review window is open: ask about the review, or continue the task. */
export function useReviewChat(messages: ClineMessage[]) {
	const { shown, canChat, canAct } = useShownReview(messages)
	const state = useReviewChatState()
	if (!shown?.record.review || !canChat) return undefined

	const { ts } = shown.message
	const { record } = shown
	const points = getReviewPoints(shown.record.review)
	const own = state.reviewTs === ts ? state : {}
	return {
		reviewTs: ts,
		points,
		reviewerName: record.reviewer?.name,
		// Without points there is nothing to ask first, so the message continues the task.
		target: own.target ?? (points.length > 0 ? "ask" : "task"),
		to: own.to ?? ("reviewer" as TaskReviewSpeaker),
		// The first point is the default. An empty string means the full review.
		pointId: own.pointId ?? points[0]?.id ?? "",
		/** False while a model answers. */
		ready: canAct,
	} as const
}

export type ReviewChat = NonNullable<ReturnType<typeof useReviewChat>>

/** The row above the text of the chat box. */
export function ReviewChatTarget({ chat, authorName }: { chat: ReviewChat; authorName?: string }) {
	const { t } = useTranslation()
	const { reviewTs, target, to, pointId, points } = chat
	const update = (change: Partial<Pick<ReviewChat, "target" | "to" | "pointId">>) =>
		setReviewChat({ reviewTs, target, to, pointId, ...change })
	const selectClass =
		"min-w-0 max-w-full truncate rounded border border-vscode-dropdown-border bg-vscode-dropdown-background text-vscode-dropdown-foreground px-1 py-0.5"

	return (
		<div className="flex flex-col gap-1.5 px-1 pt-1 text-sm">
			<div className="flex rounded-md border border-vscode-panel-border overflow-hidden" role="group">
				{(["ask", "task"] as const).map((value) => (
					<button
						key={value}
						type="button"
						aria-pressed={target === value}
						className={cn(
							"flex-1 min-w-0 border-none px-1.5 py-1 cursor-pointer text-inherit",
							target === value
								? "font-bold bg-vscode-toolbar-hoverBackground"
								: "bg-transparent opacity-70 hover:opacity-100",
						)}
						onClick={() => update({ target: value })}>
						{t(`chat:taskReview.chat.${value}`)}
					</button>
				))}
			</div>
			{target === "ask" && (
				<div className="flex items-center gap-1.5">
					<select
						className={cn(selectClass, "flex-1 basis-0")}
						aria-label={t("chat:taskReview.chat.who")}
						value={to}
						onChange={(event) => update({ to: event.target.value as TaskReviewSpeaker })}>
						<option value="reviewer">
							{chat.reviewerName ?? t("chat:taskReview.discussion.reviewer")}
						</option>
						<option value="author">
							{authorName
								? t("chat:taskReview.chat.author", { name: authorName })
								: t("chat:taskReview.discussion.taskModel")}
						</option>
					</select>
					<select
						className={cn(selectClass, "flex-[2] basis-0")}
						aria-label={t("chat:taskReview.chat.about")}
						value={pointId}
						onChange={(event) => update({ pointId: event.target.value })}>
						{points.map((point, index) => (
							<option key={point.id} value={point.id}>
								{index + 1}. {point.title}
							</option>
						))}
						<option value="">{t("chat:taskReview.chat.fullReview")}</option>
					</select>
				</div>
			)}
		</div>
	)
}
