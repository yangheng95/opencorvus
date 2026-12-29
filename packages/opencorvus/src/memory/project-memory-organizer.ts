import {
  candidateMarkdown,
  evidenceWeight,
  toConsolidatedRolloutRefs,
  formatRolloutConsolidationSection,
  organizerMessages,
  parseCandidate,
} from "./organizer-document"
import { memoryPolicy } from "./policy"
import { GlobalUserMemory } from "./global-user-memory"
import { currentOrganizerOwnerOccurrenceID, isOrganizerLeaseOwnerDead } from "./organizer-lease"
import { storedEnvelope } from "./project/document-store"
import { ORGANIZER_RETRY_BACKOFF_MS } from "./project/contracts"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { Token } from "@/util/token"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { EffectiveConfig } from "@/config/effective"
import { Config } from "@/config/config"
import { Instance, reenterActiveInstance, runInstanceBackgroundWork } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { resolveMemoryOrganizerModel, type MemoryModelEvidence } from "./organizer-runtime"
import { ContextBudget } from "@/session/context-budget"
import { LLM } from "@/session/llm"
import { Session } from "@/session"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Database, and, desc, eq, isNull } from "@/storage/db"
import { Log } from "@/util/log"
import { ProjectMemory, type Entry, type RolloutConsolidationDiff } from "./project-memory"
import type { SessionRolloutMemory } from "./rollout-summary"
import { Bus } from "@/bus"
import { withKeyedLock } from "@/util/lock"
import { createInstanceState } from "@/project/instance-state"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { GlobalBus } from "@/bus/global"
import { randomUUID } from "node:crypto"
import { findTask } from "@/engine/store"
import { collectLLMText } from "@/llm/activity"

const log = Log.create({ service: "memory.organizer" })
const PROTOCOL_RESERVE_TOKENS = 2_000
const RUNTIME_RESERVE_TOKENS = 2_000
const organizerLocks = new Map<string, Promise<unknown>>()
type OrganizerLease = NonNullable<ReturnType<typeof ProjectMemory.organizerLeaseInTransaction>>
const lifecycle = createInstanceState(
  () => ({
    unsub: undefined as (() => void) | undefined,
    owner: new AbortController(),
    wake: undefined as { leaseID: string; timer: ReturnType<typeof setTimeout> } | undefined,
  }),
  async (state) => {
    state.owner.abort()
    clearTimeout(state.wake?.timer)
    state.unsub?.()
  },
  "project-memory-organizer",
)

function usableInputTokens(config: Config.Info, model: Provider.Model) {
  return Math.max(0, ContextBudget.usable({ config, model }) - RUNTIME_RESERVE_TOKENS)
}

/** Only refer to literal text already present in this exact ordered request.
 * Captured context can differ from the original after edits or materialization. */
function serializeEvidence(entry: Entry, earlier: ReadonlyMap<string, Entry>) {
  const context = entry.context.map((snapshot) => {
    if (!entry.sessionID || snapshot.role !== "user" || snapshot.author !== "user") return snapshot
    const source = earlier.get(snapshot.messageID)
    if (
      !source ||
      source.projectID !== entry.projectID ||
      source.sessionID !== entry.sessionID ||
      source.text !== snapshot.text
    )
      return snapshot
    const { text, ...metadata } = snapshot
    const reference = { textFromOccurrenceID: source.occurrenceID }
    if (evidenceWeight(JSON.stringify(reference)) >= evidenceWeight(JSON.stringify({ text }))) return snapshot
    return { ...metadata, ...reference }
  })
  return JSON.stringify({ ...entry, context })
}

