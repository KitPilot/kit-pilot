import * as fs from "fs/promises"
import * as path from "path"
import * as vscode from "vscode"

import {
	type ClineMessage,
	type ProviderSettings,
	type TaskReviewDeliberation,
	type TaskReviewPhase,
	type TaskReviewQuestion,
	MAX_REVIEW_LOG_ENTRIES,
	MAX_REVIEW_LOG_TEXT,
	MAX_REVIEW_QUESTION_TEXT,
	findWaitingPrompt,
	getApiProtocol,
	getModelId,
	getReviewPoints,
	getSelection,
	hasTaskContinued,
	isRetiredProvider,
} from "@kit-pilot/types"

import type { ApiHandler } from "../../api"
import { calculateApiCostAnthropic, calculateApiCostOpenAI } from "../../shared/cost"
import { getApiMetrics } from "../../shared/getApiMetrics"
import type { Task } from "../task/Task"

import {
	type DiffChange,
	type HistoryMessage,
	formatActions,
	formatDiff,
	getActions,
	getCompletionClaims,
	getTaskRequest,
} from "./inputs"
import {
	AUTHOR_SYSTEM_PROMPT,
	AUTHOR_TOOLS,
	READ_TOOLS,
	RULING_SYSTEM_PROMPT,
	RULING_TOOLS,
	buildAuthorMessage,
	buildFixRequest,
	buildQuestionMessage,
	buildQuestionSystemPrompt,
	buildRulingMessage,
	formatReviewState,
	parseSubmitResponse,
	parseSubmitRulings,
} from "./deliberation"
import { buildReviewerMessage, formatReviewText } from "./prompt"
import { checkFindings, isInside, resolveInWorkspace } from "./reviewerTools"
import { clearReviewComments, findingUri, getReviewComments } from "./reviewComments"
import {
	runAgent,
	runReviewer,
	type RequestUsage,
	type ReviewerHandler,
	type ReviewerWorkspace,
	type RunAgentOptions,
	type RunAgentResult,
} from "./runReviewer"
import { type CandidateModel, selectReviewer } from "./selectReviewer"
import { getTaskReviewMode, getTaskReviewModelSetting } from "./settings"
import { MAX_COMPLETED_REVIEWS, type TaskReviewFinding, type TaskReviewRecord, type TaskReviewVerdict } from "./types"

/** The parts of the provider that the review service uses. */
export interface TaskReviewHost {
	getBudgetWindowTreeCost(task: Task): Promise<number | undefined>
	getState(): Promise<{ allowedMaxCost?: number | null }>
	log(message: string): void
}

/** The text of a cancelled review. The webview shows it on the card. */
const CANCELLED = "cancelled"
const COST_LIMIT = "cost"
const MAX_LIST_FILES = 300
/** The most requests for one question. */
const MAX_QUESTION_REQUESTS = 8
/** The scheme of the read-only diff documents. It is `DIFF_VIEW_URI_SCHEME` in `DiffViewProvider`. */
const DIFF_VIEW_URI_SCHEME = "cline-diff"

/*
 * The modules below load the editor integrations. They load only when a review
 * runs, so the provider does not load them at start.
 */
async function getCheckpointService(task: Task) {
	const checkpoints = await import("../checkpoints")
	return checkpoints.getCheckpointService(task)
}

export function parseReviewRecord(message: ClineMessage): TaskReviewRecord | undefined {
	if (message.type !== "say" || message.say !== "task_review" || !message.text) return undefined
	try {
		return JSON.parse(message.text) as TaskReviewRecord
	} catch {
		return undefined
	}
}

function reviewMessages(task: Task): Array<{ message: ClineMessage; record: TaskReviewRecord }> {
	const result: Array<{ message: ClineMessage; record: TaskReviewRecord }> = []
	for (const message of task.clineMessages) {
		const record = parseReviewRecord(message)
		if (record) result.push({ message, record })
	}
	return result
}

/** Adds one entry to the log of the review. The log has a limit, because KitPilot saves it with the task. */
function addToLog(record: TaskReviewRecord, phase: TaskReviewPhase, kind: "step" | "text", text: string): void {
	const log = (record.log ??= [])
	if (log.length >= MAX_REVIEW_LOG_ENTRIES) return
	log.push({
		phase,
		kind,
		text: text.length > MAX_REVIEW_LOG_TEXT ? `${text.slice(0, MAX_REVIEW_LOG_TEXT)}…` : text,
	})
}

/** The prompt of a completed task that waits for the user now. Undefined while the task runs. */
function getWaitingPrompt(task: Task): number | undefined {
	const ts = findWaitingPrompt(task.clineMessages)
	return ts !== undefined && task.isAskPending(ts) ? ts : undefined
}

