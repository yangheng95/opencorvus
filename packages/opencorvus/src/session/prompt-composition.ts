import crypto from "node:crypto"
import { asSchema, type Tool as AITool } from "ai"
import { Token } from "@/util/token"

/**
 * Host-side fingerprint of one outgoing Provider request's prompt composition.
 *
 * Written for one question: when a request only partially hits the Provider's
 * prefix cache, *where does the prefix stop*. A twenty-run benchmark batch spent
 * 76% of its uncached input on one Agent whose cache read never grew with its
 * conversation, and nothing in the runtime could say which composed block moved.
 * `context-diagnostics` reported totals — system chars, tool-schema chars,
 * message payload — which cannot distinguish "the prompt got bigger" from "an
 * early block changed and invalidated everything after it".
 *
 * Sizes and digests only, never bodies. AgentTrace deliberately keeps prompt
 * projection ephemeral and reconstructible from durable message facts, and a
 * fingerprint that carried text would put a second copy of every prompt into
 * sealed evidence and widen the credential surface. A digest answers "did this
 * block change" without answering "what did it say".
 *
 * What this does NOT claim: that the first divergent Host block *is* the
 * Provider's cache boundary. Providers cache their own serialisation, and a
 * cache read is a property of one common prefix, not a sum of per-block hits.
 * The fingerprint gives a Host-side hypothesis; the Provider's reported
 * `cache_read` is the measurement that confirms or refutes it.
 */
type PromptBlockFingerprint = {
  /** Composition family, in the order the Host assembles the request. */
  kind: "tools" | "system" | "message"
  /** Position within the family. */
  index: number
  /** Stable human label: `system[2]`, `message[7]:tool`, `tools`. */
  label: string
  chars: number
  tokensEst: number
  /** Truncated; see `digest`. */
  sha256: string
}

export type PromptCompositionFingerprint = {
  blocks: PromptBlockFingerprint[]
  systemBlocks: number
  messageBlocks: number
  toolCount: number
  toolNames: string[]
  totalChars: number
  totalTokensEst: number
  /** Exact final system text after composition and system transforms. It is a
   * digest/size receipt, not a second logical block and is never double-counted
   * in the token estimates above. */
  physicalSystem?: {
    chars: number
    tokensEst: number
    sha256: string
  }
  /** Digest over every block digest in order — one value that changes if any
   *  block changed or the block order changed. */
  compositionSha256: string
}

type PromptCompositionDivergence = {
  /** `false` when there is no previous request for this session yet. */
  comparable: boolean
  /** Label of the first block that differs, or null when nothing before the
   *  new tail changed. */
  firstDivergentLabel: string | null
  /** Index into `blocks`, or the length of the shorter composition when one is
   *  simply a prefix of the other. */
  firstDivergentIndex: number
  /** Blocks that matched, and their cumulative size. This is the Host-side
   *  candidate for what the Provider could have served from cache. */
  stablePrefixBlocks: number
  stablePrefixChars: number
  stablePrefixTokensEst: number
  /** Everything from the divergence onward. */
  divergentChars: number
  divergentTokensEst: number
  /** True when only trailing blocks were appended — the shape a healthy
   *  growing conversation has. */
  appendOnly: boolean
}

/**
 * 16 hex characters, not 64.
 *
 * The digest answers one yes/no question — did this block change since the last
 * request — over at most a few hundred blocks per Session. 64 bits is far past
 * sufficient for that, and the full digest would roughly double the size of an
 * evidence stream that already carries one entry per block per Provider call.
 */
function digest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16)
}

/**
 * Serialise one model message for digest purposes only.
 *
 * Key order is whatever the composing code produced. That is acceptable here
 * because both sides of every comparison come from the same composer in the
 * same process; a spurious digest difference would show up as a divergence at a
 * block whose size did not change, which is itself readable in the evidence.
 */
function messageText(message: unknown): string {
  try {
    return JSON.stringify(message) ?? ""
  } catch {
    return ""
  }
}

function messageRole(message: unknown): string {
  const role = (message as { role?: unknown } | undefined)?.role
  return typeof role === "string" ? role : "unknown"
}