function selectPrefix(input: {
  pending: Entry[]
  activeRollouts: readonly SessionRolloutMemory.ConsolidationSnapshotItem[]
  rolloutDiff: RolloutConsolidationDiff
  documentTokens: number
  documentTokenLimit: number
  configuredInputBudget: number
  config: Config.Info
  model: Provider.Model
}) {
  const budget = Math.min(input.configuredInputBudget, usableInputTokens(input.config, input.model))
  if (budget <= input.documentTokenLimit + PROTOCOL_RESERVE_TOKENS) {
    return { kind: "model_context_incompatible" as const, budget }
  }
  const totalAvailable = budget - input.documentTokens - PROTOCOL_RESERVE_TOKENS
  if (totalAvailable <= 0) return { kind: "model_context_incompatible" as const, budget }

  const wantsRolloutSection = input.activeRollouts.length > 0 || input.rolloutDiff.hasChanges
  let rolloutSection: string | undefined
  let availableForPending = totalAvailable

  if (wantsRolloutSection) {
    const rolloutBudget =
      input.pending.length > 0
        ? Math.max(600, Math.floor(totalAvailable * 0.45))
        : Math.max(600, totalAvailable - 64)
    const formatted = formatRolloutConsolidationSection({
      activeRollouts: input.activeRollouts,
      rolloutDiff: input.rolloutDiff,
      tokenBudget: rolloutBudget,
    })
    const rolloutWeight = evidenceWeight(formatted)
    if (rolloutWeight <= totalAvailable) {
      rolloutSection = formatted
      availableForPending = totalAvailable - rolloutWeight
    }
  }

  const pickPending = (available: number) => {
    const earlier = new Map<string, Entry>()
    const occurrenceIDs: string[] = []
    const evidence: string[] = []
    // Account for both JSON arrays, including separators, without rounding each entry.
    let used = evidenceWeight("[][]")
    for (const entry of input.pending.slice(0, 500)) {
      const row = serializeEvidence(entry, earlier)
      const weight =
        evidenceWeight(row) +
        evidenceWeight(JSON.stringify(entry.occurrenceID)) +
        (evidence.length ? evidenceWeight(",,") : 0)
      if (used + weight > available) break
      evidence.push(row)
      occurrenceIDs.push(entry.occurrenceID)
      if (entry.occurrenceKind === "message") earlier.set(entry.occurrenceID, entry)
      used += weight
    }
    return { occurrenceIDs, evidence: `[${evidence.join(",")}]` }
  }

  let picked = pickPending(availableForPending)
  if (picked.occurrenceIDs.length === 0 && input.pending.length > 0 && rolloutSection !== undefined) {
    // Defer rollout consolidation behind an oversized pending user input so the FIFO never stalls.
    rolloutSection = undefined
    picked = pickPending(totalAvailable)
  }

  if (picked.occurrenceIDs.length === 0 && input.pending.length > 0) {
    return { kind: "evidence_too_large" as const, budget }
  }
  if (picked.occurrenceIDs.length === 0 && rolloutSection === undefined && wantsRolloutSection) {
    return { kind: "evidence_too_large" as const, budget }
  }
  return {
    kind: "selected" as const,
    budget,
    occurrenceIDs: picked.occurrenceIDs,
    evidence: picked.evidence,
    rolloutSection,
  }
}

function generation(input: {
  projectID: string
  revision: number
  pending: Entry[]
  rolloutDigests?: string[]
  model?: Provider.Model
}) {
  return JSON.stringify({
    projectID: input.projectID,
    revision: input.revision,
    pending: input.pending.map((entry) => entry.occurrenceID),
    ...(input.rolloutDigests && input.rolloutDigests.length > 0 ? { rollouts: input.rolloutDigests } : {}),
    model: input.model ? `${input.model.providerID}/${input.model.id}` : "unconfigured",
  })
}

function unavailableGeneration(input: {
  projectID: string
  availabilityGeneration: number
  head: Entry
  reason: string
  model?: string
}) {
  return JSON.stringify({
    projectID: input.projectID,
    availabilityGeneration: input.availabilityGeneration,
    headOccurrenceID: input.head.occurrenceID,
    owner: input.head.taskID
      ? { kind: "task", id: input.head.taskID }
      : { kind: "session", id: input.head.sessionID ?? input.head.ownerID },
    reason: input.reason,
    model: input.model ?? null,
  })
}

function rolloutUnavailableGeneration(input: {
  projectID: string
  availabilityGeneration: number
  rolloutDigests: string[]
  reason: string
  model?: string
}) {
  return JSON.stringify({
    projectID: input.projectID,
    availabilityGeneration: input.availabilityGeneration,
    rollouts: input.rolloutDigests,
    reason: input.reason,
    model: input.model ?? null,
  })
}

function unavailableMessage(error: unknown) {
  if (error instanceof MissingModelConfigError) return error.data.message
  return error instanceof Error ? error.message : String(error)
}

type OrganizerOwnerResolution = {
  scope: { taskID?: string; sessionID?: string } | undefined
  sessionID?: string
  evidence?: MemoryModelEvidence
}

const PROJECT_CANDIDATE_SESSION_LIMIT = 32

function organizerOwnerKey(owner: OrganizerOwnerResolution): string {
  if (owner.scope?.taskID) return `task:${owner.scope.taskID}`
  if (owner.scope?.sessionID) return `session:${owner.scope.sessionID}`
  return "project"
}

