import * as esbuild from "esbuild"
import * as fs from "fs"
import * as path from "path"
import { fileURLToPath } from "url"
import process from "node:process"
import * as console from "node:console"

import { copyPaths, copyWasms, copyLocales, setupLocaleWatcher } from "@kit-pilot/build"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

async function removeDirWithRetries(dirPath, retries = 5, retryDelayMs = 200) {
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			await fs.promises.rm(dirPath, { recursive: true, force: true })
			return
		} catch (error) {
			const isRetryable = error?.code === "ENOTEMPTY" || error?.code === "EBUSY" || error?.code === "EPERM"
			const isLastAttempt = attempt === retries

			if (!isRetryable || isLastAttempt) {
				throw error
			}

			await new Promise((resolve) => globalThis.setTimeout(resolve, retryDelayMs * (attempt + 1)))
		}
	}
}

async function main() {
	const name = "extension"
	const production = process.argv.includes("--production")
	const watch = process.argv.includes("--watch")
	const minify = production
	// Dev-only source maps: release VSIXes must not ship maps (download size,
	// source disclosure); runtime symbolication degrades gracefully without them.
	const sourcemap = !production

	/**
	 * @type {import('esbuild').BuildOptions}
	 */
	const buildOptions = {
		bundle: true,
		minify,
		sourcemap,
		logLevel: "silent",
		format: "cjs",
		sourcesContent: false,
		platform: "node",
	}

	const srcDir = __dirname
	const buildDir = __dirname
	const distDir = path.join(buildDir, "dist")

	if (fs.existsSync(distDir)) {
		console.log(`[${name}] Cleaning dist directory: ${distDir}`)
		await removeDirWithRetries(distDir)
	}

	/**
	 * @type {import('esbuild').Plugin[]}
	 */
	const plugins = [
		{
			name: "copyFiles",
			setup(build) {
				build.onEnd(() => {
					copyPaths(
						[
							["../README.md", "README.md"],
							["../CHANGELOG.md", "CHANGELOG.md"],
							["../LICENSE", "LICENSE"],
							["node_modules/vscode-material-icons/generated", "assets/vscode-material-icons"],
							["../webview-ui/audio", "webview-ui/audio"],
						],
						srcDir,
						buildDir,
					)
				})
			},
		},
		{
			name: "copyWasms",
			setup(build) {
				build.onEnd(() => copyWasms(srcDir, distDir))
			},
		},
		{
			name: "copyLocales",
			setup(build) {
				build.onEnd(() => copyLocales(srcDir, distDir))
			},
		},
		{
			name: "esbuild-problem-matcher",
			setup(build) {
				build.onStart(() => console.log("[esbuild-problem-matcher#onStart]"))
				build.onEnd((result) => {
					result.errors.forEach(({ text, location }) => {
						console.error(`✘ [ERROR] ${text}`)
						if (location && location.file) {
							console.error(`    ${location.file}:${location.line}:${location.column}:`)
						}
					})

					console.log("[esbuild-problem-matcher#onEnd]")
				})
			},
		},
	]

	/**
	 * @type {import('esbuild').BuildOptions}
	 */
	const extensionConfig = {
		...buildOptions,
		plugins,
		entryPoints: ["extension.ts"],
		outfile: "dist/extension.js",
		// global-agent must be external because it dynamically patches Node.js http/https modules
		// which breaks when bundled. It needs access to the actual Node.js module instances.
		// undici must be bundled because our VSIX is packaged with `--no-dependencies`.
		external: ["vscode", "esbuild", "global-agent"],
		// Tells `document-parsers-loader.ts` that the parsers are a separate
		// bundle. The check becomes constant, so esbuild drops the import of the
		// source module and the document libraries stay out of this entry.
		define: {
			"process.env.KITPILOT_BUNDLED_PARSERS": '"1"',
			"process.env.KITPILOT_BUNDLED_TIKTOKEN": '"tiktoken.js"',
		},
	}

	/**
	 * The document parsers (`pdf-parse`, `mammoth`, `exceljs`) are large and only
	 * a read of a PDF, DOCX or XLSX file needs them. They get their own bundle,
	 * which `document-parsers-loader.ts` requires on demand.
	 *
	 * @type {import('esbuild').BuildOptions}
	 */
	const documentParsersConfig = {
		...buildOptions,
		entryPoints: ["integrations/misc/document-parsers.ts"],
		outfile: "dist/document-parsers.js",
		external: ["vscode", "esbuild", "global-agent"],
	}

	/**
	 * The token counter has a vocabulary of 2 MB and compiles a WASM file when it
	 * loads. `utils/tiktoken-loader.ts` requires this bundle on demand.
	 *
	 * @type {import('esbuild').BuildOptions}
	 */
	const tiktokenConfig = {
		...buildOptions,
		entryPoints: ["utils/tiktoken.ts"],
		outfile: "dist/tiktoken.js",
	}

	/**
	 * @type {import('esbuild').BuildOptions}
	 */
	const workerConfig = {
		...buildOptions,
		entryPoints: ["workers/countTokens.ts"],
		outdir: "dist/workers",
		define: { "process.env.KITPILOT_BUNDLED_TIKTOKEN": '"../tiktoken.js"' },
	}

	const [extensionCtx, workerCtx, documentParsersCtx, tiktokenCtx] = await Promise.all([
		esbuild.context(extensionConfig),
		esbuild.context(workerConfig),
		esbuild.context(documentParsersConfig),
		esbuild.context(tiktokenConfig),
	])

	if (watch) {
		await Promise.all([extensionCtx.watch(), workerCtx.watch(), documentParsersCtx.watch(), tiktokenCtx.watch()])
		copyLocales(srcDir, distDir)
		setupLocaleWatcher(srcDir, distDir)
	} else {
		await Promise.all([
			extensionCtx.rebuild(),
			workerCtx.rebuild(),
			documentParsersCtx.rebuild(),
			tiktokenCtx.rebuild(),
		])
		await Promise.all([
			extensionCtx.dispose(),
			workerCtx.dispose(),
			documentParsersCtx.dispose(),
			tiktokenCtx.dispose(),
		])
	}
}

main().catch((e) => {
	console.error(e)
	process.exit(1)
})
