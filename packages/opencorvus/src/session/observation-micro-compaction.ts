import { RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY } from "@/capability/reveal-receipt"
import type { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import type { Provider } from "@/provider/provider"
import { Log } from "@/util/log"
import { Token } from "@/util/token"
import { ContextBudget } from "./context-budget"
import { SessionEventLog, type SessionEventRecord } from "./event-log"
import type { Message } from "./message"
import { RequestBudget } from "./request-budget"
import { ToolContextPruning } from "./tool-context-pruning"
import { toolResultControl } from "./tool-result-control"

const log = Log.create({ service: "session.observation-micro-compaction" })

const NON_EPHEMERAL_TOOL_NAMES = new Set<string>([
  "skill",
  "mission_skill",
  "todo",
  "capability_search",
  "question",
  "create_continuous_goal",
  "get_continuous_goal",
  "update_continuous_goal",
  "mission_state",
  "memory",
  "request_orchestrator_decision",
  "wait",
  "panel_complete_mission",
  "panel_block_mission",
])

export namespace SessionObservationMicroCompactor {
  export const CONTROL_KIND = "observation_micro_compaction" as const
  export const TRIGGER_RATIO = 0.68
  export const MIN_PROTECTED_TAIL_USER_TURNS = 2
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
        return inputTokens + RequestBudget.estimateJsonValueTokens(part.state.failure ?? {})
      }
      return inputTokens
    }
    return 0
  }

  function computeProtectedTailStartIndex(input: {
    messages: readonly Message.WithParts[]
    messageTokens: readonly number[]
    preserveTailTokenBudget: number
  }): number {
    let userTurnsProtected = 0
    let protectedTokens = 0
    let index = input.messages.length - 1
    for (; index >= 0; index -= 1) {
      const msg = input.messages[index]!
      const tokens = input.messageTokens[index] ?? 0
      const mustKeepForUserTurns = userTurnsProtected < MIN_PROTECTED_TAIL_USER_TURNS
      const fitsTailTokenBudget = protectedTokens + tokens <= input.preserveTailTokenBudget
      if (!mustKeepForUserTurns && !fitsTailTokenBudget) {
        break
      }
      protectedTokens += tokens
      if (msg.info.role === "user") {
        userTurnsProtected += 1
      }
    }
    return Math.max(0, index + 1)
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
      const protectedTailStart = computeProtectedTailStartIndex({
        messages: input.messages,
        messageTokens,
        preserveTailTokenBudget,
      })

      if (protectedTailStart > 0) {
        const now = Date.now()
        const promptGeneration = input.promptGeneration ?? Identifier.ascending("part")
        const candidateReceipts = new Map<string, ToolContextPruning.Receipt>()
        let candidateCharsSaved = 0
        let lastColdMessageID: string | undefined

        for (let i = 0; i < protectedTailStart; i += 1) {
          const msg = input.messages[i]!
          if (msg.info.role !== "assistant") continue
          for (const part of msg.parts) {
            if (part.type !== "tool") continue
            if (part.state.status !== "completed") continue
            if (part.contextPruning || latchedReceipts.has(part.id)) continue
            if (part.metadata?.origin === "mcp-app") continue
            if (hasProtectedObservationMetadata(part.state.metadata)) continue
            if (!isMicroCompactableObservationTool(part.tool, part.state.input)) continue

            const charsBefore = ToolContextPruning.countCodePoints(part.state.output)
            if (charsBefore <= policy.threshold_chars) continue
            const charsAfter = ToolContextPruning.projectedChars(
              policy,
              charsBefore,
              ToolContextPruning.CURRENT_VERSION,
            )
            if (charsAfter >= charsBefore) continue

            const receipt = ToolContextPruning.Receipt.parse({
              version: ToolContextPruning.CURRENT_VERSION,
              actor: "orchestrator",
              policy,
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