/** The number of reviews of a task that completed. Failed and cancelled reviews do not count. */
export function countCompletedReviews(messages: ClineMessage[]): number {
	return messages.filter((message) => parseReviewRecord(message)?.status === "done").length
}

/**
 * The start of the diff for a new review: the start hash of the most recent
 * review that the user answered with Request changes. Undefined means the root
 * commit (the start of the task). `missing` is true when that review has no
 * start hash, so no correct diff is available.
 */
export function getDiffStart(records: TaskReviewRecord[]): { from?: string; missing: boolean } {
	for (let i = records.length - 1; i >= 0; i--) {
		if (records[i].decision === "changes_requested") {
			return records[i].startHash ? { from: records[i].startHash, missing: false } : { missing: true }
		}
	}
	return { missing: false }
}

async function fileExists(absolute: string): Promise<boolean> {
	try {
		await fs.access(absolute)
		return true
	} catch {
		return false
	}
}

/**
 * Runs the review of a completed task by a second model, and does what the
 * user selects on the review card. See docs/design/2026-12-08-task-review.md.
 */
export class TaskReviewService implements vscode.Disposable {
	get comments() {
		return getReviewComments()
	}

	/** Removes the comment threads of a different task. */
	clearComments(keepTaskId?: string): void {
		clearReviewComments(keepTaskId)
	}

	/** The running reviews, by task ID. */
	private readonly running = new Map<string, { cancelled: boolean }>()

	constructor(private readonly host: TaskReviewHost) {}

	/** True if the user can start a review of this completion now. */
	canStart(task: Task, askTs: number): boolean {
		if (getTaskReviewMode() === "off" || task.parentTaskId) return false
		if (this.running.has(task.taskId) || !task.isAskPending(askTs)) return false
		if (countCompletedReviews(task.clineMessages) >= MAX_COMPLETED_REVIEWS) return false
		const existing = reviewMessages(task).find(({ record }) => record.askTs === askTs)
		return !existing || existing.record.status === "failed" || existing.record.status === "cancelled"
	}

	/** Starts the review in `auto` mode, after the completion prompt shows. */
	maybeStartAuto(task: Task, askTs: number): void {
		if (getTaskReviewMode() !== "auto") return
		// Wait a moment: a queued user message answers the prompt at once.
		setTimeout(() => {
			if (this.canStart(task, askTs)) void this.start(task, askTs)
		}, 1_000)
	}

	/**
	 * @param reviewerFamily A model family for this review. Without it, the
	 * `kit-pilot.taskReview.model` setting applies.
	 */
	async start(task: Task, askTs: number, reviewerFamily?: string): Promise<void> {
		if (!this.canStart(task, askTs)) return

		const existing = reviewMessages(task).find(({ record }) => record.askTs === askTs)
		const previous = existing?.record
		const record: TaskReviewRecord = {
			askTs,
			status: "running",
			progress: "Preparing the review",
			cost: previous?.cost ?? 0,
			tokensIn: previous?.tokensIn ?? 0,
			tokensOut: previous?.tokensOut ?? 0,
			requests: previous?.requests ?? 0,
		}

		const state = { cancelled: false }
		this.running.set(task.taskId, state)
		try {
			let message: ClineMessage
			if (existing) {
				message = existing.message
				message.text = JSON.stringify(record)
				await task.updateReviewMessage(message)
			} else {
				message = await task.addReviewMessage(JSON.stringify(record))
			}
			await this.run(task, message, record, state, reviewerFamily)
		} catch (error) {
			this.host.log(
				`[TaskReviewService] review failed: ${error instanceof Error ? error.message : String(error)}`,
			)
		} finally {
			this.running.delete(task.taskId)
		}
	}