function organizerOwner(entry: Entry): OrganizerOwnerResolution {
  if (entry.taskID) {
    const task = findTask(entry.taskID)
    if (!task) {
      throw new MissingModelConfigError({
        message: `Project MEMORY.MD pending occurrence ${entry.occurrenceID} belongs to missing Task ${entry.taskID}.`,
      })
    }
    const rootSessionID = task.session_id
    if (!rootSessionID) {
      throw new MissingModelConfigError({
        message: `Project MEMORY.MD pending Task ${entry.taskID} has no bound root Session model configuration.`,
      })
    }
    const sessionID = entry.sessionID ?? rootSessionID
    return {
      scope: { taskID: entry.taskID },
      sessionID,
      evidence: {
        taskID: entry.taskID,
        sessionID,
        occurrenceID: entry.occurrenceID,
        occurrenceKind: entry.occurrenceKind,
      },
    }
  }
  if (entry.sessionID) {
    return {
      scope: { sessionID: entry.sessionID },
      sessionID: entry.sessionID,
      evidence: {
        sessionID: entry.sessionID,
        occurrenceID: entry.occurrenceID,
        occurrenceKind: entry.occurrenceKind,
      },
    }
  }
  throw new MissingModelConfigError({
    message: `Project MEMORY.MD pending occurrence ${entry.occurrenceID} has no owning Session model configuration.`,
  })
}

function projectSessionCandidates(
  projectID: string,
  prioritizedSessionIDs: readonly string[],
): OrganizerOwnerResolution[] {
  return Database.use((db) => {
    const results: OrganizerOwnerResolution[] = []
    const seen = new Set<string>()
    const add = (candidate: OrganizerOwnerResolution) => {
      const key = organizerOwnerKey(candidate)
      if (seen.has(key)) return
      seen.add(key)
      results.push(candidate)
    }
    const resolveSessionCandidate = (sessionID: string) => {
      const task = db
        .select({ id: EngineTaskTable.id, sessionID: EngineTaskTable.session_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.session_id, sessionID))
        .get()
      if (task?.sessionID) {
        add({
          scope: { taskID: task.id },
          sessionID: task.sessionID,
          evidence: { taskID: task.id, sessionID: task.sessionID },
        })
        return
      }
      const session = db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.id, sessionID),
            eq(SessionTable.project_id, projectID),
            sessionNotDeletedSql(SessionTable.id),
          ),
        )
        .get()
      if (session) {
        add({
          scope: { sessionID: session.id },
          sessionID: session.id,
          evidence: { sessionID: session.id },
        })
      }
    }

    for (const sessionID of prioritizedSessionIDs) resolveSessionCandidate(sessionID)

    const recentRoots = db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.project_id, projectID),
          isNull(SessionTable.parent_id),
          sessionNotDeletedSql(SessionTable.id),
        ),
      )
      .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
      .limit(PROJECT_CANDIDATE_SESSION_LIMIT)
      .all()
    for (const root of recentRoots) resolveSessionCandidate(root.id)

    // All sessions may have been deleted while surgical forgetting cleans MEMORY.MD; fall back to project base config.
    add({ scope: undefined })
    return results
  })
}

function rolloutOrganizerCandidates(
  projectID: string,
  activeRollouts: readonly SessionRolloutMemory.ConsolidationSnapshotItem[],
  rolloutDiff: RolloutConsolidationDiff,
): OrganizerOwnerResolution[] {
  const candidateSessionIDs = [
    ...rolloutDiff.added.map((r) => r.sessionID),
    ...rolloutDiff.updated.map((r) => r.sessionID),
    ...activeRollouts.map((r) => r.sessionID),
  ]
  return projectSessionCandidates(projectID, candidateSessionIDs)
}

export namespace ProjectMemoryOrganizer {

  export async function run(input?: { projectID?: string; abort?: AbortSignal; automatic?: boolean }) {
    const projectID = input?.projectID ?? Instance.project.id
    return withKeyedLock(
      organizerLocks,
      projectID,
      () => runUnlocked({ ...input, projectID }),
      10 * 60_000,
      input?.abort,
    )
  }

