import { randomUUID } from "node:crypto"
import { visibleMentionDirectiveRanges } from "@opencorvus-ai/transport-protocol"
import { isOriginalUserMessage, isUserTextPart } from "@opencorvus-ai/util/conversation-history"
import z from "zod"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { EffectiveConfig } from "@/config/effective"
import { inheritedContinuousGoal } from "@/continuous-goal/store"
import { Identifier } from "@/id/id"
import { collectLLMText, NonReplayableLLMActivityPolicy } from "@/llm/activity"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { PermissionAuthority } from "@/permission/authority"
import { createInstanceState } from "@/project/instance-state"
import { Provider } from "@/provider/provider"
import { Question } from "@/question"
import { InteractiveArtifactTable } from "@/session/session.sql"
import { Database, inArray } from "@/storage/db"
import { awaitWithAbort } from "@/util/abort"
import { Token } from "@/util/token"
import { Session } from "./index"
import { isCompletedReplyToUserMessage } from "./completed-reply"
import { ContextBudget } from "./context-budget"
import { SessionInbox } from "./inbox"
import { resolveSessionActivityStatus } from "./lifecycle"
import { LLM } from "./llm"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { isHostRuntimeContextPart } from "./runtime-context-part"
import { readSessionTerminalReceipt } from "./terminal-receipt"

export const PredictionRequest = z.object({
  inputMessageID: Identifier.schema("message"),
  assistantMessageID: Identifier.schema("message"),
  trigger: z.enum(["live", "catch_up"]),
}).strict()

const suggestion = z.string().trim().min(1).max(160).nullable()
const output = z.object({ suggestion }).strict()
export const PredictionResponse = PredictionRequest.omit({ trigger: true }).extend({
  suggestion,
  promptVersion: z.string(),
}).meta({ ref: "ComposerPrediction" })

type Request = z.infer<typeof PredictionRequest>
const promptVersion = "v6"

export function parsePrediction(text: string): string | null {
  const value = output.parse(JSON.parse(text)).suggestion
  if (value === null) return null
  if (/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value) ||
    !/[^\p{Cf}\s]/u.test(value) ||
    value.startsWith("/") || visibleMentionDirectiveRanges(value).length || sanitizeMemoryText(value) !== value) {
    throw new Error("Invalid prediction text")
  }
  return value
}

type InteractiveArtifactEvidenceSummary = Readonly<{
  renderer: string
  title?: string
}>

function loadInteractiveArtifactSummaries(
  history: Message.WithParts[],
): Map<string, InteractiveArtifactEvidenceSummary> {
  const ids = [
    ...new Set(
      history.flatMap((entry) =>
        entry.parts.flatMap((part) => (part.type === "interactive-artifact" ? [part.artifactID] : [])),
      ),
    ),
  ]
  const out = new Map<string, InteractiveArtifactEvidenceSummary>()
  if (ids.length === 0) return out
  const rows = Database.use((db) =>
    db
      .select({ id: InteractiveArtifactTable.id, payload: InteractiveArtifactTable.payload })
      .from(InteractiveArtifactTable)
      .where(inArray(InteractiveArtifactTable.id, ids))
      .all(),
  )
  for (const row of rows) {
    const payload = row.payload as { renderer?: unknown; title?: unknown } | undefined
    const renderer = typeof payload?.renderer === "string" && payload.renderer.trim() ? payload.renderer.trim() : "artifact"
    const title = typeof payload?.title === "string" && payload.title.trim() ? payload.title.trim() : undefined
    out.set(row.id, { renderer, title })
  }
  return out
}

function formatInteractiveArtifactSummary(
  artifactID: string,
  artifacts?: ReadonlyMap<string, InteractiveArtifactEvidenceSummary>,
): string {
  const info = artifacts?.get(artifactID)
  if (!info) return `[Published interactive artifact: ${artifactID}]`
  return info.title
    ? `[Published interactive artifact (${info.renderer}): ${info.title}]`
    : `[Published interactive artifact (${info.renderer})]`
}