	private async run(
		task: Task,
		message: ClineMessage,
		record: TaskReviewRecord,
		state: { cancelled: boolean },
		reviewerFamily?: string,
	): Promise<void> {
		const save = async () => {
			message.text = JSON.stringify(record)
			try {
				await task.updateReviewMessage(message)
			} catch (error) {
				this.host.log(`[TaskReviewService] could not save the review: ${String(error)}`)
			}
		}

		// Stop the review when the completion prompt gets an answer.
		const isCancelled = () => {
			if (!task.isAskPending(record.askTs)) state.cancelled = true
			return state.cancelled
		}

		try {
			const reviewer = await this.createReviewer(task, reviewerFamily)
			record.reviewer = reviewer.info

			const priorRecords = reviewMessages(task)
				.map(({ record: prior }) => prior)
				.filter((prior) => prior.askTs !== record.askTs)
			const inputs = await this.collectInputs(task, record, priorRecords)
			await save()

			if (isCancelled()) {
				record.status = "cancelled"
				record.progress = undefined
				return
			}

			const result = await runReviewer({
				handler: reviewer.handler,
				workspace: this.createWorkspace(task),
				taskId: task.taskId,
				firstMessage: inputs,
				shouldStop: async () => {
					if (isCancelled()) return CANCELLED
					if (await this.isCostLimitReached(task)) return COST_LIMIT
					return undefined
				},
				isCancelled,
				onUsage: (usage) => {
					record.requests += 1
					record.tokensIn += usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
					record.tokensOut += usage.outputTokens
					record.cost += this.calculateCost(reviewer.handler, reviewer.settings, usage)
					void save()
				},
				onProgress: (progress) => {
					record.progress = progress
					addToLog(record, "review", "step", progress)
					void save()
				},
				onText: (text) => {
					addToLog(record, "review", "text", text)
					void save()
				},
			})

			record.progress = undefined
			if (isCancelled() || (result.outcome === "stopped" && result.reason === CANCELLED)) {
				record.status = "cancelled"
			} else if (result.outcome === "done") {
				const findings = await this.checkFindings(task.cwd, result.review.findings)
				record.review = { ...result.review, findings }
				record.status = "done"
				this.comments.show(task.taskId, task.cwd, findings)
			} else if (result.outcome === "stopped") {
				record.status = "failed"
				record.error =
					"The review stopped because the spending limit is reached. Increase the limit, then select Retry."
			} else {
				record.status = "failed"
				record.error = result.error
			}
		} catch (error) {
			record.status = "failed"
			record.progress = undefined
			record.error = error instanceof Error ? error.message : String(error)
		} finally {
			await save()
		}
	}

	private async createReviewer(
		task: Task,
		reviewerFamily?: string,
	): Promise<{
		handler: ApiHandler
		settings: ProviderSettings
		info: NonNullable<TaskReviewRecord["reviewer"]>
	}> {
		const { buildApiHandler } = await import("../../api")
		const working = task.apiConfiguration
		if (working.apiProvider !== "vscode-lm") {
			const handler = buildApiHandler(working)
			const name = handler.getModel().id
			return { handler, settings: working, info: { family: name, name, sameAsWorking: true } }
		}

		const { getVsCodeLmModels } = await import("../../api/providers/vscode-lm")
		const models = await getVsCodeLmModels()
		const selector = working.vsCodeLmModelSelector ?? {}
		const current =
			models.find((model) => (selector.id ? model.id === selector.id : model.family === selector.family)) ??
			undefined
		const workingModel: CandidateModel = {
			vendor: current?.vendor ?? selector.vendor ?? "copilot",
			family: current?.family ?? selector.family ?? "",
			name: current?.name,
		}
		const candidates: CandidateModel[] = models.map((model) => ({
			vendor: model.vendor,
			family: model.family,
			name: model.name,
			maxInputTokens: model.maxInputTokens,
		}))
		const selected = selectReviewer(workingModel, candidates, reviewerFamily || getTaskReviewModelSetting())
		const chosen =
			models.find(
				(model) => model.vendor === selected.vendor && model.family === selected.family && model.id !== "auto",
			) ?? models.find((model) => model.vendor === selected.vendor && model.family === selected.family)

		const settings: ProviderSettings = {
			...working,
			vsCodeLmModelSelector: chosen
				? { vendor: chosen.vendor, family: chosen.family, id: chosen.id }
				: { vendor: selected.vendor, family: selected.family },
		}
		return {
			handler: buildApiHandler(settings),
			settings,
			info: {
				family: selected.family,
				name: selected.name,
				sameAsWorking: selected.sameAsWorking,
				vendor: chosen?.vendor ?? selected.vendor,
				id: chosen?.id,
			},
		}
	}

	/**
	 * Saves the review-start checkpoint and sets the diff range on the record,
	 * then builds the inputs.
	 */
	/**
	 * The handler of the model that did the review. The discussion uses the
	 * same model, also if the user selected a different default reviewer later.
	 */
	private async createSameReviewer(
		task: Task,
		reviewer: NonNullable<TaskReviewRecord["reviewer"]>,
	): Promise<{ handler: ApiHandler; settings: ProviderSettings }> {
		const { buildApiHandler } = await import("../../api")
		const working = task.apiConfiguration
		if (working.apiProvider !== "vscode-lm") return { handler: buildApiHandler(working), settings: working }

		const { getVsCodeLmModels } = await import("../../api/providers/vscode-lm")
		const models = await getVsCodeLmModels()
		// A review from 0.2.17 or 0.2.18 has no model ID. Only then a match by family is permitted.
		const sameVendor = (item: { vendor: string }) => !reviewer.vendor || item.vendor === reviewer.vendor
		const model = reviewer.id
			? models.find((item) => item.id === reviewer.id && sameVendor(item))
			: models.find((item) => item.family === reviewer.family && sameVendor(item))
		if (!model) {
			throw new Error(
				`The reviewer model ${reviewer.name} is not available. Start a new review to use a different model.`,
			)
		}
		const settings: ProviderSettings = {
			...working,
			vsCodeLmModelSelector: { vendor: model.vendor, family: model.family, id: model.id },
		}
		return { handler: buildApiHandler(settings), settings }
	}