export function fingerprintPromptComposition(input: {
  system: readonly string[]
  systemLabels?: readonly string[]
  physicalSystemText?: string
  messages: readonly unknown[]
  /** Already-normalised tool payload text, one entry per Tool, in request
   *  order. The caller owns schema normalisation; this module never re-runs it. */
  toolPayloads: ReadonlyArray<{ name: string; text: string }>
}): PromptCompositionFingerprint {
  if (input.systemLabels && input.systemLabels.length !== input.system.length) {
    throw new Error(
      `Prompt system label count ${input.systemLabels.length} does not match part count ${input.system.length}`,
    )
  }
  const blocks: PromptBlockFingerprint[] = []
  const push = (kind: PromptBlockFingerprint["kind"], index: number, label: string, text: string) => {
    blocks.push({ kind, index, label, chars: text.length, tokensEst: Token.estimate(text), sha256: digest(text) })
  }

  // Tools lead, then system, then messages.
  //
  // Tool definitions are one block: they are composed together and change
  // together. They come first because that is where a change to them costs —
  // Anthropic documents its cache hierarchy as tools, then system, then
  // messages, and on OpenAI a changed tool table likewise invalidates the
  // request's cached prefix. Ordering them last would additionally make
  // ordinary append-only growth read as a divergence, because every appended
  // message would shift the Tool block's position.
  const toolText = input.toolPayloads.map((item) => [item.name, item.text].join("\n")).join("\n")
  push("tools", 0, "tools", toolText)
  input.system.forEach((text, index) =>
    push("system", index, input.systemLabels?.[index] ?? `system[${index}]`, text ?? ""),
  )
  input.messages.forEach((message, index) =>
    push("message", index, `message[${index}]:${messageRole(message)}`, messageText(message)),
  )

  const physicalSystem =
    input.physicalSystemText === undefined
      ? undefined
      : {
          chars: input.physicalSystemText.length,
          tokensEst: Token.estimate(input.physicalSystemText),
          sha256: digest(input.physicalSystemText),
        }
  return {
    blocks,
    systemBlocks: input.system.length,
    messageBlocks: input.messages.length,
    toolCount: input.toolPayloads.length,
    toolNames: input.toolPayloads.map((item) => item.name),
    totalChars: blocks.reduce((sum, block) => sum + block.chars, 0),
    totalTokensEst: blocks.reduce((sum, block) => sum + block.tokensEst, 0),
    ...(physicalSystem ? { physicalSystem } : {}),
    compositionSha256: digest(
      [physicalSystem?.sha256 ?? "", ...blocks.map((block) => [block.label, block.sha256].join(" "))].join("|"),
    ),
  }
}

export function comparePromptComposition(
  previous: PromptCompositionFingerprint | undefined,
  current: PromptCompositionFingerprint,
): PromptCompositionDivergence {
  const totals = (from: number) => {
    let chars = 0
    let tokensEst = 0
    for (let index = from; index < current.blocks.length; index += 1) {
      chars += current.blocks[index]!.chars
      tokensEst += current.blocks[index]!.tokensEst
    }
    return { chars, tokensEst }
  }
  if (!previous) {
    const all = totals(0)
    return {
      comparable: false,
      firstDivergentLabel: current.blocks[0]?.label ?? null,
      firstDivergentIndex: 0,
      stablePrefixBlocks: 0,
      stablePrefixChars: 0,
      stablePrefixTokensEst: 0,
      divergentChars: all.chars,
      divergentTokensEst: all.tokensEst,
      appendOnly: false,
    }
  }
  const limit = Math.min(previous.blocks.length, current.blocks.length)
  let matched = 0
  let stableChars = 0
  let stableTokensEst = 0
  while (matched < limit) {
    const left = previous.blocks[matched]!
    const right = current.blocks[matched]!
    if (left.label !== right.label || left.sha256 !== right.sha256) break
    stableChars += right.chars
    stableTokensEst += right.tokensEst
    matched += 1
  }
  const rest = totals(matched)
  const identicalPrefix = matched === previous.blocks.length
  return {
    comparable: true,
    firstDivergentLabel: matched < current.blocks.length ? current.blocks[matched]!.label : null,
    firstDivergentIndex: matched,
    stablePrefixBlocks: matched,
    stablePrefixChars: stableChars,
    stablePrefixTokensEst: stableTokensEst,
    divergentChars: rest.chars,
    divergentTokensEst: rest.tokensEst,
    // A conversation that only appended keeps every earlier block byte-identical.
    // Anything else means an already-sent block was rewritten, which is the
    // condition that costs the whole tail its cache.
    appendOnly: identicalPrefix && current.blocks.length >= previous.blocks.length,
  }
}

/**
 * Per-Tool payload text in request order.
 *
 * Mirrors `RequestBudget.estimateToolPayload`: name plus description plus the
 * normalised JSON Schema, which is what the Provider actually receives.
 * Stringifying the raw `inputSchema` wrapper instead would walk a Zod object's
 * internal `_def` graph and produce sizes unrelated to the outgoing request.
 * The schema is only unwrapped here, never re-normalised.
 */
export function toolPayloadTexts(tools: Record<string, AITool>): Array<{ name: string; text: string }> {
  return Object.entries(tools).map(([name, item]) => {
    const description =
      typeof (item as { description?: unknown }).description === "string"
        ? (item as { description: string }).description
        : ""
    let schemaText = ""
    const inputSchema = (item as { inputSchema?: unknown }).inputSchema
    if (inputSchema !== undefined && inputSchema !== null) {
      try {
        schemaText = JSON.stringify(asSchema(inputSchema as never).jsonSchema ?? {})
      } catch {
        schemaText = ""
      }
    }
    return { name, text: [description, schemaText].join("") }
  })
}

