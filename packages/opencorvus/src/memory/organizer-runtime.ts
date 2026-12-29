import type { ModelMessage } from "ai"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { configuredDefaultModelRef } from "@/agent/model"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { collectLLMText, type LLMActivityPolicy } from "@/llm/activity"
import { Provider } from "@/provider/provider"
import { belongsToRegisteredProject } from "@/project/project.sql"
import { LLM } from "@/session/llm"
import type { Message } from "@/session/message"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { Database, and, desc, eq, isNull, sql } from "@/storage/db"

export { EffectiveConfig }

export type MemoryModelEvidence = {
  sessionID?: string
  taskID?: string
  occurrenceID?: string
  occurrenceKind?: string
}

type ConversationHint = {
  agent?: string
  model?: { providerID: string; modelID: string }
}

const GLOBAL_CANDIDATE_SESSION_LIMIT = 16

function extractOverlayModel(metadata: Record<string, unknown> | null | undefined): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined
  const overlay = (metadata as { configOverlay?: unknown }).configOverlay
  if (!overlay || typeof overlay !== "object" || Array.isArray(overlay)) return undefined
  const model = (overlay as { model?: unknown }).model
  return typeof model === "string" && model.trim() ? model.trim() : undefined
}

function readConversationHint(
  db: Database.TxOrDb,
  sessionID: string,
  occurrenceID?: string,
  occurrenceKind?: string,
): ConversationHint | undefined {
  if (occurrenceKind === "message" && occurrenceID) {
    const exact = db
      .select({ data: MessageTable.data })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, occurrenceID), eq(MessageTable.session_id, sessionID)))
      .get()
    if (exact?.data.role === "user") {
      const user = exact.data as Omit<Message.User, "id" | "sessionID">
      return { agent: user.agent, model: user.model }
    }
  }
  const latest = db
    .select({ data: MessageTable.data })
    .from(MessageTable)
    .where(and(eq(MessageTable.session_id, sessionID), sql`json_extract(${MessageTable.data}, '$.role') = 'user'`))
    .orderBy(
      desc(sql<number>`CASE WHEN json_extract(${MessageTable.data}, '$.author') = 'user' THEN 1 ELSE 0 END`),
      desc(MessageTable.time_created),
      desc(MessageTable.id),
    )
    .limit(1)
    .get()
  if (latest?.data.role === "user") {
    const user = latest.data as Omit<Message.User, "id" | "sessionID">
    return { agent: user.agent, model: user.model }
  }
  return undefined
}

function roleModelInConfig(config: Config.Info, agent: string | undefined): string | undefined {
  if (!agent) return undefined
  const agentModel = config.agent?.[agent]?.model?.trim()
  return agentModel || undefined
}

/**
 * Resolve one runnable model for memory organization against a single fenced
 * configuration snapshot. Primary top-level `config.model` always wins; when
 * unset, deterministically inspect the owning conversation's configured role
 * model or persisted user-message model and verify it against the same scope's
 * Provider catalog.
 */