  async function runUnlocked(input: { projectID: string; abort?: AbortSignal; automatic?: boolean }) {
    const checkpoint = () => input.abort?.throwIfAborted()
    checkpoint()
    const projectID = input.projectID
    // Ranking belongs to the Project. Resolve it before choosing a model
    // owner, including when only the configured limit or retention changed.
    const memory = (await Config.get()).experimental?.memory
    checkpoint()
    const disabled = () => ({
      status: "disabled" as const, revision: Database.use(db => storedEnvelope(db, projectID)?.revision ?? 0),
    })
    if (!memoryPolicy(memory).enabled) return disabled()
    const selection = {
      maxRollouts: memory?.max_rollouts_for_consolidation,
      maxUnusedDays: memory?.max_unused_days,
    }
    const { snapshot, pending, activeRollouts, rolloutDiff } = ProjectMemory.readForOrganization(projectID, selection)
    if (pending.length === 0 && !rolloutDiff.hasChanges) {
      return { status: snapshot.status, revision: snapshot.revision }
    }

    const inputDigest = canonicalDigestSource("project-memory-retry-backoff", {
      revision: snapshot.revision,
      pending: pending.map((item) => [item.occurrenceID, item.timeCreated]),
      added: rolloutDiff.added.map((item) => [item.sessionID, item.digest]),
      updated: rolloutDiff.updated.map((item) => [item.sessionID, item.digest]),
      removed: rolloutDiff.removed.map((item) => item.sessionID),
    }).sha256

    const incumbentLease = snapshot.organizerLease
    const reclaimLeaseID =
      incumbentLease &&
      incumbentLease.expiresAt > Date.now() &&
      isOrganizerLeaseOwnerDead(incumbentLease.ownerOccurrenceID)
        ? incumbentLease.id
        : undefined
    const ownerOccurrenceID = currentOrganizerOwnerOccurrenceID()
    const leaseID = randomUUID()
    checkpoint()
    const claim = Database.immediateTransaction((db) => {
      const current = storedEnvelope(db, projectID)
      const now = Date.now()
      if (
        input.automatic === true &&
        current?.status === "retry_wait" &&
        !current.organizerLease &&
        current.revision === snapshot.revision &&
        current.retryBackoff?.inputDigest === inputDigest &&
        current.retryBackoff.retryAfter > now
      ) {
        return { deferredUntil: current.retryBackoff.retryAfter, revision: current.revision }
      }
      const lease = ProjectMemory.beginOrganizerAttemptInTransaction(db, {
        projectID,
        leaseID,
        expectedRevision: snapshot.revision,
        ownerOccurrenceID,
        reclaimLeaseID,
      })
      if (lease) return { lease }
      return { incumbent: ProjectMemory.organizerLeaseInTransaction(db, projectID) }
    })
    if ("deferredUntil" in claim && claim.deferredUntil !== undefined) {
      scheduleRetryBackoff(projectID, claim.deferredUntil)
      return { status: "retry_wait" as const, revision: claim.revision }
    }
    if (!claim.lease) {
      if (!claim.incumbent) throw new Error("Project MEMORY.MD changed before the Organizer attempt began")
      scheduleLeaseRecovery(projectID, claim.incumbent)
      return { status: "organizing" as const, revision: claim.incumbent.revision }
    }
    const lease = claim.lease
    const releaseLease = (withBackoff = false) => {
      const retryBackoff = withBackoff
        ? { inputDigest, retryAfter: Date.now() + ORGANIZER_RETRY_BACKOFF_MS }
        : undefined
      Database.immediateTransaction((db) =>
        ProjectMemory.releaseOrganizerAttemptInTransaction(db, { projectID, leaseID, retryBackoff }),
      )
      if (retryBackoff) scheduleRetryBackoff(projectID, retryBackoff.retryAfter)
    }
    try {
      let owner!: OrganizerOwnerResolution
      let config: Awaited<ReturnType<typeof EffectiveConfig.effective>> | undefined
      let helper!: Awaited<ReturnType<typeof HelperAgentRegistry.get>>
      let model!: Provider.Model
      try {
        let primaryError: InstanceType<typeof MissingModelConfigError> | undefined
        let primaryConfig: Awaited<ReturnType<typeof EffectiveConfig.effective>> | undefined
        const triedKeys = new Set<string>()
        const tryCandidate = async (candidate: OrganizerOwnerResolution, primary: boolean) => {
          const key = organizerOwnerKey(candidate)
          if (triedKeys.has(key)) return undefined
          triedKeys.add(key)
          checkpoint()
          const candidateConfig = await EffectiveConfig.effective(candidate.scope)
          if (primary) primaryConfig = candidateConfig
          if (!memoryPolicy(memory, candidateConfig.experimental?.memory).enabled) {
            return primary ? ({ kind: "disabled" as const } as const) : undefined
          }
          checkpoint()
          const candidateHelper = await HelperAgentRegistry.get("memory", { config: candidateConfig })
          try {
            const candidateModel = await resolveMemoryOrganizerModel({
              config: candidateConfig,
              scope: "project",
              evidence: candidate.evidence,
            })
            return {
              kind: "ready" as const,
              owner: candidate,
              config: candidateConfig,
              helper: candidateHelper,
              model: candidateModel,
            }
          } catch (error) {
            if (error instanceof MissingModelConfigError) {
              primaryError ??= error
              return undefined
            }
            if (!primary && Provider.ModelNotFoundError.isInstance(error)) {
              return undefined
            }
            throw error
          }
        }

        let resolved:
          | { kind: "disabled" }
          | {
              kind: "ready"
              owner: OrganizerOwnerResolution
              config: Awaited<ReturnType<typeof EffectiveConfig.effective>>
              helper: Awaited<ReturnType<typeof HelperAgentRegistry.get>>
              model: Provider.Model
            }
          | undefined

        if (pending.length > 0) {
          let headOwner: OrganizerOwnerResolution | undefined
          try {
            headOwner = organizerOwner(pending[0]!)
          } catch (error) {
            if (!(error instanceof MissingModelConfigError)) throw error
            primaryError = error
          }
          if (headOwner) {
            resolved = await tryCandidate(headOwner, true)
          }
          if (!resolved) {
            for (const entry of pending.slice(1)) {
              let nextOwner: OrganizerOwnerResolution
              try {
                nextOwner = organizerOwner(entry)
              } catch (error) {
                if (!(error instanceof MissingModelConfigError)) throw error
                continue
              }
              resolved = await tryCandidate(nextOwner, false)
              if (resolved) break
            }
          }
          if (!resolved) {
            for (const candidate of projectSessionCandidates(projectID, [])) {
              resolved = await tryCandidate(candidate, false)
              if (resolved) break
            }
          }
        } else {
          const candidates = rolloutOrganizerCandidates(projectID, activeRollouts, rolloutDiff)
          for (let index = 0; index < candidates.length; index += 1) {
            resolved = await tryCandidate(candidates[index]!, index === 0)
            if (resolved) break
          }
        }

        if (resolved?.kind === "disabled") {
          releaseLease()
          return disabled()
        }
        if (!resolved) {
          config = primaryConfig
          throw primaryError ?? new MissingModelConfigError({
            message:
              "No `model` configured (session overlay or opencorvus.jsonc). " +
              "The project must declare a default model — fallbacks are not allowed.",
          })
        }
        owner = resolved.owner
        config = resolved.config
        helper = resolved.helper
        model = resolved.model
      } catch (error) {
        if (!(error instanceof MissingModelConfigError)) throw error
        const message = unavailableMessage(error)
        log.info("Project MEMORY.MD organization deferred until a conversation model is available", {
          projectID,
          reason: message,
        })
        if (pending.length > 0) {
          const unavailableKey = unavailableGeneration({
            projectID,
            availabilityGeneration: lease.availabilityGeneration,
            head: pending[0]!,
            reason: message,
            model: config?.model,
          })
          const expectedOccurrenceIDs = pending.map((entry) => entry.occurrenceID)
          const pendingAvailabilityLimit = config?.experimental?.memory?.pending_availability_limit ?? 500
          const previousUnavailableGeneration = snapshot.unavailableGeneration ?? snapshot.notice?.generation
          checkpoint()
          const unavailable = Database.immediateTransaction((db) =>
            ProjectMemory.markUnavailableAndTrimInTransaction(db, {
              projectID,
              leaseID,
              generation: unavailableKey,
              expectedRevision: snapshot.revision,
              expectedOccurrenceIDs,
              pendingAvailabilityLimit,
              allowTrim: snapshot.status === "unavailable" && previousUnavailableGeneration === unavailableKey,
              message,
            }),
          )
          if (!unavailable.applied) {
            throw new Error("Project MEMORY.MD Organizer lost its lease before unavailable settlement")
          }
          return { status: "unavailable" as const, revision: snapshot.revision, ...unavailable }
        }
        const rolloutDigests = activeRollouts.map((r) => `${r.sessionID}:${r.digest}`)
        const unavailableKey = rolloutUnavailableGeneration({
          projectID,
          availabilityGeneration: lease.availabilityGeneration,
          rolloutDigests,
          reason: message,
          model: config?.model,
        })
        checkpoint()
        const applied = Database.immediateTransaction((db) =>
          ProjectMemory.setStatusInTransaction(db, {
            projectID,
            leaseID,
            status: "unavailable",
            generation: unavailableKey,
            message,
            expectedRevision: snapshot.revision,
          }),
        )
        if (!applied) {
          throw new Error("Project MEMORY.MD Organizer lost its lease before unavailable settlement")
        }
        return {
          status: "unavailable" as const,
          revision: snapshot.revision,
          applied: true as const,
          droppedOccurrenceIDs: [] as string[],
        }
      }

      const memoryConfig = config.experimental?.memory

      // Fast-path when all rollouts were removed, no pending user inputs exist, and MEMORY.MD is already empty.
      if (
        pending.length === 0 &&
        activeRollouts.length === 0 &&
        rolloutDiff.removed.length > 0 &&
        !snapshot.markdown.trim()
      ) {
        return Database.immediateTransaction(db =>
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID, leaseID, baseRevision: snapshot.revision, coveredOccurrenceIDs: [], markdown: null,
            rollouts: { refs: [], selection }, allowEmptyMarkdown: true,
          }),
        )
      }