export interface PromptCompositionUsageSample {
  readonly inputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

export interface PromptCompositionSeriesSample {
  readonly fingerprint: PromptCompositionFingerprint
  readonly usage?: PromptCompositionUsageSample
}

export interface PromptCompositionTransition {
  readonly index: number
  readonly firstDivergentLabel: string | null
  readonly firstDivergentKind: PromptBlockFingerprint["kind"] | null
  readonly appendOnly: boolean
  readonly addedToolNames: readonly string[]
  readonly removedToolNames: readonly string[]
  readonly invalidatedPrefixTokensEst: number
  readonly observedCacheHitRatePct: number | null
  readonly observedCacheLossTokens: number | null
}

export interface PromptCompositionSeriesReport {
  readonly comparableTransitions: number
  readonly appendOnlyTransitions: number
  readonly toolTableDivergences: number
  readonly systemDivergences: number
  readonly messagePrefixDivergences: number
  readonly estimatedToolTableLostPrefixTokens: number
  readonly observedToolTableCacheLossTokens: number
  readonly transitions: readonly PromptCompositionTransition[]
}

/**
 * Aggregate consecutive `PromptCompositionFingerprint` snapshots (optionally paired
 * with Provider token usage) to quantify Byte-0 `tools` table mutations (e.g.
 * `capability_search` reveals) separately from `system` or `message` prefix drift.
 */
export function analyzePromptCompositionSeries(
  samples: readonly PromptCompositionSeriesSample[],
): PromptCompositionSeriesReport {
  const transitions: PromptCompositionTransition[] = []
  let appendOnlyTransitions = 0
  let toolTableDivergences = 0
  let systemDivergences = 0
  let messagePrefixDivergences = 0
  let estimatedToolTableLostPrefixTokens = 0
  let observedToolTableCacheLossTokens = 0

  const promptTokensOf = (usage: PromptCompositionUsageSample | undefined) =>
    usage ? usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens : 0

  for (let index = 1; index < samples.length; index += 1) {
    const prev = samples[index - 1]!
    const curr = samples[index]!
    const divergence = comparePromptComposition(prev.fingerprint, curr.fingerprint)
    const firstBlock =
      divergence.firstDivergentIndex < curr.fingerprint.blocks.length
        ? curr.fingerprint.blocks[divergence.firstDivergentIndex]
        : divergence.firstDivergentIndex < prev.fingerprint.blocks.length
          ? prev.fingerprint.blocks[divergence.firstDivergentIndex]
          : undefined
    const firstDivergentKind = firstBlock?.kind ?? null
    const prevTools = new Set(prev.fingerprint.toolNames)
    const currTools = new Set(curr.fingerprint.toolNames)
    const addedToolNames = curr.fingerprint.toolNames.filter((name) => !prevTools.has(name))
    const removedToolNames = prev.fingerprint.toolNames.filter((name) => !currTools.has(name))
    const invalidatedPrefixTokensEst = divergence.appendOnly
      ? 0
      : Math.max(0, prev.fingerprint.totalTokensEst - divergence.stablePrefixTokensEst)

    const prevPromptTokens = promptTokensOf(prev.usage)
    const currPromptTokens = promptTokensOf(curr.usage)
    const hasObservedCache =
      curr.usage !== undefined &&
      currPromptTokens > 0 &&
      (curr.usage.cacheReadTokens > 0 ||
        curr.usage.cacheWriteTokens > 0 ||
        (prev.usage !== undefined && (prev.usage.cacheReadTokens > 0 || prev.usage.cacheWriteTokens > 0)))
    const observedCacheHitRatePct =
      hasObservedCache && curr.usage
        ? Number(((curr.usage.cacheReadTokens / currPromptTokens) * 100).toFixed(2))
        : null
    const observedCacheLossTokens =
      hasObservedCache && curr.usage && prevPromptTokens > 0
        ? Math.max(0, prevPromptTokens - curr.usage.cacheReadTokens)
        : null

    if (divergence.appendOnly) {
      appendOnlyTransitions += 1
    } else if (firstDivergentKind === "tools") {
      toolTableDivergences += 1
      estimatedToolTableLostPrefixTokens += invalidatedPrefixTokensEst
      if (observedCacheLossTokens !== null) {
        observedToolTableCacheLossTokens += observedCacheLossTokens
      }
    } else if (firstDivergentKind === "system") {
      systemDivergences += 1
    } else if (firstDivergentKind === "message") {
      messagePrefixDivergences += 1
    }

    transitions.push({
      index,
      firstDivergentLabel: divergence.firstDivergentLabel,
      firstDivergentKind,
      appendOnly: divergence.appendOnly,
      addedToolNames,
      removedToolNames,
      invalidatedPrefixTokensEst,
      observedCacheHitRatePct,
      observedCacheLossTokens,
    })
  }

  return {
    comparableTransitions: transitions.length,
    appendOnlyTransitions,
    toolTableDivergences,
    systemDivergences,
    messagePrefixDivergences,
    estimatedToolTableLostPrefixTokens,
    observedToolTableCacheLossTokens,
    transitions,
  }
}