export async function resolveMemoryOrganizerModel(input: {
  config: Config.Info
  scope: "global" | "project"
  evidence?: MemoryModelEvidence
}): Promise<Provider.Model> {
  const globalScope = input.scope === "global"
  const loadModel = (providerID: string, modelID: string) =>
    globalScope
      ? Provider.getModelGlobal(providerID, modelID, input.config)
      : Provider.getModel(providerID, modelID, { config: input.config })

  if (input.config.model) {
    const modelRef = configuredDefaultModelRef(input.config)
    return loadModel(modelRef.providerID, modelRef.modelID)
  }

  const tried = new Set<string>()
  const tryRef = async (ref: { providerID: string; modelID: string } | undefined): Promise<Provider.Model | undefined> => {
    if (!ref?.providerID || !ref.modelID) return undefined
    const key = `${ref.providerID}/${ref.modelID}`
    if (tried.has(key)) return undefined
    tried.add(key)
    try {
      return await loadModel(ref.providerID, ref.modelID)
    } catch (error) {
      if (Provider.ModelNotFoundError.isInstance(error)) return undefined
      throw error
    }
  }
  const tryRaw = async (raw: string | undefined): Promise<Provider.Model | undefined> => {
    const trimmed = raw?.trim()
    if (!trimmed || !trimmed.includes("/")) return undefined
    return tryRef(Provider.parseModel(trimmed))
  }

  if (!globalScope) {
    const evidence = input.evidence
    if (evidence?.sessionID) {
      const hint = Database.use((db) =>
        readConversationHint(db, evidence.sessionID!, evidence.occurrenceID, evidence.occurrenceKind),
      )
      const byRole = await tryRaw(roleModelInConfig(input.config, hint?.agent))
      if (byRole) return byRole
      const byMessage = await tryRef(hint?.model)
      if (byMessage) return byMessage
    }
    if (evidence?.taskID) {
      for (const role of ["orchestrator", "mission"] as const) {
        const byTaskRole = await tryRaw(roleModelInConfig(input.config, role))
        if (byTaskRole) return byTaskRole
      }
    }
    configuredDefaultModelRef(input.config)
    throw new Error("Unreachable")
  }

  // Global scope keeps Config.getGlobal() policy and Provider.getModelGlobal()
  // isolation while deterministically reusing a globally runnable conversation
  // model when global top-level `model` has not been authored explicitly.
  const candidates = Database.use((db) => {
    const rows: Array<{
      id: string
      overlayModel?: string
      hint?: ConversationHint
    }> = []
    const seen = new Set<string>()
    const addSession = (row: { id: string; metadata: Record<string, unknown> | null } | undefined) => {
      if (!row || seen.has(row.id)) return
      seen.add(row.id)
      rows.push({
        id: row.id,
        overlayModel: extractOverlayModel(row.metadata),
        hint: readConversationHint(db, row.id),
      })
    }
    if (input.evidence?.sessionID) {
      addSession(
        db
          .select({ id: SessionTable.id, metadata: SessionTable.metadata })
          .from(SessionTable)
          .where(
            and(
              eq(SessionTable.id, input.evidence.sessionID),
              belongsToRegisteredProject(SessionTable.project_id),
              sessionNotDeletedSql(SessionTable.id),
            ),
          )
          .get(),
      )
    }
    const recentRoots = db
      .select({ id: SessionTable.id, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(
        and(
          isNull(SessionTable.parent_id),
          belongsToRegisteredProject(SessionTable.project_id),
          sessionNotDeletedSql(SessionTable.id),
        ),
      )
      .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
      .limit(GLOBAL_CANDIDATE_SESSION_LIMIT)
      .all()
    for (const row of recentRoots) addSession(row)
    return rows
  })

  for (const candidate of candidates) {
    const byOverlay = await tryRaw(candidate.overlayModel)
    if (byOverlay) return byOverlay
    const byRole = await tryRaw(roleModelInConfig(input.config, candidate.hint?.agent))
    if (byRole) return byRole
    const byMessage = await tryRef(candidate.hint?.model)
    if (byMessage) return byMessage
  }
  const byDefaultAgent = await tryRaw(roleModelInConfig(input.config, input.config.default_agent))
  if (byDefaultAgent) return byDefaultAgent

  configuredDefaultModelRef(input.config)
  throw new Error("Unreachable")
}

/** Bind the memory helper and the selected model to the same configuration read. */
export async function memoryOrganizer(
  projectConfig: Config.Info | undefined,
  scope: "global" | "project" = "project",
  evidence?: MemoryModelEvidence,
) {
  const globalScope = scope === "global"
  const config = globalScope ? await Config.getGlobal() : projectConfig
  if (!config) throw new Error("Project memory organization requires its effective configuration")
  const helper = await HelperAgentRegistry.get("memory", { config })
  const model = await resolveMemoryOrganizerModel({ config, scope, evidence })
  return {
    config,
    model,
    stream(input: {
      sessionID: string
      requestID: string
      prompt: string
      messages: ModelMessage[]
      abort?: AbortSignal
      policy?: LLMActivityPolicy
      projectID?: string
      usagePurpose?: import("@/usage/usage.sql").UsagePurpose
      omitSessionAttribution?: boolean
    }) {
      return collectLLMText({
        policy: input.policy,
        context: {
          ...(input.projectID ? { projectID: input.projectID } : {}),
          ...(input.omitSessionAttribution ? {} : { sessionID: input.sessionID }),
          agentID: "memory",
          provider: model.providerID,
          model: model.id,
        },
        external: input.abort ?? new AbortController().signal,
        start: (run) =>
          LLM.stream({
            activity: { id: run.id, attempt: run.attempt },
            agentID: "memory",
            agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: input.prompt }),
            requestID: input.requestID,
            ...(input.projectID ? { projectID: input.projectID } : {}),
            system: [],
            small: true,
            tools: {},
            model,
            abort: run.signal,
            sessionID: input.sessionID,
            config,
            globalScope,
            messages: input.messages,
            toolChoice: "none",
            usagePurpose: input.usagePurpose,
            omitSessionAttribution: input.omitSessionAttribution,
          }),
      })
    },
  }
}