      const documentTokenLimit = memoryConfig?.document_token_limit ?? ProjectMemory.documentTokenLimit
      const configuredInputBudget = memoryConfig?.organizer_input_token_budget ?? 32_000
      const selected = selectPrefix({
        pending,
        activeRollouts,
        rolloutDiff,
        documentTokens: snapshot.tokenCount,
        documentTokenLimit,
        configuredInputBudget,
        config,
        model,
      })
      const rolloutDigests = activeRollouts.map((r) => `${r.sessionID}:${r.digest}`)
      if (selected.kind !== "selected") {
        const statusGeneration = generation({
          projectID,
          revision: snapshot.revision,
          pending,
          rolloutDigests,
          model,
        })
        const message =
          selected.kind === "model_context_incompatible"
            ? "The configured Memory Organizer model cannot fit the complete current MEMORY.MD plus one pending input. Configure a model with a larger context window or organize MEMORY.MD."
            : pending.length
              ? "The oldest pending input cannot fit the Memory Organizer input budget. Organize MEMORY.MD or increase the configured Organizer input budget."
              : "The session rollout index exceeds the Memory Organizer input budget. Reduce the rollout limit or increase the input budget."
        checkpoint()
        const applied = Database.immediateTransaction((db) =>
          ProjectMemory.setStatusInTransaction(db, {
            projectID,
            leaseID,
            status: selected.kind,
            generation: statusGeneration,
            message,
            expectedRevision: snapshot.revision,
          }),
        )
        if (!applied) throw new Error("Project MEMORY.MD Organizer lost its lease before attention settlement")
        return { status: selected.kind, revision: snapshot.revision }
      }

