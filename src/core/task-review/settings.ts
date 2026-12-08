import * as vscode from "vscode"

import { Package } from "../../shared/package"

import { OTHER_FAMILY } from "./selectReviewer"
import type { TaskReviewMode } from "./types"

const MODES: readonly TaskReviewMode[] = ["off", "ask", "auto"]

/** The `kit-pilot.taskReview.mode` setting. An unknown value counts as `ask`. */
export function getTaskReviewMode(): TaskReviewMode {
	const value = vscode.workspace.getConfiguration(Package.name).get<string>("taskReview.mode", "ask")
	return MODES.includes(value as TaskReviewMode) ? (value as TaskReviewMode) : "ask"
}

/** The `kit-pilot.taskReview.model` setting: `otherFamily` or a model family. */
export function getTaskReviewModelSetting(): string {
	const value = vscode.workspace.getConfiguration(Package.name).get<string>("taskReview.model", OTHER_FAMILY)
	return value?.trim() || OTHER_FAMILY
}
