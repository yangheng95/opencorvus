import { compactTranscriptField, type FoldedDigest, boundedDigest, priorDigestMessage, segmentPrompt, compactionPrompt, type TranscriptRow, renderTranscript } from "./compaction-transcript"
import type { Provider } from "../provider/provider"
import { Message } from "./message"
import { LLM } from "./llm"
import { collectLLMText } from "@/llm/activity"
import type { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { RequestBudget } from "./request-budget"
import { CompactionHandoff } from "./compaction-handoff"
import { isStepCount, type ModelMessage } from "ai"

const FOLDED_DIGEST_MAX_CHARS = 12_000
const COMPACTION_CHUNK_CONCURRENCY = 3

function clampMessageTextContent(msg: ModelMessage, maxChars: number): ModelMessage {
  if (typeof msg.content === "string") {
    return { ...msg, content: compactTranscriptField(msg.content, maxChars) } as ModelMessage
  }
  if (!Array.isArray(msg.content)) return msg
  return {
    ...msg,
    content: msg.content.map((part) =>
      part.type === "text" ? { ...part, text: compactTranscriptField(part.text, maxChars) } : part,
    ),
  } as ModelMessage
}

class CompactionBudgetError extends Error {
  override readonly name = "CompactionBudgetError"
  constructor(readonly maxTokens: number, readonly measured: ReturnType<typeof RequestBudget.estimate>) {
    super(`Minimal compaction checkpoint exceeds ${maxTokens} tokens: ${JSON.stringify(measured)}`)
  }
}

export function clampMessagesToTokenBudget(
  messages: ModelMessage[],
  system: string[],
  maxTokens: number,
  render: { prompt?: (maxChars: number) => string; priorDigest?: FoldedDigest } = {},
): ModelMessage[] {
  const price = (candidate: ModelMessage[]) => RequestBudget.estimate({ messages: candidate, system })
  const initial = price(messages)
  if (!messages.length || initial.totalTokensEst <= maxTokens) return messages
  const rows = messages.slice(render.priorDigest ? 1 : 0, -1)
  const final = messages.at(-1)!
  const project = (n: number, clipRows: boolean) => [
    ...(render.priorDigest ? [priorDigestMessage(render.priorDigest, n)] : []),
    ...(clipRows ? rows.map(row => clampMessageTextContent(row, n)) : rows),
    render.prompt ? compactionPrompt(render.prompt(n)) : clampMessageTextContent(final, n),
  ]

  // Price the serialized checkpoint and every preceding digest together.
  function largestFit(clipRows: boolean) {
    let best: ModelMessage[] | undefined
    let low = 0
    let high = initial.messagePayloadChars
    while (low <= high) {
      const n = Math.floor((low + high) / 2)
      const attempt = project(n, clipRows)
      if (price(attempt).totalTokensEst <= maxTokens) {
        best = attempt
        low = n + 1
      } else high = n - 1
    }
    return best
  }

  // Keep compact rows intact before shortening indivisible oversize content.
  const complete = rows.length && render.prompt ? largestFit(false) : undefined
  const fit = complete ?? largestFit(true)
  if (fit) return fit
  const measured = price(project(0, true))
  throw new CompactionBudgetError(maxTokens, measured)
}

export function missingSummary(sessionID: string, assistantMessageID: string, stage: "fold" | "final") {
  return new Message.CompactionContinuationMissingError({
    sessionID,
    assistantMessageID,
    message: stage === "fold"
      ? "Compaction chunk fold stream completed without summary text"
      : "Compaction provider completed without a final visible continuation summary.",
  })
}

export function summaryError(input: {
  sessionID: string
  assistantMessageID: string
  finish?: string
  sourceTokens?: number
  summaryTokens?: number
}) {
  if (!CompactionHandoff.isComplete(input.finish)) {
    return new Message.CompactionSummaryInvalidError({
      ...input, reason: "incomplete",
      message: `Compaction summary ended with ${input.finish ?? "unknown"}. A complete stop is required.`,
    })
  }
  if (input.summaryTokens !== undefined && input.sourceTokens !== undefined && input.summaryTokens >= input.sourceTokens) {
    return new Message.CompactionSummaryInvalidError({
      ...input, reason: "not_smaller",
      message: `Compaction summary did not reduce the replaced history (${input.summaryTokens} >= ${input.sourceTokens} estimated tokens).`,
    })
  }
}

async function streamChunkFoldSummary(input: {
  assistantMessageID: string
  user: Message.User
  agentID: string
  agent: ReturnType<typeof sessionRuntimeFromNativeAgent>
  abort: AbortSignal
  sessionID: string
  model: Provider.Model
  system: string[]
  messages: ModelMessage[]
}): Promise<string> {
  const summary = await collectLLMText({
    context: {
      sessionID: input.sessionID,
      provider: input.model.providerID,
      model: input.model.id,
    },
    external: input.abort,
    incompleteError: (finish) => summaryError({ sessionID: input.sessionID, assistantMessageID: input.assistantMessageID, finish }),
    start: (run) =>
      LLM.stream({
        activity: { id: run.id, attempt: run.attempt },
        user: input.user,
        agentID: input.agentID,
        agent: input.agent,
        abort: run.signal,
        sessionID: input.sessionID,
        system: input.system,
        systemPrecomposed: true,
        messages: input.messages,
        tools: {},
        model: input.model,
        stopWhen: isStepCount(1),
      }),
  })
  const trimmed = summary.trim()
  if (!trimmed) throw missingSummary(input.sessionID, input.assistantMessageID, "fold")
  return trimmed
}

/**
 * Bounded parallel tree map-reduce for oversized multi-chunk histories.
 * Summarizes independent chronological segments concurrently (up to
 * `COMPACTION_CHUNK_CONCURRENCY`) instead of an O(N) serial telephone-game
 * loop, preserving early-turn requirements while respecting cancellation.
 */
export async function foldCompactionChunksBounded(input: {
  assistantMessageID: string
  chunks: readonly TranscriptRow[][]
  system: string[]
  chunkFoldPrompt: string
  maxTokens: number
  user: Message.User
  agentID: string
  agent: ReturnType<typeof sessionRuntimeFromNativeAgent>
  abort: AbortSignal
  sessionID: string
  model: Provider.Model
}): Promise<FoldedDigest | undefined> {
  if (input.chunks.length === 0) return undefined
  const concurrency = Math.min(COMPACTION_CHUNK_CONCURRENCY, input.chunks.length)
  const summarize = (messages: ModelMessage[], abort: AbortSignal, renderPrompt?: (n: number) => string) =>
    streamChunkFoldSummary({
      ...input, abort, messages: clampMessagesToTokenBudget(messages, input.system, input.maxTokens, { prompt: renderPrompt }),
    })
  const failed = new AbortController()
  const signal = AbortSignal.any([input.abort, failed.signal])

  const perSegmentMaxChars =
    input.chunks.length === 1
      ? FOLDED_DIGEST_MAX_CHARS
      : Math.max(2_400, Math.floor((FOLDED_DIGEST_MAX_CHARS * 2) / input.chunks.length))

  const digests = new Array<FoldedDigest>(input.chunks.length)
  let nextIndex = 0
  const workers = Array.from({ length: concurrency }, async () => {
    while (nextIndex < input.chunks.length) {
      signal.throwIfAborted()
      const idx = nextIndex++
      const rendered = renderTranscript(input.chunks[idx]!, {
        system: input.system,
        promptText: segmentPrompt(input.chunkFoldPrompt, idx, input.chunks.length),
        maxTokens: input.maxTokens,
      })
      digests[idx] = boundedDigest(await summarize(rendered.messages, signal), perSegmentMaxChars)
    }
  })

  try {
    await Promise.all(workers)
  } catch (error) {
    failed.abort(error)
    await Promise.allSettled(workers)
    throw error
  }

  input.abort.throwIfAborted()
  if (digests.length === 1) return digests[0]
  const instruction = [
    "Consolidate these ordered chronological segment digests into one unified continuation digest.",
    "Preserve every requirement, later user correction, identifier, file path, command outcome, and unresolved blocker verbatim.",
  ].join("\n\n")
  const renderGroup = (level: FoldedDigest[], start: number, end: number): FoldedDigest =>
    limit => level.slice(start, end)
      .map((digest, idx) => `[Segment ${start + idx + 1}/${level.length}]\n${digest(limit)}`)
      .join("\n\n")
  const price = (text: string) => RequestBudget.estimate({
    system: input.system, messages: [compactionPrompt(text)],
  }).totalTokensEst
  const combined = renderGroup(digests, 0, digests.length)
  const text = combined()
  if (text.length <= FOLDED_DIGEST_MAX_CHARS * 2 && price(text) <= input.maxTokens) return combined

  // Price adjacent ranges with a useful excerpt from each segment. A pair
  // is the smallest reducing operation. The final clamp prices even that
  // pair at its minimum, and fails explicitly if the envelope cannot fit.
  let level = digests
  while (level.length > 1) {
    const next: FoldedDigest[] = []
    for (let start = 0; start < level.length;) {
      input.abort.throwIfAborted()
      if (start + 1 === level.length) {
        next.push(level[start]!)
        break
      }
      const prompt = (end: number, limit: number) =>
        instruction + "\n\n" + renderGroup(level, start, end)(limit)
      let end = start + 2
      while (end < level.length && price(prompt(end + 1, 128)) <= input.maxTokens) end++
      const render = (limit: number) => prompt(end, limit)
      const summary = await summarize([compactionPrompt(render(FOLDED_DIGEST_MAX_CHARS))], input.abort, render)
      next.push(boundedDigest(summary, FOLDED_DIGEST_MAX_CHARS))
      start = end
    }
    level = next
  }
  return level[0]
}
