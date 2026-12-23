import fs from "fs"
import path from "path"
import ignore from "ignore"

/**
 * The result of a check of one terminal command against the ignore rules.
 *
 * - "block": the command reads the content of a blocked file.
 * - "ask": the command can read a blocked file, but the check cannot prove it.
 */
export type CommandAccessResult = { decision: "allow" } | { decision: "block" | "ask"; path: string }

export interface CommandAccessOptions {
	/** The directory in which the command starts. */
	cwd: string
	/** Tells if the ignore rules block an absolute path. */
	isBlocked: (absolutePath: string) => boolean
	platform?: NodeJS.Platform
}

interface Word {
	text: string
	/** The shell changes this word at run time, for example `$FILE`. */
	dynamic: boolean
	/** The word has a wildcard outside quotes. */
	glob: boolean
}

interface Segment {
	words: Word[]
	/** Files that the shell gives to the command with `<`. */
	inputs: Word[]
	/** The segment is the argument list of a call, for example `open(".env")`. */
	isCall: boolean
}

const IGNORE_FILES = new Set([".kitpilotignore", ".rooignore"])
const MAX_DEPTH = 5
const MAX_WALK_ENTRIES = 20_000

const words = (list: string) => new Set(list.split(/\s+/))

/** Commands that print the content of the files in their arguments. */
const READERS = words(
	"cat bat batcat less more head tail tac nl grep egrep fgrep zgrep zcat rg ag ack awk gawk sed jq yq strings xxd od hexdump base64 cut sort uniq paste fold rev diff findstr get-content gc type select-string sls import-csv format-hex",
)

/** Readers whose first plain argument is a pattern or a script, not a file. */
const PATTERN_FIRST = words("grep egrep fgrep zgrep rg ag ack awk gawk sed jq yq findstr select-string sls")

/** Readers that search a full directory tree by default. */
const TREE_SEARCHERS = words("rg ag ack")

/** Commands that do not print the content of files. */
const SAFE = words(
	"ls dir cd pushd popd pwd echo printf mkdir rmdir rm del erase touch chmod chown stat test [ [[ du df tree which where wc sl set-location get-childitem gci remove-item ri new-item ni test-path get-item write-host write-output exit export kill ps",
)

const SAFE_GIT = words("add rm status commit checkout switch restore reset clean check-ignore push pull fetch branch")

/** Commands that copy or pack files. A plain directory name is a path for them. */
const COPIERS = words("cp mv scp rsync tar zip 7z copy move xcopy robocopy copy-item move-item cpi mi compress-archive")

const SHELLS = words("sh bash zsh dash ksh fish")
const POWERSHELLS = words("powershell pwsh")
const INTERPRETERS = /^(python[\d.]*|py|node|deno|bun|ruby|perl|php|tsx|ts-node)$/
const PREFIXES = words("sudo env time nohup command exec builtin nice stdbuf { } ! if then else elif do while until")