	private async collectInputs(
		task: Task,
		record: TaskReviewRecord,
		priorRecords: TaskReviewRecord[],
	): Promise<string> {
		const start = getDiffStart(priorRecords)
		record.noDiff = true
		record.fromHash = undefined

		const service = task.enableCheckpoints ? await getCheckpointService(task) : undefined
		if (service) {
			// The next review after Fix selected starts its diff here.
			const saved = await task.checkpointSave(true, true)
			record.startHash = saved && typeof saved === "object" && saved.commit ? saved.commit : undefined
			if (!start.missing) {
				record.fromHash = start.from
				record.noDiff = false
			}
		}
		const sinceLastReview = priorRecords.some((prior) => prior.decision === "changes_requested")
		return this.buildInputs(task, record, sinceLastReview)
	}

	/** The inputs of the review, with the diff range of the record. The discussion uses them again. */
	private async buildInputs(task: Task, record: TaskReviewRecord, sinceLastReview: boolean): Promise<string> {
		const history = task.apiConversationHistory as unknown as HistoryMessage[]
		const todos = (task.todoList ?? []).map((todo) => `- [${todo.status}] ${todo.content}`).join("\n")

		let diff = ""
		let noDiff = true
		let diffTruncated = false
		const service = !record.noDiff && task.enableCheckpoints ? await getCheckpointService(task) : undefined
		if (service) {
			const changes = await service.getDiff({ from: record.fromHash })
			const diffChanges: DiffChange[] = []
			for (const change of changes) {
				diffChanges.push({
					relative: change.paths.relative,
					before: change.content.before ?? "",
					after: change.content.after ?? "",
					exists: await fileExists(change.paths.absolute),
				})
			}
			const formatted = formatDiff(diffChanges)
			diff = formatted.text
			diffTruncated = formatted.truncated
			noDiff = false
		}
		record.noDiff = noDiff
		record.diffTruncated = diffTruncated

		return buildReviewerMessage({
			request: getTaskRequest(history),
			claims: getCompletionClaims(history),
			todos,
			actions: formatActions(getActions(history)),
			diff,
			noDiff,
			diffTruncated,
			sinceLastReview,
		})
	}

	private createWorkspace(task: Task): ReviewerWorkspace {
		const cwd = task.cwd
		const ignore = task.kitpilotIgnoreController
		return {
			cwd,
			isAllowed: (absolute) => (ignore ? ignore.validateAccess(absolute) : true),
			realPath: (absolute) => fs.realpath(absolute),
			readFile: async (absolute) => {
				const { extractTextFromFile } = await import("../../integrations/misc/extract-text")
				return extractTextFromFile(absolute)
			},
			searchFiles: async (absolute, regex, filePattern) => {
				const { regexSearchFiles } = await import("../../services/ripgrep")
				return regexSearchFiles(cwd, absolute, regex, filePattern, ignore)
			},
			listFiles: async (absolute, recursive) => {
				const { listFiles } = await import("../../services/glob/list-files")
				const [files, limited] = await listFiles(absolute, recursive, MAX_LIST_FILES)
				const allowed = ignore ? ignore.filterPaths(files) : files
				const lines = allowed.map((file) => {
					const relative = path.relative(cwd, file) || "."
					return file.endsWith("/") ? `${relative}/` : relative
				})
				if (limited) lines.push(`[Only the first ${MAX_LIST_FILES} entries are shown.]`)
				return lines.join("\n")
			},
		}
	}

	private async isCostLimitReached(task: Task): Promise<boolean> {
		const { allowedMaxCost } = await this.host.getState()
		if (!allowedMaxCost) return false
		const windowCost =
			(await this.host.getBudgetWindowTreeCost(task)) ?? getApiMetrics(task.clineMessages).totalCost
		return windowCost >= allowedMaxCost
	}

	private calculateCost(handler: ApiHandler, settings: ProviderSettings, usage: RequestUsage): number {
		if (typeof usage.totalCost === "number") return usage.totalCost
		const { info } = handler.getModel()
		const provider = settings.apiProvider
		const protocol = getApiProtocol(
			provider && !isRetiredProvider(provider) ? provider : undefined,
			getModelId(settings),
		)
		const calculate = protocol === "anthropic" ? calculateApiCostAnthropic : calculateApiCostOpenAI
		return calculate(info, usage.inputTokens, usage.outputTokens, usage.cacheWriteTokens, usage.cacheReadTokens)
			.totalCost
	}