/** Only authored content, published interactive artifacts, and final answers, in original order. Never replay tools or injected context. */
export function predictionEvidence(
  history: Message.WithParts[],
  budget: number,
  artifacts?: ReadonlyMap<string, InteractiveArtifactEvidenceSummary>,
): string | undefined {
  const latest = history.at(-1)?.info
  if (!latest || latest.role !== "assistant") return
  const required = new Set([...Message.acceptedInputMessageIDs(latest), latest.id])
  const entries: string[] = []
  for (let i = history.length - 1; i >= 0; i--) {
    const { info, parts } = history[i]!
    const artifactOnlyStep =
      info.role === "assistant" && !info.summary && !info.error && Boolean(info.time.completed) && info.finish === "tool-calls"
    if (info.role === "user") {
      if (info.author !== "user" || info.pendingDelivery) continue
    } else if (info.summary || info.error || !info.time.completed || (info.finish !== "stop" && !artifactOnlyStep)) {
      continue
    }
    const body = parts.flatMap((part) => {
      if (part.type === "interactive-artifact") return [formatInteractiveArtifactSummary(part.artifactID, artifacts)]
      if (artifactOnlyStep) return []
      if (part.type === "file" && part.filename) return [part.filename]
      if (part.type !== "text" || isHostRuntimeContextPart(part) || part.kind === "context" ||
          part.kind === "control" || part.source === "system" || (info.role === "user" && !isUserTextPart(part))) return []
      return [part.text]
    }).join("\n")
    const text = sanitizeMemoryText(body).trim()
    if (!text) continue
    const row = JSON.stringify({ role: info.role, text, ...(info.copySources ? { copied: true } : {}) })
    const cost = Token.estimate(row) + 1
    if (cost > budget) {
      if (required.has(info.id)) return
      break
    }
    budget -= cost
    entries.push(row)
    required.delete(info.id)
  }
  if (required.size) return
  return "[" + entries.reverse().join(",") + "]"
}

const abstain = { kind: "abstain" } as const
const changed = { kind: "source_changed" } as const

async function predictionEligibility(session: Session.Info, request: Request) {
  const sessionID = session.id
  if (session.kind !== "assistant" || session.parentID || session.time.archived !== undefined) return abstain
  const config = await EffectiveConfig.effective({ sessionID })
  if (!config.composer_predictions?.enabled) return abstain
  const [questions, permissions] = await Promise.all([Question.list(), PermissionAuthority.list(session.projectID)])
  if (questions.some(q => q.sessionID === sessionID) || permissions.some(p => p.sessionID === sessionID)) return abstain
  if (resolveSessionActivityStatus(sessionID) !== "idle" || SessionInbox.hasPending(sessionID, { includeClaim: true }) ||
    MessageStore.hasPendingInput(sessionID) || inheritedContinuousGoal(sessionID)) return abstain
  const terminal = readSessionTerminalReceipt(sessionID, request.inputMessageID)?.status
  if (terminal && terminal.reason !== "completed") return abstain
  const tail = await MessageStore.pageAcrossSessions({ sessionIDs: [sessionID], limit: 32 })
  const messages: Message.WithParts[] = tail.messages
  const reply = messages.at(-1)
  if (!reply || reply.info.id !== request.assistantMessageID || reply.info.role !== "assistant" ||
      reply.info.parentID !== request.inputMessageID) return changed
  if (reply.info.copySources || !isCompletedReplyToUserMessage(reply, request.inputMessageID) ||
      reply.info.finish !== "stop") return abstain
  // Long tool loops can push the initiating message outside the tail page.
  if (tail.hasMore) {
    const first = MessageStore.firstHumanInputID(sessionID)
    const present = new Set(messages.map(m => m.info.id))
    const ids = [...Message.acceptedInputMessageIDs(reply.info)]
    if (first) ids.unshift(first)
    const missing = ids.filter(id => !present.has(id))
    if (missing.length) messages.unshift(...await MessageStore.byIDs({ sessionID, messageIDs: missing }))
  }
  const user = messages.findLast(m => m.info.role === "user")?.info
  if (user && user.id !== request.inputMessageID) return changed
  if (!user || !isOriginalUserMessage(user)) return abstain
  const { providerID, modelID } = reply.info
  if (config.model !== providerID + "/" + modelID) return abstain
  const model = await Provider.getModel(providerID, modelID, { config })
  const helper = await HelperAgentRegistry.get("prediction", { config })
  const budget = Math.min(8000, ContextBudget.usable({ model, config })) - Token.estimate(helper.prompt ?? "") - 256
  const evidence = predictionEvidence(messages, budget, loadInteractiveArtifactSummaries(messages))
  if (MessageStore.latestPosition(sessionID)?.id !== request.assistantMessageID ||
      MessageStore.latestPosition(sessionID, "user")?.id !== request.inputMessageID) return changed
  if (!evidence) return abstain
  return { kind: "eligible" as const, model, config, helper, evidence }
}