/** Split a command into its parts. Quotes, escapes and nested commands are resolved. */
function tokenize(source: string, windows: boolean): { segments: Segment[]; nested: string[] } {
	const segments: Segment[] = []
	const nested: string[] = []
	let segment: Segment = { words: [], inputs: [], isCall: false }
	let word: Word | undefined
	let redirect: "in" | "out" | undefined

	const current = () => (word ??= { text: "", dynamic: false, glob: false })
	const endWord = () => {
		if (!word) {
			return
		}
		if (redirect === "in") {
			segment.inputs.push(word)
		} else if (redirect !== "out") {
			segment.words.push(word)
		}
		redirect = undefined
		word = undefined
	}
	const endSegment = (isCall = false) => {
		endWord()
		redirect = undefined
		if (segment.words.length || segment.inputs.length) {
			segments.push(segment)
		}
		segment = { words: [], inputs: [], isCall }
	}
	/** Read `$...` or a backtick command. Returns the index of the last character. */
	const readExpansion = (start: number): number => {
		if (source[start] === "`") {
			const end = source.indexOf("`", start + 1)
			if (end < 0) {
				return start
			}
			nested.push(source.slice(start + 1, end))
			current().dynamic = true
			return end
		}
		if (source[start + 1] === "(") {
			let depth = 0
			let end = start + 1
			for (; end < source.length; end++) {
				if (source[end] === "(") depth++
				if (source[end] === ")" && --depth === 0) break
			}
			nested.push(source.slice(start + 2, end))
			current().dynamic = true
			return end
		}
		const next = source[start + 1] ?? ""
		if (/[A-Za-z0-9_{@*?!]/.test(next)) {
			current().dynamic = true
		}
		current().text += "$"
		return start
	}

	for (let i = 0; i < source.length; i++) {
		const char = source[i]

		if (char === "'") {
			const end = source.indexOf("'", i + 1)
			current().text += source.slice(i + 1, end < 0 ? undefined : end)
			i = end < 0 ? source.length : end
		} else if (char === '"') {
			current()
			for (i++; i < source.length && source[i] !== '"'; i++) {
				if (!windows && source[i] === "\\" && /["\\$`]/.test(source[i + 1] ?? "")) {
					current().text += source[++i]
				} else if (source[i] === "$" || (!windows && source[i] === "`")) {
					i = readExpansion(i)
				} else {
					current().text += source[i]
				}
			}
		} else if (char === (windows ? "`" : "\\")) {
			// The escape character of the shell. Before a line break, it joins the lines.
			i++
			if (source[i] === "\r" && source[i + 1] === "\n") {
				i++
			} else if (source[i] !== "\n") {
				current().text += source[i] ?? ""
			}
		} else if (char === "$" || char === "`") {
			i = readExpansion(i)
		} else if (char === "<" && source[i + 1] !== "(") {
			endWord()
			const isHereDocument = source[i + 1] === "<"
			while (source[i + 1] === "<" || source[i + 1] === "-") i++
			redirect = isHereDocument ? "out" : "in"
		} else if (char === ">") {
			// Drop the number of the stream in `2>file`.
			if (word && /^\d$/.test(word.text)) {
				word = undefined
			}
			endWord()
			while (/[>&|]/.test(source[i + 1] ?? "")) i++
			redirect = "out"
		} else if (/[;|&()\r\n]/.test(char)) {
			endSegment(char === "(" && word !== undefined)
		} else if (/\s/.test(char)) {
			endWord()
		} else {
			if (/[*?[]/.test(char)) {
				current().glob = true
			}
			current().text += char
		}
	}
	endSegment()
	return { segments, nested }
}

/** Convert a file name pattern to a regular expression. */
function globToRegExp(pattern: string): RegExp {
	const body = pattern
		.replace(/[.+^${}()|\\]/g, "\\$&")
		.replace(/\*+/g, ".*")
		.replace(/\?/g, ".")
		.replace(/\[!/g, "[^")
	try {
		return new RegExp(`^${body}$`, "i")
	} catch {
		return /^/
	}
}

function readDirectory(directory: string): fs.Dirent[] {
	try {
		return fs.readdirSync(directory, { withFileTypes: true }) ?? []
	} catch {
		return []
	}
}

/**
 * Check a terminal command against the ignore rules.
 *
 * This check controls the context of the model. It is not a sandbox: a program
 * can open a blocked file, and the text of the command does not show it.
 */
export function checkCommandAccess(command: string, options: CommandAccessOptions): CommandAccessResult {
	const { isBlocked } = options
	const windows = (options.platform ?? process.platform) === "win32"
	let question: string | undefined

	const ask = (reason: string) => {
		question ??= reason
	}

	/** The paths that one argument can contain, for example `--file=.env` or `HEAD:.env`. */
	const candidates = (text: string): string[] => {
		const parts = [text, ...text.split(/[=,]/)]
		const colon = text.lastIndexOf(":")
		if (colon > 1 || (colon === 1 && !windows)) {
			parts.push(text.slice(colon + 1))
		}
		return parts.map((part) => part.replace(/^@/, "")).filter((part) => part && part !== "." && part !== "/")
	}

	const blockedPath = (text: string, cwd: string) =>
		candidates(text).find((part) => isBlocked(path.resolve(cwd, part)))

	/** Find a blocked file that a wildcard matches. */
	const blockedGlobMatch = (text: string, cwd: string): string | undefined => {
		const parts = text.split(windows ? /[\\/]/ : "/")
		let directories = [path.isAbsolute(text) ? path.parse(text).root : cwd]
		let budget = MAX_WALK_ENTRIES

		for (const [index, part] of parts.entries()) {
			if (!part || (index === 0 && path.isAbsolute(text))) {
				continue
			}
			if (part === "**") {
				return directories.map((directory) => blockedInTree(directory, {})).find(Boolean)
			}
			if (!/[*?[]/.test(part)) {
				directories = directories.map((directory) => path.join(directory, part))
				continue
			}
			const matcher = globToRegExp(part)
			const matches: string[] = []
			for (const directory of directories) {
				for (const entry of readDirectory(directory)) {
					if (--budget < 0) {
						return text
					}
					// A shell on macOS or Linux does not match hidden files with `*`.
					const isHidden = !windows && entry.name.startsWith(".") && !part.startsWith(".")
					if (!isHidden && matcher.test(entry.name)) {
						matches.push(path.join(directory, entry.name))
					}
				}
			}
			directories = matches
		}
		return directories.find((match) => isBlocked(match))
	}

	/** Find a blocked file in a directory tree. */
	const blockedInTree = (
		root: string,
		filter: {
			skipHidden?: boolean
			skipLinks?: boolean
			useGitignore?: boolean
			excluded?: RegExp[]
			included?: RegExp[]
		},
	): string | undefined => {
		const gitignore = ignore()
		if (filter.useGitignore) {
			try {
				gitignore.add(fs.readFileSync(path.join(root, ".gitignore"), "utf8"))
			} catch {
				// The directory has no .gitignore file.
			}
		}
		const queue = [root]
		let budget = MAX_WALK_ENTRIES
		for (let directory = queue.shift(); directory !== undefined; directory = queue.shift()) {
			for (const entry of readDirectory(directory)) {
				if (--budget < 0) {
					return root
				}
				const fullPath = path.join(directory, entry.name)
				const isDirectory = entry.isDirectory()
				const relative = path.relative(root, fullPath).split(path.sep).join("/") + (isDirectory ? "/" : "")
				if (
					// The rules block the ignore file, but the model already has its content.
					IGNORE_FILES.has(entry.name) ||
					(filter.skipHidden && entry.name.startsWith(".")) ||
					(filter.skipLinks && entry.isSymbolicLink()) ||
					filter.excluded?.some((pattern) => pattern.test(entry.name)) ||
					(!isDirectory && filter.included?.length && !filter.included.some((p) => p.test(entry.name))) ||
					(filter.useGitignore && gitignore.ignores(relative))
				) {
					continue
				}
				if (isBlocked(fullPath)) {
					return fullPath
				}
				if (isDirectory) {
					queue.push(fullPath)
				}
			}
		}
		return undefined
	}

	/** Check a command that prints the files in its arguments. Returns a blocked path. */
	const checkReader = (name: string, args: Word[], cwd: string): string | undefined => {
		const isFlag = (word: Word) =>
			/^-./.test(word.text) || (windows && /^\/[a-z?]{1,2}(:|$)/i.test(word.text) && name === "findstr")
		const flags = args.filter(isFlag).map((word) => word.text)
		const has = (pattern: RegExp) => flags.some((flag) => pattern.test(flag))

		const patternIsInFlag = has(
			/^(-[a-z]*[ef]|--(regexp|file|expression|files|from-file).*|-(path|pattern|literalpath).*)$/i,
		)
		let skipPattern = PATTERN_FIRST.has(name) && !patternIsInFlag
		const files: Word[] = []

		for (const word of args) {
			if (isFlag(word)) {
				const value = /^-[^=:]*[=:](.+)$/.exec(word.text)?.[1]
				if (value && !/^--?(include|exclude|glob|regexp|pattern|color)/i.test(word.text)) {
					files.push({ ...word, text: value })
				}
			} else if (skipPattern) {
				skipPattern = false
			} else {
				files.push(word)
			}
		}

		for (const file of files) {
			if (file.dynamic) {
				ask(file.text)
				continue
			}
			const blocked = blockedPath(file.text, cwd) ?? (file.glob ? blockedGlobMatch(file.text, cwd) : undefined)
			if (blocked) {
				return blocked
			}
		}

		const isGrep = /^[ef]?grep$/.test(name)
		const isTreeSearch =
			TREE_SEARCHERS.has(name) ||
			(isGrep && has(/^(-[a-z]*r[a-z]*|--(dereference-)?recursive)$/i)) ||
			has(/^\/s$/i)
		if (isTreeSearch) {
			const valueOf = (names: string) =>
				flags
					.map((flag) => new RegExp(`^--(?:${names})=(.+)$`).exec(flag)?.[1])
					.filter((value): value is string => !!value)
					.map(globToRegExp)
			const isRipgrep = !isGrep && name !== "findstr"
			const filter = {
				skipHidden: isRipgrep && !has(/^(--hidden|-\.|-uu+|--unrestricted)$/),
				skipLinks: !has(/^(-[a-z]*[RL][a-zA-Z]*|--follow|--dereference-recursive)$/),
				useGitignore: isRipgrep && !has(/^(--no-ignore.*|-u+|--unrestricted)$/),
				excluded: valueOf("exclude|exclude-dir"),
				included: valueOf("include"),
			}
			const roots = files
				.filter((file) => !file.dynamic && !file.glob)
				.map((file) => path.resolve(cwd, file.text))
			for (const root of roots.length ? roots : [cwd]) {
				const found = blockedInTree(root, filter)
				if (found) {
					ask(path.relative(cwd, found) || found)
				}
			}
		}
		return undefined
	}

	/** Check any other command. Such a command never gives a block, only a question. */
	const checkOther = (name: string, args: Word[], cwd: string, isCall: boolean) => {
		const hasCode = isCall || INTERPRETERS.test(name)
		const runsScript = INTERPRETERS.test(name) && !args.some((arg) => /^-(c|e|p|r|-eval|-print)$/.test(arg.text))
		const script = runsScript ? args.find((arg) => !arg.text.startsWith("-")) : undefined

		for (const arg of args) {
			// To run a script is not to read it into the context.
			if (arg === script) {
				continue
			}
			const parts = hasCode ? [arg.text, ...arg.text.split(/[\s"'`(),;]+/)] : [arg.text]
			for (const part of parts) {
				// A plain word, for example `build` in `npm run build`, is not clearly a path.
				if (!COPIERS.has(name) && !/[./\\]/.test(part)) {
					continue
				}
				const blocked = blockedPath(part, cwd) ?? (arg.glob ? blockedGlobMatch(part, cwd) : undefined)
				if (blocked) {
					ask(blocked)
				}
			}
		}
	}

	const checkWords = (list: Word[], cwd: string, isCall: boolean, depth: number): string | undefined => {
		let start = 0
		while (
			start < list.length - 1 &&
			(PREFIXES.has(list[start].text) ||
				/^\w+=/.test(list[start].text) ||
				(start > 0 && list[start].text.startsWith("-")))
		) {
			start++
		}
		const [head, ...args] = list.slice(start)
		if (!head) {
			return undefined
		}
		const name = head.text
			.split(windows ? /[\\/]/ : "/")
			.pop()!
			.toLowerCase()
			.replace(/\.(exe|cmd|bat)$/, "")

		if (isCall) {
			checkOther("", list, cwd, true)
			return undefined
		}

		// A shell in the shell: check the command that it gets.
		if (SHELLS.has(name) || POWERSHELLS.has(name) || name === "cmd" || name === "eval") {
			if (args.some((arg) => POWERSHELLS.has(name) && /^-e(nc|ncodedcommand|c)?$/i.test(arg.text))) {
				ask(name)
				return undefined
			}
			const flag = args.findIndex((arg) =>
				SHELLS.has(name)
					? /^-[a-z]*c$/.test(arg.text)
					: name === "cmd"
						? /^\/[ck]$/i.test(arg.text)
						: /^-c(ommand)?$/i.test(arg.text),
			)
			if (name === "eval" || flag >= 0) {
				const inner = args.slice(flag + 1)
				// A shell takes one argument. The other programs join all of them.
				const text = SHELLS.has(name) ? (inner[0]?.text ?? "") : inner.map((arg) => arg.text).join(" ")
				if (inner.some((arg) => arg.dynamic)) {
					ask(text)
				}
				return check(text, cwd, depth + 1)
			}
		}

		if (name === "xargs") {
			const inner = args.findIndex((arg) => !arg.text.startsWith("-") && /^[a-z]/i.test(arg.text))
			if (inner >= 0) {
				const innerName = path.basename(args[inner].text).toLowerCase()
				if (READERS.has(innerName) || SHELLS.has(innerName)) {
					// The file names come from another command.
					ask(`xargs ${innerName}`)
				}
				return checkWords(args.slice(inner), cwd, false, depth)
			}
			return undefined
		}

		if (name === "find") {
			const action = args.findIndex((arg) => /^-(exec|execdir|ok|okdir)$/.test(arg.text))
			if (action >= 0) {
				const innerName = path.basename(args[action + 1]?.text ?? "").toLowerCase()
				if (!SAFE.has(innerName)) {
					const firstTest = args.findIndex((arg) => /^[-!(]/.test(arg.text))
					const roots = args.slice(0, firstTest).map((arg) => arg.text)
					for (const root of roots.length ? roots : ["."]) {
						const found = blockedInTree(path.resolve(cwd, root), {})
						if (found) {
							ask(path.relative(cwd, found) || found)
						}
					}
				}
				return checkWords(args.slice(action + 1), cwd, false, depth)
			}
			return undefined
		}

		if (READERS.has(name)) {
			return checkReader(name, args, cwd)
		}
		if (SAFE.has(name) || (name === "git" && SAFE_GIT.has(args[0]?.text ?? ""))) {
			return undefined
		}
		checkOther(name, args, cwd, false)
		return undefined
	}

	const check = (source: string, startDirectory: string, depth: number): string | undefined => {
		if (depth > MAX_DEPTH) {
			ask(source)
			return undefined
		}
		const { segments, nested } = tokenize(source, windows)
		let cwd = startDirectory

		for (const { words: list, inputs, isCall } of segments) {
			for (const input of inputs) {
				if (input.dynamic) {
					ask(input.text)
				} else {
					const blocked = blockedPath(input.text, cwd)
					if (blocked) {
						return blocked
					}
				}
			}
			const blocked = checkWords(list, cwd, isCall, depth)
			if (blocked) {
				return blocked
			}
			const [head, target] = list
			if (/^(cd|pushd|sl|set-location)$/i.test(head?.text ?? "") && target && !target.dynamic) {
				cwd = path.resolve(cwd, target.text)
			}
		}
		for (const inner of nested) {
			const blocked = check(inner, cwd, depth + 1)
			if (blocked) {
				return blocked
			}
		}
		return undefined
	}

	const blocked = check(command, options.cwd, 0)
	if (blocked) {
		return { decision: "block", path: blocked }
	}
	return question === undefined ? { decision: "allow" } : { decision: "ask", path: question }
}