	private async checkFindings(cwd: string, findings: TaskReviewFinding[]): Promise<TaskReviewFinding[]> {
		const lineCounts = new Map<string, number | undefined>()
		const realRoot = await fs.realpath(cwd).catch(() => undefined)
		for (const finding of findings) {
			if (lineCounts.has(finding.file)) continue
			lineCounts.set(finding.file, undefined)
			// The model gives the path. A path outside the workspace gets no link
			// and no comment thread, and KitPilot does not read it.
			const absolute = resolveInWorkspace(cwd, finding.file)
			if (!absolute || !realRoot) continue
			try {
				const real = await fs.realpath(absolute)
				if (!isInside(realRoot, real)) continue
				const content = await fs.readFile(real, "utf8")
				lineCounts.set(finding.file, content.split(/\r?\n/).length)
			} catch {
				// The file does not exist.
			}
		}
		return checkFindings(findings, (file) => lineCounts.get(file))
	}

	private find(task: Task, reviewTs: number): { message: ClineMessage; record: TaskReviewRecord } | undefined {
		return reviewMessages(task).find(({ message }) => message.ts === reviewTs)
	}

	/** Retry a failed or stopped review, or a failed discussion. It updates the same message. */
	async retry(task: Task, reviewTs: number): Promise<void> {
		const found = this.find(task, reviewTs)
		if (found?.record.status === "failed" || found?.record.status === "cancelled")
			await this.start(task, found.record.askTs)
		else if (found?.record.status === "done" && found.record.deliberation?.status === "failed") {
			await this.discuss(task, reviewTs)
		}
	}

	/** Stops a running review, discussion or question of the task. */
	stop(task: Task): void {
		const state = this.running.get(task.taskId)
		if (state) state.cancelled = true
	}

	/**
	 * True while the user can act on the review: it is done and not decided, no
	 * other step runs, and the task waits for the user. The task can continue
	 * after the review. The user can act again when the task completes.
	 */
	private canAct(task: Task, record: TaskReviewRecord): boolean {
		return (
			record.status === "done" &&
			!!record.review &&
			!record.decision &&
			!record.stale &&
			!this.running.has(task.taskId) &&
			getWaitingPrompt(task) !== undefined
		)
	}

	/** Stores the points that the user selected. It does not call a model. */
	async select(task: Task, reviewTs: number, ids: unknown): Promise<void> {
		const found = this.find(task, reviewTs)
		if (!found?.record.review || !Array.isArray(ids)) return
		const { message, record } = found
		if (!this.canAct(task, record)) return
		const known = getReviewPoints(record.review!).map((point) => point.id)
		record.selected = known.filter((id) => ids.includes(id))
		message.text = JSON.stringify(record)
		await task.updateReviewMessage(message)
	}

	/**
	 * Accept as is (`approve`), Fix selected (`changes_requested`) or Reject.
	 * Each one acts only while the task waits for the user.
	 */
	async decide(task: Task, reviewTs: number, decision: TaskReviewVerdict): Promise<void> {
		const found = this.find(task, reviewTs)
		if (!found || !this.canAct(task, found.record)) return
		const { message, record } = found
		const promptTs = getWaitingPrompt(task)!
		const continued = hasTaskContinued(task.clineMessages, record.askTs)

		const points = getReviewPoints(record.review!)
		const selected = getSelection(record)
		if (decision === "changes_requested" && selected.length === 0) return

		if (decision === "reject") {
			// A restore also removes the work after the review, so it is not available then.
			if (continued) return
			const restored = await this.restoreTaskStart(task, promptTs)
			if (restored === undefined) return
			// The user can answer the prompt while the confirmation shows. Then the review stays open.
			if (!restored && !task.isAskPending(promptTs)) return
			record.restored = restored
		}

		record.decision = decision
		if (decision === "changes_requested") record.sentIds = selected
		message.text = JSON.stringify(record)
		await task.updateReviewMessage(message)

		this.comments.clear()
		if (decision === "changes_requested") {
			task.handleWebviewAskResponse(
				"messageResponse",
				buildFixRequest(record.review!, points, selected, record.deliberation, {
					questions: record.questions,
					continued,
				}),
			)
		}
	}

