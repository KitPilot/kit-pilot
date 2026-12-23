import path from "path"
import { fileExistsAtPath } from "../../utils/fs"
import fs from "fs/promises"
import fsSync from "fs"
import ignore, { Ignore } from "ignore"
import * as vscode from "vscode"

import { checkCommandAccess, type CommandAccessResult } from "./command-access"

export const LOCK_TEXT_SYMBOL = "\u{1F512}"

const KITPILOT_IGNORE_FILENAME = ".kitpilotignore"
// Upstream Roo-Code compatibility: still honored when no .kitpilotignore exists.
const LEGACY_IGNORE_FILENAME = ".rooignore"

/**
 * Controls LLM access to files by enforcing ignore patterns.
 * Reads either `.kitpilotignore` (preferred) or the legacy `.rooignore` from the workspace root.
 *
 * This class controls the context of the model. It is not a sandbox: a program that a
 * command starts can open any file that the user can open.
 */
export class KitPilotIgnoreController {
	private cwd: string
	private ignoreInstance: Ignore
	private disposables: vscode.Disposable[] = []
	private activeIgnoreFilename: string = KITPILOT_IGNORE_FILENAME
	kitpilotIgnoreContent: string | undefined
	/** An ignore file exists, but its rules are not known. */
	private rulesUnavailable = false

	constructor(cwd: string) {
		this.cwd = cwd
		this.ignoreInstance = ignore()
		this.kitpilotIgnoreContent = undefined
		this.setupFileWatcher()
	}

	async initialize(): Promise<void> {
		await this.loadKitPilotIgnore()
	}

	private setupFileWatcher(): void {
		// Watch both new and legacy filenames; either changing triggers a reload.
		for (const name of [KITPILOT_IGNORE_FILENAME, LEGACY_IGNORE_FILENAME]) {
			const pattern = new vscode.RelativePattern(this.cwd, name)
			const watcher = vscode.workspace.createFileSystemWatcher(pattern)
			this.disposables.push(
				watcher.onDidChange(() => this.loadKitPilotIgnore()),
				watcher.onDidCreate(() => this.loadKitPilotIgnore()),
				watcher.onDidDelete(() => this.loadKitPilotIgnore()),
				watcher,
			)
		}
	}

	private async loadKitPilotIgnore(): Promise<void> {
		try {
			const kitpilotPath = path.join(this.cwd, KITPILOT_IGNORE_FILENAME)
			const legacyPath = path.join(this.cwd, LEGACY_IGNORE_FILENAME)

			let activeFilename: string | undefined
			if (await fileExistsAtPath(kitpilotPath)) {
				activeFilename = KITPILOT_IGNORE_FILENAME
			} else if (await fileExistsAtPath(legacyPath)) {
				activeFilename = LEGACY_IGNORE_FILENAME
			}

			// Build the new rules first. The old rules apply until the new rules are complete.
			const rules = ignore()
			let content: string | undefined
			if (activeFilename) {
				content = await fs.readFile(path.join(this.cwd, activeFilename), "utf8")
				rules.add(content)
				rules.add(activeFilename)
			}

			this.ignoreInstance = rules
			this.kitpilotIgnoreContent = content
			this.activeIgnoreFilename = activeFilename ?? KITPILOT_IGNORE_FILENAME
			this.rulesUnavailable = false
		} catch (error) {
			// Keep the old rules. If there are no old rules, block access.
			this.rulesUnavailable = !this.kitpilotIgnoreContent
			console.error("Unexpected error loading ignore file:", error)
		}
	}

