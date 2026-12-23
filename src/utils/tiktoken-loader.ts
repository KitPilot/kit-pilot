import { createRequire } from "module"
import * as path from "path"

import type * as TiktokenModule from "./tiktoken"

type TokenCounter = typeof TiktokenModule

let cached: Promise<TokenCounter> | undefined

/**
 * Loads the token counter on demand.
 *
 * `tiktoken` has a vocabulary of approximately 2 MB, and it compiles a WASM file
 * when it loads. Only a task needs it. In a packaged build, `esbuild.mjs` writes
 * it to `dist/tiktoken.js`, and the extension and the worker share that file.
 *
 * Do not import `./tiktoken` directly from code that the extension loads at
 * activation, because a direct import puts it back into the activation bundle.
 * See `integrations/misc/document-parsers-loader.ts` for the same pattern.
 */
export function loadTiktoken(): Promise<TokenCounter> {
	if (!cached) {
		cached = importTiktoken()
	}
	return cached
}

async function importTiktoken(): Promise<TokenCounter> {
	if (process.env.KITPILOT_BUNDLED_TIKTOKEN) {
		// The value is the path of the bundle, relative to the file that runs.
		const requireSibling = createRequire(__filename)
		return requireSibling(path.join(__dirname, process.env.KITPILOT_BUNDLED_TIKTOKEN)) as TokenCounter
	}

	// A variable specifier keeps esbuild from following the import.
	const sourceModule = "./tiktoken"
	return (await import(/* @vite-ignore */ sourceModule)) as TokenCounter
}