	/**
	 * One round of discussion: the task model answers each point, then the
	 * reviewer rules on each disputed point.
	 */
	async discuss(task: Task, reviewTs: number): Promise<void> {
		const found = this.find(task, reviewTs)
		if (!found?.record.review || this.running.has(task.taskId)) return
		const { message, record } = found
		if (!this.canAct(task, record) || record.deliberation?.status === "done") return

		const state = { cancelled: false }
		this.running.set(task.taskId, state)
		// Retry after a failed step 2 keeps the answers of step 1, so they are not paid for again.
		const previous = record.deliberation?.status === "failed" ? record.deliberation : undefined
		const deliberation: TaskReviewDeliberation = {
			status: "running",
			progress: "Preparing the discussion",
			author: previous?.author,
			responses: previous?.responses ?? [],
			rulings: [],
			promptTs: getWaitingPrompt(task),
		}
		record.deliberation = deliberation
		// Remove the entries of the steps that run again.
		record.log = record.log?.filter(
			({ phase }) => phase === "review" || (phase === "answer" && deliberation.responses.length > 0),
		)

		const save = async () => {
			message.text = JSON.stringify(record)
			try {
				await task.updateReviewMessage(message)
			} catch (error) {
				this.host.log(`[TaskReviewService] could not save the discussion: ${String(error)}`)
			}
		}
		const isCancelled = this.createStopCheck(task, state)
		const track = (phase: TaskReviewPhase) => ({
			onProgress: (progress: string) => {
				deliberation.progress = progress
				addToLog(record, phase, "step", progress)
			},
			onText: (text: string) => addToLog(record, phase, "text", text),
		})
		const finish = (status: TaskReviewDeliberation["status"], error?: string) => {
			deliberation.status = status
			deliberation.progress = undefined
			deliberation.error = error
		}

		try {
			await save()
			const review = record.review!
			const points = getReviewPoints(review)
			const pointIds = points.map((point) => point.id)
			if (points.length === 0) return finish("failed", "The review has no points to discuss.")
			// A copy: the discussion must not change the diff range of the review.
			const inputs = await this.buildInputs(task, { ...record }, record.fromHash !== undefined)

			// Step 1: the task model answers.
			if (deliberation.responses.length === 0) {
				const { handler: author, settings: authorSettings } = await this.createAuthor(task)
				deliberation.author = this.getAuthorName(task) ?? author.getModel().id
				deliberation.progress = "The task model answers the review"
				await save()

				const answer = await this.runStep(
					task,
					record,
					author,
					authorSettings,
					save,
					isCancelled,
					track("answer"),
					{
						systemPrompt: AUTHOR_SYSTEM_PROMPT,
						tools: AUTHOR_TOOLS,
						submit: { name: "submit_response", parse: (args) => parseSubmitResponse(args, pointIds) },
						noSubmitError: "The task model did not answer",
						firstMessage: buildAuthorMessage(inputs, review, points),
					},
				)
				if (answer.outcome !== "done") return finish(...this.stepFailure(answer, isCancelled))
				deliberation.responses = answer.value
			}

			// Step 2: the reviewer rules on the disputed points.
			const disputed = deliberation.responses.filter((response) => response.position === "disagree")
			if (disputed.length > 0) {
				if (!record.reviewer) throw new Error("The review has no reviewer model.")
				const reviewer = await this.createSameReviewer(task, record.reviewer)
				deliberation.progress = "The reviewer rules on the disputed points"
				await save()
				const disputedIds = disputed.map((response) => response.id)
				const ruling = await this.runStep(
					task,
					record,
					reviewer.handler,
					reviewer.settings,
					save,
					isCancelled,
					track("ruling"),
					{
						systemPrompt: RULING_SYSTEM_PROMPT,
						tools: RULING_TOOLS,
						submit: { name: "submit_rulings", parse: (args) => parseSubmitRulings(args, disputedIds) },
						noSubmitError: "The reviewer did not rule",
						firstMessage: buildRulingMessage(inputs, review, points, disputed),
					},
				)
				if (ruling.outcome !== "done") return finish(...this.stepFailure(ruling, isCancelled))
				deliberation.rulings = ruling.value
			}

			finish(isCancelled() ? "cancelled" : "done")
			// The selection follows the result of the discussion.
			if (deliberation.status === "done") record.selected = undefined
		} catch (error) {
			finish("failed", error instanceof Error ? error.message : String(error))
		} finally {
			this.running.delete(task.taskId)
			await save()
		}
	}

