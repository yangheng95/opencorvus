import { RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY } from "@/capability/reveal-receipt"
import type { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import type { Provider } from "@/provider/provider"
import { MANIFEST_MICRO_COMPACTION_PROTECTED_BUILTINS } from "@/tool/tool-manifest"
import { Log } from "@/util/log"
import { Token } from "@/util/token"
import { ContextBudget } from "./context-budget"
import { SessionEventLog, type SessionEventRecord } from "./event-log"
import { InstructionPrompt } from "./instruction"
import type { Message } from "./message"
import { RequestBudget } from "./request-budget"
import { toolFailureModelText } from "./tool-failure-cause"
import { ToolContextPruning } from "./tool-context-pruning"
import { toolResultControl } from "./tool-result-control"

const log = Log.create({ service: "session.observation-micro-compaction" })

const NON_EPHEMERAL_TOOL_NAMES: ReadonlySet<string> = MANIFEST_MICRO_COMPACTION_PROTECTED_BUILTINS

export namespace SessionObservationMicroCompactor {
  export const CONTROL_KIND = "observation_micro_compaction" as const
  export const TRIGGER_RATIO = 0.68
  export const MIN_PROTECTED_TAIL_STEPS = 1
  export const MIN_BATCH_SAVINGS_CHARS = 6_000

  export const DEFAULT_POLICY: ToolContextPruning.Policy = ToolContextPruning.Policy.parse({
    threshold_chars: 4_000,
    head_chars: 1_200,
    tail_chars: 800,
  })

  export interface MicroCompactionResult {
    readonly messages: Message.WithParts[]
    readonly newlyMaskedCount: number
    readonly totalMaskedCount: number
    readonly charsSavedThisBatch: number
    readonly cutoffMessageID?: string
    /**
     * When `deferCommit: true` is passed and a new batch is latched, invokes the
     * durable `SessionEventLog.append` commit once the turn is admitted.
     */
    readonly commit?: () => void
  }

  /**
   * Determine whether a completed tool observation can be micro-compacted when
   * cold (outside the protected recent tail). Decoupled from Git-snapshot
   * read-only classification so large ephemeral `bash`, `process`, MCP,
   * `run_script`, file-mutation, and browser/computer outputs are folded while
   * instruction, planning, capability-discovery, and control-plane tools stay
   * intact.
   */
  export function isMicroCompactableObservationTool(toolName: string, _args?: unknown): boolean {
    const normalized = toolName.trim()
    if (!normalized) return false
    return !NON_EPHEMERAL_TOOL_NAMES.has(normalized)
  }

  function hasProtectedObservationMetadata(metadata: Record<string, unknown> | undefined): boolean {
    if (!metadata) return false
    if (metadata[RUNTIME_CONTEXT_METADATA_KEY] !== undefined) return true
    if (metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] !== undefined) return true
    if (toolResultControl(metadata) !== undefined) return true
    return false
  }

  export function loadLatchedReceiptsFromEvents(
    events: readonly SessionEventRecord[],
  ): Map<string, ToolContextPruning.Receipt> {
    let lastCompactionSeq = 0
    for (const event of events) {
      if (event.kind === "compaction_checkpoint" && event.seq > lastCompactionSeq) {
        lastCompactionSeq = event.seq
      }
    }
    const receipts = new Map<string, ToolContextPruning.Receipt>()
    for (const event of events) {
      if (event.kind !== "session_control" || event.seq <= lastCompactionSeq) continue
      if (event.payload.control_kind !== CONTROL_KIND) continue
      const rawReceipts = event.payload.receipts
      if (!rawReceipts || typeof rawReceipts !== "object" || Array.isArray(rawReceipts)) continue
      for (const [partID, candidate] of Object.entries(rawReceipts as Record<string, unknown>)) {
        const parsed = ToolContextPruning.Receipt.safeParse(candidate)
        if (parsed.success) {
          receipts.set(partID, parsed.data)
        }
      }
    }
    return receipts
  }

  export function loadLatchedReceipts(sessionID: string): Map<string, ToolContextPruning.Receipt> {
    const events = SessionEventLog.listAfterLatestKind(sessionID, {
      checkpointKind: "compaction_checkpoint",
      kinds: ["session_control"],
    })
    return loadLatchedReceiptsFromEvents(events)
  }

  /**
   * Projects already-latched micro-compaction receipts onto `messages` without
   * evaluating budgets or appending new events. Returns `messages` untouched
   * when no receipts match.
   */
  export function projectLatchedReceipts(
    sessionID: string,
    messages: Message.WithParts[],
    preloaded?: ReadonlyMap<string, ToolContextPruning.Receipt>,
  ): Message.WithParts[] {
    if (messages.length === 0) return messages
    const receipts = preloaded ?? loadLatchedReceipts(sessionID)
    if (receipts.size === 0) return messages

    let mutatedAnyMessage = false
    const nextMessages = messages.map((msg) => {
      let mutatedParts = false
      const nextParts = msg.parts.map((part) => {
        if (part.type !== "tool" || part.contextPruning) return part
        const receipt = receipts.get(part.id)
        if (!receipt) return part
        mutatedParts = true
        return {
          ...part,
          contextPruning: receipt,
        }
      })
      if (!mutatedParts) return msg
      mutatedAnyMessage = true
      return {
        ...msg,
        parts: nextParts,
      }
    })
    return mutatedAnyMessage ? nextMessages : messages
  }

  function estimatePartTokens(
    part: Message.Part,
    latchedReceipts: ReadonlyMap<string, ToolContextPruning.Receipt>,
  ): number {
    if (part.type === "text" || part.type === "reasoning") {
      return Token.estimate(part.text)
    }
    if (part.type === "file") {
      return RequestBudget.estimateMediaPartTokens(part as unknown as Record<string, unknown>)
    }
    if (part.type === "tool") {
      const inputTokens = RequestBudget.estimateJsonValueTokens(part.state.input ?? {})
      if (part.state.status === "completed") {
        const receipt = part.contextPruning ?? latchedReceipts.get(part.id)
        if (receipt) {
          return inputTokens + Token.estimateCharacters(receipt.charsAfter)
        }
        return inputTokens + Token.estimate(part.state.output)
      }
      if (part.state.status === "error") {
        return inputTokens + Token.estimate(toolFailureModelText(part.tool, part.state))
      }
      return inputTokens
    }
    return 0
  }

  type TailUnit = {
    readonly partIDs: readonly string[]
    readonly tokens: number
  }

  function buildTailUnits(
    messages: readonly Message.WithParts[],
    latchedReceipts: ReadonlyMap<string, ToolContextPruning.Receipt>,
  ): TailUnit[] {
    const units: TailUnit[] = []
    for (const msg of messages) {
      if (msg.info.role !== "assistant") {
        let tokens = 0
        const partIDs: string[] = []
        for (const part of msg.parts) {
          partIDs.push(part.id)
          tokens += estimatePartTokens(part, latchedReceipts)
        }
        units.push({ partIDs, tokens })
        continue
      }

      const hasStepBoundaries = msg.parts.some((part) => part.type === "step-start")
      if (hasStepBoundaries) {
        let currentIDs: string[] = []
        let currentTokens = 0
        const flush = () => {
          if (currentIDs.length === 0) return
          units.push({ partIDs: currentIDs, tokens: currentTokens })
          currentIDs = []
          currentTokens = 0
        }
        for (const part of msg.parts) {
          if (part.type === "step-start" && currentIDs.length > 0) {
            flush()
          }
          currentIDs.push(part.id)
          currentTokens += estimatePartTokens(part, latchedReceipts)
        }
        flush()
        continue
      }

      // Long-lived or multi-tool assistant messages without explicit `step-start`
      // markers segment on each completed tool observation so cold earlier tool
      // calls inside a single-turn autonomous coding loop can still be compacted
      // while preserving the most recent tool observation(s).
      let currentIDs: string[] = []
      let currentTokens = 0
      const flush = () => {
        if (currentIDs.length === 0) return
        units.push({ partIDs: currentIDs, tokens: currentTokens })
        currentIDs = []
        currentTokens = 0
      }
      for (const part of msg.parts) {
        if (part.type === "tool" && part.state.status === "completed") {
          flush()
          units.push({
            partIDs: [part.id],
            tokens: estimatePartTokens(part, latchedReceipts),
          })
          continue
        }
        currentIDs.push(part.id)
        currentTokens += estimatePartTokens(part, latchedReceipts)
      }
      flush()
    }
    return units
  }

  function computeProtectedTailPartIDs(input: {
    messages: readonly Message.WithParts[]
    latchedReceipts: ReadonlyMap<string, ToolContextPruning.Receipt>
    preserveTailTokenBudget: number
  }): Set<string> {
    const units = buildTailUnits(input.messages, input.latchedReceipts)
    const protectedPartIDs = new Set<string>()
    let protectedUnits = 0
    let protectedTokens = 0
    for (let index = units.length - 1; index >= 0; index -= 1) {
      const unit = units[index]!
      const mustKeepForMinSteps = protectedUnits < MIN_PROTECTED_TAIL_STEPS
      const fitsTailTokenBudget = protectedTokens + unit.tokens <= input.preserveTailTokenBudget
      if (!mustKeepForMinSteps && !fitsTailTokenBudget) {
        break
      }
      protectedUnits += 1
      protectedTokens += unit.tokens
      for (const partID of unit.partIDs) {
        protectedPartIDs.add(partID)
      }
    }
    return protectedPartIDs
  }

  /**
   * Prefix-cache-safe watermark-latched observation micro-compaction.
   *
   * 1. Replays all previously latched `ToolContextPruning.Receipt` facts from
   *    `SessionEventLog` identically across steps, turns, and restarts so
   *    historical prefix bytes never drift.
   * 2. Only when active prompt tokens cross `TRIGGER_RATIO` (68% of usable
   *    context budget) AND cold observation outputs before the protected tail
   *    yield at least `MIN_BATCH_SAVINGS_CHARS` does it latch one new batch
   *    cutoff event into `SessionEventLog`.
   */
  export function applyToMessages(input: {
    sessionID: string
    messages: Message.WithParts[]
    model: Provider.Model
    config: Config.Info
    systemTokens?: number
    promptGeneration?: string
    policy?: ToolContextPruning.Policy
    /**
     * When true, computes the projected messages in memory without immediately
     * appending to `SessionEventLog`; the caller invokes `result.commit?.()`
     * once the provider turn is admitted (preventing phantom events on pre-admission defer/abort).
     */
    deferCommit?: boolean
  }): MicroCompactionResult {
    const policy = input.policy ? ToolContextPruning.Policy.parse(input.policy) : DEFAULT_POLICY
    const latchedReceipts = loadLatchedReceipts(input.sessionID)
    if (input.messages.length === 0) {
      return {
        messages: input.messages,
        newlyMaskedCount: 0,
        totalMaskedCount: 0,
        charsSavedThisBatch: 0,
      }
    }

    const usableBudget = ContextBudget.usable({
      config: input.config,
      model: input.model,
    })

    if (input.config.compaction?.auto === false || usableBudget <= 0) {
      const projected = projectLatchedReceipts(input.sessionID, input.messages, latchedReceipts)
      return {
        messages: projected,
        newlyMaskedCount: 0,
        totalMaskedCount: latchedReceipts.size,
        charsSavedThisBatch: 0,
      }
    }

    const messageTokens = input.messages.map((msg) =>
      msg.parts.reduce((sum, part) => sum + estimatePartTokens(part, latchedReceipts), 0),
    )
    const totalEstimatedTokens =
      (input.systemTokens ?? 0) + messageTokens.reduce((sum, count) => sum + count, 0)
    const triggerTokens = Math.floor(usableBudget * TRIGGER_RATIO)

    let newlyMaskedCount = 0
    let charsSavedThisBatch = 0
    let cutoffMessageID: string | undefined
    let pendingCommit: (() => void) | undefined

    if (totalEstimatedTokens >= triggerTokens) {
      const preserveRecentTokens = ContextBudget.preserveRecent({
        config: input.config,
        model: input.model,
      })
      const preserveTailTokenBudget = Math.min(
        preserveRecentTokens,
        Math.floor(triggerTokens * 0.35),
      )
      const protectedTailPartIDs = computeProtectedTailPartIDs({
        messages: input.messages,
        latchedReceipts,
        preserveTailTokenBudget,
      })

      const now = Date.now()
      const promptGeneration = input.promptGeneration ?? Identifier.ascending("part")
      const candidateReceipts = new Map<string, ToolContextPruning.Receipt>()
      let candidateCharsSaved = 0
      let lastColdMessageID: string | undefined

      for (const msg of input.messages) {
        if (msg.info.role !== "assistant") continue
        for (const part of msg.parts) {
          if (protectedTailPartIDs.has(part.id)) continue
          if (part.type !== "tool") continue
          if (part.state.status !== "completed") continue
          if (part.contextPruning || latchedReceipts.has(part.id)) continue
          if (part.metadata?.origin === "mcp-app") continue
          if (hasProtectedObservationMetadata(part.state.metadata)) continue
          if (!isMicroCompactableObservationTool(part.tool, part.state.input)) continue

          const charsBefore = ToolContextPruning.countCodePoints(part.state.output)
          if (charsBefore <= policy.threshold_chars) continue
          // Keep the producer's entire instruction segment. The receipt's
          // normal policy is sufficient to replay the same split after restart.
          const start = part.state.metadata?.instructionStart
          const suffix = InstructionPrompt.carriesFileInstructions(part.tool) && typeof start === "number"
            ? ToolContextPruning.countCodePoints(part.state.output.slice(start))
            : 0
          const observationPolicy = suffix
            ? { ...policy, threshold_chars: policy.threshold_chars + suffix, tail_chars: policy.tail_chars + suffix }
            : policy
          if (charsBefore <= observationPolicy.threshold_chars) continue
          const charsAfter = ToolContextPruning.projectedChars(
            observationPolicy,
            charsBefore,
            ToolContextPruning.CURRENT_VERSION,
          )
          if (charsAfter >= charsBefore) continue

          const receipt = ToolContextPruning.Receipt.parse({
            version: ToolContextPruning.CURRENT_VERSION,
            actor: "orchestrator",
            policy: observationPolicy,
            providerID: input.model.providerID,
            modelID: input.model.id,
            charsBefore,
            charsAfter,
            timeCreated: now,
            sourceMessageID: msg.info.id,
            promptGeneration,
          })
          candidateReceipts.set(part.id, receipt)
          candidateCharsSaved += charsBefore - charsAfter
          lastColdMessageID = msg.info.id
        }
      }

      if (candidateReceipts.size > 0 && candidateCharsSaved >= MIN_BATCH_SAVINGS_CHARS && lastColdMessageID) {
        const committedCutoffID = lastColdMessageID
        cutoffMessageID = committedCutoffID
        newlyMaskedCount = candidateReceipts.size
        charsSavedThisBatch = candidateCharsSaved
        const serializedReceipts = Object.fromEntries(candidateReceipts)
        let committed = false
        const commitBatch = () => {
          if (committed) return
          committed = true
          SessionEventLog.append({
            sessionID: input.sessionID,
            kind: "session_control",
            refID: committedCutoffID,
            payload: {
              control_kind: CONTROL_KIND,
              cutoff_message_id: committedCutoffID,
              prompt_generation: promptGeneration,
              part_count: newlyMaskedCount,
              chars_saved: charsSavedThisBatch,
              estimated_tokens_before: totalEstimatedTokens,
              trigger_tokens: triggerTokens,
              usable_budget_tokens: usableBudget,
              policy,
              receipts: serializedReceipts,
            },
            timeCreated: now,
          })
          log.info("latched observation micro-compaction watermark", {
            sessionID: input.sessionID,
            cutoffMessageID: committedCutoffID,
            newlyMaskedCount,
            charsSavedThisBatch,
            totalEstimatedTokens,
            triggerTokens,
          })
        }
        for (const [partID, receipt] of candidateReceipts) {
          latchedReceipts.set(partID, receipt)
        }
        if (input.deferCommit) {
          pendingCommit = commitBatch
        } else {
          commitBatch()
        }
      }
    }

    const projected = projectLatchedReceipts(input.sessionID, input.messages, latchedReceipts)
    return {
      messages: projected,
      newlyMaskedCount,
      totalMaskedCount: latchedReceipts.size,
      charsSavedThisBatch,
      ...(cutoffMessageID ? { cutoffMessageID } : {}),
      ...(pendingCommit ? { commit: pendingCommit } : {}),
    }
  }
}
