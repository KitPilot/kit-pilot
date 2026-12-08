import * as fs from "fs/promises"
import * as path from "path"
import * as vscode from "vscode"

import {
	type ClineMessage,
	type ProviderSettings,
	getApiProtocol,
	getModelId,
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
import { buildChangeRequest, buildReviewerMessage, formatReviewText } from "./prompt"
import { checkFindings } from "./reviewerTools"
import { clearReviewComments, findingUri, getReviewComments } from "./reviewComments"
import { runReviewer, type RequestUsage, type ReviewerWorkspace } from "./runReviewer"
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
		return !existing || existing.record.status === "failed"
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
			info: { family: selected.family, name: selected.name, sameAsWorking: selected.sameAsWorking },
		}
	}

	private async collectInputs(
		task: Task,
		record: TaskReviewRecord,
		priorRecords: TaskReviewRecord[],
	): Promise<string> {
		const history = task.apiConversationHistory as unknown as HistoryMessage[]
		const todos = (task.todoList ?? []).map((todo) => `- [${todo.status}] ${todo.content}`).join("\n")

		const start = getDiffStart(priorRecords)
		const sinceLastReview = priorRecords.some((prior) => prior.decision === "changes_requested")
		let diff = ""
		let noDiff = true
		let diffTruncated = false

		const service = task.enableCheckpoints ? await getCheckpointService(task) : undefined
		if (service) {
			// The next review after Request changes starts its diff here.
			const saved = await task.checkpointSave(true, true)
			record.startHash = saved && typeof saved === "object" && saved.commit ? saved.commit : undefined

			if (!start.missing) {
				record.fromHash = start.from
				const changes = await service.getDiff({ from: start.from })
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
		for (const finding of findings) {
			if (lineCounts.has(finding.file)) continue
			try {
				const content = await fs.readFile(path.resolve(cwd, finding.file), "utf8")
				lineCounts.set(finding.file, content.split(/\r?\n/).length)
			} catch {
				lineCounts.set(finding.file, undefined)
			}
		}
		return checkFindings(findings, (file) => lineCounts.get(file))
	}

	private find(task: Task, reviewTs: number): { message: ClineMessage; record: TaskReviewRecord } | undefined {
		return reviewMessages(task).find(({ message }) => message.ts === reviewTs)
	}

	/** Retry a failed review. It updates the same message. */
	async retry(task: Task, reviewTs: number): Promise<void> {
		const found = this.find(task, reviewTs)
		if (found?.record.status === "failed") await this.start(task, found.record.askTs)
	}

	/** Approve, Request changes or Reject. Each one acts only while the reviewed completion prompt waits. */
	async decide(task: Task, reviewTs: number, decision: TaskReviewVerdict): Promise<void> {
		const found = this.find(task, reviewTs)
		if (!found || found.record.status !== "done" || !found.record.review || found.record.decision) return
		const { message, record } = found

		if (!task.isAskPending(record.askTs)) {
			record.stale = true
			message.text = JSON.stringify(record)
			await task.updateReviewMessage(message)
			return
		}

		if (decision === "reject") {
			const restored = await this.restoreTaskStart(task, record.askTs)
			if (restored === undefined) return
			record.restored = restored
		}

		// The user can answer the prompt while a confirmation shows.
		if (!task.isAskPending(record.askTs)) {
			record.stale = true
		} else {
			record.decision = decision
		}
		message.text = JSON.stringify(record)
		await task.updateReviewMessage(message)

		if (decision === "changes_requested" && record.decision === "changes_requested") {
			this.comments.clear()
			task.handleWebviewAskResponse("messageResponse", buildChangeRequest(record.review!))
		}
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