	/**
	 * Asks the reviewer or the task model a question about one point, or about
	 * the full review. The answer goes into the review, not into the task.
	 */
	async ask(
		task: Task,
		reviewTs: number,
		question: { text?: string; pointId?: unknown; to?: unknown },
	): Promise<void> {
		const found = this.find(task, reviewTs)
		const text = question.text?.trim().slice(0, MAX_REVIEW_QUESTION_TEXT)
		if (!found || !text || !this.canAct(task, found.record)) return
		const { message, record } = found
		const points = getReviewPoints(record.review!)
		const entry: TaskReviewQuestion = {
			pointId: points.find((point) => point.id === question.pointId)?.id,
			to: question.to === "author" ? "author" : "reviewer",
			text,
			status: "running",
			progress: "Preparing the answer",
			promptTs: getWaitingPrompt(task),
		}
		const state = { cancelled: false }
		this.running.set(task.taskId, state)
		// The same question again replaces its attempt that has no answer.
		record.questions = [
			...(record.questions ?? []).filter(
				(item) => item.status === "done" || item.text !== text || item.pointId !== entry.pointId,
			),
			entry,
		]

		const save = async () => {
			message.text = JSON.stringify(record)
			try {
				await task.updateReviewMessage(message)
			} catch (error) {
				this.host.log(`[TaskReviewService] could not save the question: ${String(error)}`)
			}
		}
		const isCancelled = this.createStopCheck(task, state)
		const finish = (status: TaskReviewQuestion["status"], result: { answer?: string; error?: string } = {}) => {
			entry.status = status
			entry.progress = undefined
			entry.answer = result.answer
			entry.error = result.error
		}

		try {
			entry.name = entry.to === "reviewer" ? record.reviewer?.name : this.getAuthorName(task)
			await save()
			// A copy: a question must not change the diff range of the review.
			const inputs = await this.buildInputs(task, { ...record }, record.fromHash !== undefined)
			const { handler, settings } =
				entry.to === "reviewer"
					? await this.createQuestionReviewer(task, record)
					: await this.createAuthor(task)
			const result = await this.runStep<string>(
				task,
				record,
				handler,
				settings,
				save,
				isCancelled,
				{
					onProgress: (progress) => {
						entry.progress = progress
					},
				},
				{
					systemPrompt: buildQuestionSystemPrompt(entry.to),
					tools: READ_TOOLS,
					acceptText: (answer) => answer,
					noSubmitError: "The model did not answer",
					maxRequests: MAX_QUESTION_REQUESTS,
					firstMessage: buildQuestionMessage(
						inputs,
						{ ...record, questions: record.questions.filter((item) => item !== entry) },
						points,
						entry,
						hasTaskContinued(task.clineMessages, record.askTs),
					),
				},
			)
			if (result.outcome === "done") {
				finish("done", { answer: result.value })
			} else {
				const [status, error] = this.stepFailure(result, isCancelled)
				finish(status, { error })
			}
		} catch (error) {
			finish("failed", { error: error instanceof Error ? error.message : String(error) })
		} finally {
			this.running.delete(task.taskId)
			await save()
		}
	}

	private createQuestionReviewer(task: Task, record: TaskReviewRecord) {
		if (!record.reviewer) throw new Error("The review has no reviewer model.")
		return this.createSameReviewer(task, record.reviewer)
	}

	private async createAuthor(task: Task): Promise<{ handler: ApiHandler; settings: ProviderSettings }> {
		const { buildApiHandler } = await import("../../api")
		return { handler: buildApiHandler(task.apiConfiguration), settings: task.apiConfiguration }
	}

	private getAuthorName(task: Task): string | undefined {
		return task.apiConfiguration.vsCodeLmModelSelector?.family ?? getModelId(task.apiConfiguration)
	}

	/** A step stops when the user selects Stop, or when the prompt that waited at its start gets an answer. */
	private createStopCheck(task: Task, state: { cancelled: boolean }): () => boolean {
		const promptTs = getWaitingPrompt(task)
		return () => {
			if (promptTs === undefined || !task.isAskPending(promptTs)) state.cancelled = true
			return state.cancelled
		}
	}

	/**
	 * The open review for the task model, when the user continues the task and
	 * does not decide first. Without it, the model does not know what "point 2"
	 * is. `promptTs` is the prompt that the user answered.
	 */
	getOpenReviewNote(task: Task, promptTs: number): string | undefined {
		const latest = reviewMessages(task).at(-1)?.record
		if (!latest?.review || latest.status !== "done" || latest.decision || latest.stale) return undefined
		if (latest.askTs !== promptTs) return undefined
		const points = getReviewPoints(latest.review)
		if (points.length === 0) return undefined
		return `<open_review>\nA second model reviewed your work. The user did not decide on these points yet. Use them only to understand the message of the user. Do not fix a point unless the user asks for it.\n\n${formatReviewState(latest, points)}\n</open_review>`
	}

	private stepFailure(
		result: Exclude<RunAgentResult<unknown>, { outcome: "done" }>,
		isCancelled: () => boolean,
	): [TaskReviewDeliberation["status"], string?] {
		if (isCancelled() || (result.outcome === "stopped" && result.reason === CANCELLED)) return ["cancelled"]
		if (result.outcome === "stopped") {
			return [
				"failed",
				"This step stopped because the spending limit is reached. Increase the limit, then try again.",
			]
		}
		return ["failed", result.error]
	}