      const messages = organizerMessages({
        baseRevision: snapshot.revision,
        document: snapshot.markdown,
        documentTokens: snapshot.tokenCount,
        documentTokenLimit,
        capacityExceeded: snapshot.notice?.status === "capacity_reached",
        occurrenceIDs: selected.occurrenceIDs,
        evidence: selected.evidence,
        rolloutSection: selected.rolloutSection,
      })
      const sessionID = owner.sessionID
      const requestID =
        selected.occurrenceIDs[0] ?? `rollout-consolidate:${projectID}:r${snapshot.revision}`
      const external = input?.abort ?? new AbortController().signal
      const stillEnabled = async () => memoryPolicy(
        (await Config.get()).experimental?.memory,
        (await EffectiveConfig.effective(owner.scope)).experimental?.memory,
      ).enabled
      if (!await stillEnabled()) {
        releaseLease()
        return disabled()
      }
      const candidateText = await collectLLMText({
        context: { projectID, agentID: "memory", provider: model.providerID, model: model.id },
        external,
        start: (run) =>
          LLM.stream({
            activity: { id: run.id, attempt: run.attempt },
            agentID: "memory",
            agent: sessionRuntimeFromNativeAgent(helper),
            requestID,
            projectID,
            usagePurpose: "project_memory",
            omitSessionAttribution: true,
            system: [],
            small: true,
            tools: {},
            model,
            abort: run.signal,
            config,
            messages,
            toolChoice: "none",
          }),
      })
      checkpoint()
      if (!await stillEnabled()) {
        releaseLease()
        return disabled()
      }
      let candidate: ReturnType<typeof parseCandidate>
      let markdown: string | null
      try {
        candidate = parseCandidate(candidateText)
        checkpoint()
        if (
          candidate.baseRevision !== snapshot.revision ||
          candidate.coveredOccurrenceIDs.length !== selected.occurrenceIDs.length ||
          selected.occurrenceIDs.some((id, index) => id !== candidate.coveredOccurrenceIDs[index])
        ) {
          throw new Error("Project MEMORY.MD response does not cover the exact revision and selected inputs")
        }
        const allowEmptyMarkdown = rolloutDiff.removed.length > 0 && selected.occurrenceIDs.length === 0
        markdown = candidateMarkdown(candidate, snapshot.markdown, allowEmptyMarkdown)
      } catch (candidateError) {
        if (external.aborted || lifecycle().owner.signal.aborted) throw candidateError
        releaseLease(true)
        log.warn("Project MEMORY.MD organizer rejected invalid model output; scheduled retry_wait", {
          projectID,
          revision: snapshot.revision,
          error: candidateError instanceof Error ? candidateError.message : String(candidateError),
        })
        return { status: "retry_wait" as const, revision: snapshot.revision }
      }
      const allowEmptyMarkdown = rolloutDiff.removed.length > 0 && selected.occurrenceIDs.length === 0
      const candidateTokens =
        markdown === null ? snapshot.tokenCount : markdown.length > 0 ? Token.estimate(markdown + "\n") : 0
      if (candidateTokens > documentTokenLimit) {
        checkpoint()
        const applied = Database.immediateTransaction((db) =>
          ProjectMemory.setStatusInTransaction(db, {
            projectID,
            leaseID,
            status: "capacity_reached",
            generation: generation({ projectID, revision: snapshot.revision, pending, rolloutDigests, model }),
            message:
              `Proposed project memory uses ${candidateTokens} estimated tokens. The limit is ${documentTokenLimit}. ` +
              `The saved document still uses ${snapshot.tokenCount}. Organize memory to consolidate older context.`,
            expectedRevision: snapshot.revision,
          }),
        )
        if (!applied) throw new Error("Project MEMORY.MD Organizer lost its lease before capacity settlement")
        return { status: "capacity_reached" as const, revision: snapshot.revision, tokenCount: candidateTokens }
      }
      checkpoint()
      const consolidatedRollouts =
        selected.rolloutSection !== undefined ? toConsolidatedRolloutRefs(activeRollouts) : undefined
      const committed = Database.immediateTransaction((db) =>
        ProjectMemory.commitOrganizationInTransaction(db, {
          projectID,
          leaseID,
          baseRevision: candidate.baseRevision,
          coveredOccurrenceIDs: candidate.coveredOccurrenceIDs,
          markdown,
          rollouts: consolidatedRollouts && { refs: consolidatedRollouts, selection },
          allowEmptyMarkdown,
          documentTokenLimit,
        }),
      )
      log.info("Project MEMORY.MD organization settled", {
        projectID,
        disposition: candidate.disposition,
        rolloutCount: consolidatedRollouts?.length,
        ...committed,
      })
      return committed
    } catch (error) {
      const aborted =
        input.abort?.aborted ||
        lifecycle().owner.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      releaseLease(!aborted)
      throw error
    }
  }

  function scheduleRetryBackoff(projectID: string, retryAfter: number) {
    const state = lifecycle()
    const key = `retry:${retryAfter}`
    if (state.owner.signal.aborted || state.wake?.leaseID === key) return
    const directory = Instance.directory
    clearTimeout(state.wake?.timer)
    const timer = setTimeout(() => {
      if (state.wake?.timer !== timer || state.owner.signal.aborted) return
      state.wake = undefined
      void Database.runOutsideContext(() =>
        reenterActiveInstance({
          directory,
          signal: state.owner.signal,
          fn: () => {
            if (state.owner.signal.aborted || lifecycle() !== state || Instance.project.id !== projectID) return
            scheduleOrganizerRun(projectID)
          },
        }),
      )
    }, Math.max(0, retryAfter - Date.now()))
    timer.unref?.()
    state.wake = { leaseID: key, timer }
  }

  /** A startup delivery can settle while the previous runtime's lease still
   * fences the inbox. Recheck that exact lease without holding a serving handle. */
  function scheduleLeaseRecovery(projectID: string, lease: OrganizerLease) {
    const state = lifecycle()
    if (state.owner.signal.aborted || state.wake?.leaseID === lease.id) return
    const directory = Instance.directory
    clearTimeout(state.wake?.timer)
    const timer = setTimeout(() => {
      if (state.wake?.timer !== timer || state.owner.signal.aborted) return
      state.wake = undefined
      void Database.runOutsideContext(() =>
        reenterActiveInstance({
          directory,
          signal: state.owner.signal,
          fn: () => {
            if (state.owner.signal.aborted || lifecycle() !== state || Instance.project.id !== projectID) return
            const waiting = Database.immediateTransaction((db) => {
              const current = ProjectMemory.organizerLeaseInTransaction(db, projectID)
              if (current?.id !== lease.id) return
              if (current.expiresAt > Date.now()) return current
              // Retire the expired owner in the same commit as the wake. A
              // second runtime can observe the deadline before Bus delivery.
              if (ProjectMemory.requestOrganizationInTransaction(db, { projectID })) {
                ProjectMemory.releaseOrganizerAttemptInTransaction(db, { projectID, leaseID: current.id })
              }
            })
            if (waiting) scheduleLeaseRecovery(projectID, waiting)
          },
        }),
      ).catch((error) => {
        if (!state.owner.signal.aborted) log.error("Project memory lease recovery failed", { projectID, error })
      })
    }, Math.max(1, lease.expiresAt - Date.now()))
    timer.unref?.()
    state.wake = { leaseID: lease.id, timer }
  }

  /**
   * One background runner per project. A request arriving while a run is in
   * flight marks it to go again, because the in-flight run may have read
   * `pending` before the new input was appended. The run itself executes as
   * instance background work: its context stays valid for as long as it
   * runs, and instance teardown cancels it instead of waiting for it.
   */
  const scheduledRuns = new Map<string, { again: boolean }>()

  function scheduleOrganizerRun(projectID: string): void {
    const scheduled = scheduledRuns.get(projectID)
    if (scheduled) {
      scheduled.again = true
      return
    }
    const entry = { again: false }
    scheduledRuns.set(projectID, entry)
    const clear = () => {
      if (scheduledRuns.get(projectID) === entry) scheduledRuns.delete(projectID)
    }
    try {
      void runInstanceBackgroundWork(`project-memory.organize:${projectID}`, async (signal) => {
        try {
          do {
            entry.again = false
            try {
              const result = await run({ projectID, abort: signal, automatic: true })
              // A recovered lease may finish after the coordinator has returned.
              // Let the global owner reselect from committed Project state.
              if (result.status === "idle" && "coveredOccurrenceIDs" in result && !signal.aborted) {
                await GlobalUserMemory.organize({ abort: signal, automatic: true })
              }
            } catch (error) {
              if (!entry.again || signal.aborted) throw error
              log.info("Project MEMORY.MD Organizer attempt was superseded; consuming queued redrive", {
                projectID,
                error: error instanceof Error ? error.message : String(error),
              })
            }
          } while (entry.again && !signal.aborted)
        } finally {
          clear()
        }
      }).finally(clear) // Admission can be cancelled before the callback starts.
    } catch (error) {
      // A synchronous scheduling failure would otherwise leave this slot
      // populated forever, sending every later request down the `again` path
      // toward a runner that never existed.
      clear()
      throw error
    }
  }

  export function init() {
    const state = lifecycle()
    if (state.unsub) return
    const directory = Instance.directory
    const projectID = Instance.project.id
    const unsubs: Array<() => void> = []
    let disposed = false
    const dispose = () => {
      if (disposed) return
      disposed = true
      for (const unsub of unsubs.reverse()) unsub()
    }
    state.unsub = dispose
    try {
      unsubs.push(
        Bus.subscribe(
          ProjectMemory.Event.OrganizationRequested,
          // The delivery settles when the request has reached the Organizer.
          // Organization itself is a full model turn, and the pending inputs,
          // the Organizer lease and the retry_wait status are all durable
          // before this event fires — so awaiting the turn here held every
          // publisher of this event, including a user message's own
          // settlement, hostage to a model call that has its own durable
          // recovery. Failures end in `retry_wait`; the next request or the
          // next project open re-drives them.
          ({ properties }) => scheduleOrganizerRun(properties.projectID),
          { durableID: "project-memory.organizer", effect: "idempotent_by_occurrence" },
        ),
      )
      unsubs.push(
        Bus.subscribe(Session.Event.ConfigChanged, () =>
          Database.immediateTransaction((db) => {
            ProjectMemory.invalidateOrganizerAvailabilityInTransaction(db, { projectID })
            ProjectMemory.requestOrganizationInTransaction(db, { projectID })
          }),
        ),
      )
      const projectConfigListener = () => {
        Database.immediateTransaction((db) => {
          ProjectMemory.invalidateOrganizerAvailabilityInTransaction(db, { projectID })
          ProjectMemory.requestOrganizationInTransaction(db, { projectID })
        })
      }
      GlobalBus.on("event", projectConfigListener, {
        matches: (event) => event.directory === directory && event.payload?.type === Config.Event.ProjectChanged.type,
      })
      unsubs.push(() => GlobalBus.off("event", projectConfigListener))
      Database.immediateTransaction((db) => ProjectMemory.requestOrganizationInTransaction(db, { projectID }))
    } catch (error) {
      if (state.unsub === dispose) state.unsub = undefined
      dispose()
      throw error
    }
  }
}
