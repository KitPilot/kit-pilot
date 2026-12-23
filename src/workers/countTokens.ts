import workerpool from "workerpool"

import { Anthropic } from "@anthropic-ai/sdk"

import { loadTiktoken } from "../utils/tiktoken-loader"

import { type CountTokensResult } from "./types"

async function countTokens(content: Anthropic.Messages.ContentBlockParam[]): Promise<CountTokensResult> {
	try {
		const { tiktoken } = await loadTiktoken()
		const count = await tiktoken(content)
		return { success: true, count }
	} catch (error) {
		return {
			success: false,
			error: error instanceof Error ? error.message : "Unknown error",
		}
	}
}

workerpool.worker({ countTokens })