	/** Runs one model loop with the cost limit, the cancellation and the usage of the review. */
	private runStep<T>(
		task: Task,
		record: TaskReviewRecord,
		handler: ApiHandler,
		settings: ProviderSettings,
		save: () => Promise<void>,
		isCancelled: () => boolean,
		track: { onProgress(progress: string): void; onText?(text: string): void },
		options: Pick<
			RunAgentOptions<T>,
			"systemPrompt" | "tools" | "submit" | "acceptText" | "noSubmitError" | "firstMessage" | "maxRequests"
		>,
	): Promise<RunAgentResult<T>> {
		return runAgent<T>({
			...options,
			handler: handler as ReviewerHandler,
			workspace: this.createWorkspace(task),
			taskId: task.taskId,
			shouldStop: async () => {
				if (isCancelled()) return CANCELLED
				if (await this.isCostLimitReached(task)) return COST_LIMIT
				return undefined
			},
			isCancelled,
			onUsage: (usage) => {
				record.requests += 1
				record.tokensIn += usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
				record.tokensOut += usage.outputTokens
				record.cost += this.calculateCost(handler, settings, usage)
				void save()
			},
			onProgress: (progress) => {
				track.onProgress(progress)
				void save()
			},
			onText: (text) => {
				track.onText?.(text)
				void save()
			},
		})
	}

	/**
	 * Asks the user, then restores the files to the start of the task. Returns
	 * true when restored, false when no checkpoint is available or the task
	 * continued, and undefined when the user cancels.
	 */
	private async restoreTaskStart(task: Task, askTs: number): Promise<boolean | undefined> {
		const service = task.enableCheckpoints ? await getCheckpointService(task) : undefined
		if (!service) {
			const answer = await vscode.window.showWarningMessage(
				"KitPilot cannot restore the files, because checkpoints are off for this task. Record the rejection only?",
				{ modal: true },
				"Record rejection",
			)
			return answer ? false : undefined
		}

		const root = await service.getRootCommit()
		const changes = await service.getDiff({ from: root })
		const changed: string[] = []
		const added: string[] = []
		for (const change of changes) {
			const isNew = !change.content.before && (await fileExists(change.paths.absolute))
			;(isNew ? added : changed).push(change.paths.relative)
		}
		const list = (files: string[]) =>
			files.length === 0
				? "(none)"
				: files.slice(0, 20).join("\n") + (files.length > 20 ? `\n(${files.length - 20} more)` : "")
		const detail = [
			"KitPilot changes these files back to the start of the task. This also removes your own edits to them.",
			list(changed),
			"",
			"KitPilot deletes these new files:",
			list(added),
			"",
			"KitPilot does not restore excluded and ignored paths, for example .env files and .pytest_cache.",
		].join("\n")

		const answer = await vscode.window.showWarningMessage(
			"Restore the files to the start of the task?",
			{ modal: true, detail },
			"Restore files",
		)
		if (!answer) return undefined
		// The task can continue while the confirmation shows. Then the model
		// works on the files, so do not restore them.
		if (!task.isAskPending(askTs)) return false
		await service.restoreCheckpoint(root)
		return true
	}

	/** Opens the review diff. The modified side is the workspace file, so the comment threads show on it. */
	async openChanges(task: Task, reviewTs: number): Promise<void> {
		const found = this.find(task, reviewTs)
		const service = task.enableCheckpoints ? await getCheckpointService(task) : undefined
		if (!found || !service || found.record.noDiff) {
			vscode.window.showInformationMessage("No diff is available for this review.")
			return
		}
		const changes = await service.getDiff({ from: found.record.fromHash })
		if (changes.length === 0) {
			vscode.window.showInformationMessage("The task made no changes to the workspace files.")
			return
		}
		const resources = await buildChangesResources(task.cwd, changes)
		await vscode.commands.executeCommand("vscode.changes", "Task review: changes", resources)
	}

	async copyFindings(task: Task, reviewTs: number): Promise<void> {
		const review = this.find(task, reviewTs)?.record.review
		if (!review) return
		await vscode.env.clipboard.writeText(formatReviewText(review))
		vscode.window.showInformationMessage("KitPilot copied the review to the clipboard.")
	}

	dispose(): void {
		for (const state of this.running.values()) state.cancelled = true
	}
}

interface ChangeForDiff {
	paths: { relative: string; absolute: string }
	content: { before?: string; after?: string }
}

/**
 * The resources for `vscode.changes`: [label, original, modified]. The
 * modified side of a file that exists is the workspace file, at the same URI
 * as its comment threads.
 */
export async function buildChangesResources(cwd: string, changes: ChangeForDiff[]): Promise<vscode.Uri[][]> {
	const content = (relative: string, text: string) =>
		vscode.Uri.parse(`${DIFF_VIEW_URI_SCHEME}:${relative}`).with({ query: Buffer.from(text).toString("base64") })

	const resources: vscode.Uri[][] = []
	for (const change of changes) {
		const fileUri = findingUri(cwd, change.paths.relative)
		const before = content(change.paths.relative, change.content.before ?? "")
		const exists = await fileExists(change.paths.absolute)
		resources.push([fileUri, before, exists ? fileUri : content(change.paths.relative, "")])
	}
	return resources
}