type Snapshot = Extract<Awaited<ReturnType<typeof predictionEligibility>>, { kind: "eligible" }>

async function sample(sessionID: string, source: Snapshot, external: AbortSignal) {
  const { model, config, helper, evidence } = source
  const text = await collectLLMText({
    external,
    policy: { ...NonReplayableLLMActivityPolicy, totalMs: 15_000 },
    context: { sessionID, provider: model.providerID, model: model.id },
    start: async (run) => {
      const result = await LLM.stream({
        activity: { id: run.id, attempt: run.attempt },
        agentID: helper.name,
        agent: sessionRuntimeFromNativeAgent(helper),
        requestID: "prediction:" + randomUUID(),
        sessionID, config, model, small: true, system: [],
        tools: {}, toolChoice: "none", abort: run.signal,
        messages: [{ role: "user", content: evidence }],
      })
      return { stream: (async function* () {
        for await (const chunk of result.stream) {
          if (chunk.type === "tool-call" || chunk.type === "tool-input-start") throw new Error("Unexpected prediction tool call")
          yield chunk
        }
      })() }
    },
  })
  return parsePrediction(text)
}

type Entry = {
  key: string
  controller: AbortController
  readers: number
  expires: number
  promise: Promise<string | null>
}

const predictions = createInstanceState(
  () => new Map<string, Entry>(),
  async (entries) => {
    for (const entry of entries.values()) entry.controller.abort()
    entries.clear()
  },
  "composer-prediction",
)

function identity(session: Session.Info, request: Request, source: Snapshot) {
  return JSON.stringify([session.projectID, session.id, request.inputMessageID, request.assistantMessageID,
    source.model.providerID, source.model.id, source.model.api.id, source.evidence])
}

export async function predictNextMessage(session: Session.Info, request: Request, signal: AbortSignal) {
  const source = await predictionEligibility(session, request)
  signal.throwIfAborted()
  if (source.kind === "source_changed") return
  const response = (suggestion: string | null) => ({
    inputMessageID: request.inputMessageID, assistantMessageID: request.assistantMessageID, suggestion, promptVersion,
  })
  if (source.kind === "abstain") return response(null)
  const cache = predictions()
  const key = identity(session, request, source)
  const id = session.id
  let entry = cache.get(id)
  if (!entry || entry.key !== key || entry.expires <= Date.now()) {
    entry?.controller.abort()
    const controller = new AbortController()
    const promise = sample(id, source, controller.signal)
    const fresh: Entry = { key, controller, promise, readers: 0, expires: Infinity }
    cache.set(id, fresh)
    promise.then(() => {
      fresh.expires = Date.now() + 60_000
      const timer = setTimeout(() => { if (cache.get(id) === fresh) cache.delete(id) }, 60_000)
      timer.unref()
    }, () => { if (cache.get(id) === fresh) cache.delete(id) })
    entry = fresh
  }
  entry.readers++
  try {
    const value = await awaitWithAbort(entry.promise, signal)
    const current = await Session.getInProject({ sessionID: id, projectID: session.projectID })
    const after = await predictionEligibility(current, request)
    signal.throwIfAborted()
    // Once sampled, even loss of eligibility invalidates this in-flight source.
    if (after.kind !== "eligible" || entry.controller.signal.aborted || identity(current, request, after) !== key) return
    return response(value)
  } catch (error) {
    signal.throwIfAborted()
    if (entry.controller.signal.aborted) return
    throw error
  } finally {
    if (--entry.readers === 0 && entry.expires === Infinity) {
      entry.controller.abort()
      if (cache.get(id) === entry) cache.delete(id)
    }
  }
}