	/**
	 * Check if a file should be accessible to the LLM
	 * Automatically resolves symlinks
	 * @param filePath - Path to check (relative to cwd)
	 * @returns true if file is accessible, false if ignored
	 */
	validateAccess(filePath: string): boolean {
		if (this.rulesUnavailable) {
			return false
		}
		// Always allow access if .kitpilotignore does not exist
		if (!this.kitpilotIgnoreContent) {
			return true
		}
		try {
			const absolutePath = path.resolve(this.cwd, filePath)
			const realPath = this.resolveRealPath(absolutePath)

			// The workspace can be open through a symlink. Thus compare the real path
			// with the real workspace path also.
			const relativePaths = [
				path.relative(this.cwd, absolutePath),
				path.relative(this.cwd, realPath),
				path.relative(this.resolveRealPath(this.cwd), realPath),
			]

			return !relativePaths.some((relativePath) => this.isIgnored(relativePath))
		} catch (error) {
			console.error("Error checking file access:", error)
			return false
		}
	}

	private resolveRealPath(absolutePath: string): string {
		try {
			return fsSync.realpathSync(absolutePath)
		} catch {
			// The file does not exist, or the symlink is broken.
			return absolutePath
		}
	}

	private isIgnored(relativePath: string): boolean {
		const posixPath = relativePath.toPosix()
		// The rules apply only to paths in the workspace.
		if (!ignore.isPathValid(posixPath)) {
			return false
		}
		return this.ignoreInstance.ignores(posixPath)
	}

	/**
	 * Check a terminal command against the ignore rules.
	 * @param command - The command to check
	 * @param commandCwd - The directory in which the command starts. The default is the workspace.
	 */
	checkCommand(command: string, commandCwd?: string): CommandAccessResult {
		if (this.rulesUnavailable) {
			return { decision: "ask", path: this.activeIgnoreFilename }
		}
		if (!this.kitpilotIgnoreContent) {
			return { decision: "allow" }
		}
		try {
			return checkCommandAccess(command, {
				cwd: path.resolve(this.cwd, commandCwd ?? ""),
				isBlocked: (absolutePath) => !this.validateAccess(absolutePath) || !this.validateContents(absolutePath),
			})
		} catch (error) {
			console.error("Error checking command access:", error)
			return { decision: "ask", path: command }
		}
	}

	/** A rule such as `private/` matches a directory only if the path ends with a slash. */
	private validateContents(absolutePath: string): boolean {
		const relativePath = path.relative(this.cwd, absolutePath)
		if (!relativePath) {
			return true
		}
		try {
			return !fsSync.statSync(absolutePath).isDirectory() || !this.isIgnored(`${relativePath}/`)
		} catch {
			return true
		}
	}

	/**
	 * Get the blocked file that a terminal command reads.
	 * @param command - Terminal command to validate
	 * @returns path of the blocked file, or undefined if the command does not clearly read one
	 */
	validateCommand(command: string, commandCwd?: string): string | undefined {
		const result = this.checkCommand(command, commandCwd)
		return result.decision === "block" ? result.path : undefined
	}

	/**
	 * Filter an array of paths, removing those that should be ignored
	 * @param paths - Array of paths to filter (relative to cwd)
	 * @returns Array of allowed paths
	 */
	filterPaths(paths: string[]): string[] {
		try {
			return paths
				.map((p) => ({
					path: p,
					allowed: this.validateAccess(p),
				}))
				.filter((x) => x.allowed)
				.map((x) => x.path)
		} catch (error) {
			console.error("Error filtering paths:", error)
			return [] // Fail closed for security
		}
	}

	/**
	 * Clean up resources when the controller is no longer needed
	 */
	dispose(): void {
		this.disposables.forEach((d) => d.dispose())
		this.disposables = []
	}

	/**
	 * Get formatted instructions about the ignore file for the LLM.
	 * @returns Formatted instructions or undefined if no ignore file exists
	 */
	getInstructions(): string | undefined {
		if (!this.kitpilotIgnoreContent) {
			return undefined
		}
		const name = this.activeIgnoreFilename
		return `# ${name}\n\n(The following is provided by a root-level ${name} file where the user has specified files and directories that should not be accessed. When using list_files, you'll notice a ${LOCK_TEXT_SYMBOL} next to files that are blocked. Attempting to access the file's contents e.g. through read_file will result in an error.)\n\n${this.kitpilotIgnoreContent}\n${name}`
	}
}
