import { Token } from "@/util/token"
import { replaceExact } from "@/util/replace-exact"
import type { ModelMessage } from "ai"
import z from "zod"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { configuredDefaultModelRef } from "@/agent/model"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { EffectiveConfig } from "@/config/effective"
import { Config } from "@/config/config"
import { Instance, reenterActiveInstance, runInstanceBackgroundWork } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { Session } from "@/session"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Database, and, desc, eq, isNull } from "@/storage/db"
import { Log } from "@/util/log"
import {
  ProjectMemory,
  computeRolloutDiff,
  type ConsolidatedRolloutRef,
  type Entry,
  type RolloutConsolidationDiff,
} from "./project-memory"
import { SessionRolloutMemory } from "./rollout-summary"
import { sanitizeMemoryText } from "./sanitize-text"
import { decodeUtf8Prefix } from "@/util/utf8"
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

const Coverage = z.strictObject({
  baseRevision: z.number().int().nonnegative(),
  coveredOccurrenceIDs: z.array(z.string().min(1)),
})
const Candidate = z.discriminatedUnion("disposition", [
  Coverage.extend({ disposition: z.literal("organized"), markdown: z.string() }),
  Coverage.extend({
    disposition: z.literal("edited"),
    edits: z.array(z.strictObject({ oldString: z.string().regex(/\S/), newString: z.string() })).min(1),
  }),
  Coverage.extend({ disposition: z.literal("unchanged") }),
])

function candidateMarkdown(
  candidate: z.infer<typeof Candidate>,
  current: string,
  allowEmptyMarkdown: boolean,
): string | null {
  if (candidate.disposition === "organized") {
    const cleaned = sanitizeMemoryText(candidate.markdown).trim()
    if (!cleaned && !allowEmptyMarkdown) {
      throw new Error("Project MEMORY.MD organized markdown must not be blank")
    }
    return cleaned
  }
  if (candidate.disposition === "unchanged") return null
  if (!current.trim()) throw new Error("Project MEMORY.MD requires an initial document")
  let draft = current
  for (const edit of candidate.edits) draft = replaceExact(draft, edit.oldString, edit.newString)
  const cleaned = sanitizeMemoryText(draft).trim()
  if (!cleaned && !allowEmptyMarkdown) {
    throw new Error("Project MEMORY.MD edited markdown must not be blank")
  }
  return cleaned
}

function usableInputTokens(model: Provider.Model) {
  const declared = model.limit.input && model.limit.input > 0 ? model.limit.input : model.limit.context
  return Math.max(0, declared - RUNTIME_RESERVE_TOKENS)
}

function evidenceWeight(value: string) {
  return Token.weightCounts(Token.countScripts(value))
}

function formatUtcDate(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10)
}

function toConsolidatedRolloutRefs(
  items: readonly SessionRolloutMemory.ConsolidationSnapshotItem[],
): ConsolidatedRolloutRef[] {
  return items.map((item) => ({
    sessionID: item.sessionID,
    slug: item.slug,
    title: item.title,
    sourceUpdatedAt: item.sourceUpdatedAt,
    digest: item.digest,
  }))
}

function formatDetailedRolloutBlock(
  item: SessionRolloutMemory.ConsolidationSnapshotItem,
  maxSummaryBytes: number,
): string {
  const truncatedSummary =
    Buffer.byteLength(item.rolloutSummary, "utf8") <= maxSummaryBytes
      ? item.rolloutSummary
      : `${decodeUtf8Prefix(Buffer.from(item.rolloutSummary, "utf8"), maxSummaryBytes).trimEnd()}\n[... summary truncated ...]`
  const lines = [
    `### rollout:${item.sessionID} (${item.slug})`,
    `- Date: ${formatUtcDate(item.sourceUpdatedAt)} | Outcome: ${item.outcome} | Usage count: ${item.usageCount}`,
    `- Title: ${item.title}`,
    `- Handoff trigger: ${item.handoffSummary}`,
    ...(item.pointers.length > 0 ? [`- Pointers: ${item.pointers.join(", ")}`] : []),
    ...(item.keywords.length > 0 ? [`- Keywords: ${item.keywords.join(", ")}`] : []),
    `- Summary:\n${truncatedSummary}`,
  ]
  return lines.join("\n")
}

function formatRolloutConsolidationSection(input: {
  activeRollouts: readonly SessionRolloutMemory.ConsolidationSnapshotItem[]
  rolloutDiff: RolloutConsolidationDiff
  tokenBudget: number
}): string {
  const parts: string[] = [
    "SESSION ROLLOUT DIFF & ACTIVE INDEX",
    "Use these verified post-turn session rollout summaries to keep MEMORY.MD accurate as a progressive-disclosure router.",
    "Include `rollout:<sessionID>` pointers in `## What's in Memory` (grouped by `### YYYY-MM-DD`) and in active handoff notes so future sessions can inspect full details via `memory(action=\"rollout_read\", sessionId=\"<sessionID>\")`.",
  ]

  if (input.rolloutDiff.removed.length > 0) {
    parts.push("\nREMOVED SESSION ROLLOUTS (SURGICAL FORGETTING):")
    parts.push(
      "Delete `rollout:<sessionID>` index entries and claims supported ONLY by these removed rollouts while preserving facts backed by remaining active rollouts or user commitments:",
    )
    for (const removed of input.rolloutDiff.removed) {
      parts.push(`- rollout:${removed.sessionID} (${removed.slug}) — "${removed.title}"`)
    }
  }

  parts.push(`\nACTIVE SESSION ROLLOUT RANKING (${input.activeRollouts.length} active, ranked by usage_count & recency):`)
  if (input.activeRollouts.length === 0) {
    parts.push("(none)")
  } else {
    for (const item of input.activeRollouts) {
      const refs = item.pointers.length > 0 ? ` | refs: ${item.pointers.slice(0, 6).join(", ")}` : ""
      parts.push(
        `- [${formatUtcDate(item.sourceUpdatedAt)}] rollout:${item.sessionID} (${item.slug}) | outcome=${item.outcome} | uses=${item.usageCount} | ${item.title} — ${item.handoffSummary}${refs}`,
      )
    }
  }

  let currentText = parts.join("\n")
  let remainingBudget = Math.max(0, input.tokenBudget - evidenceWeight(currentText))

  const changedItems: Array<{ kind: "ADDED" | "UPDATED"; item: SessionRolloutMemory.ConsolidationSnapshotItem }> = [
    ...input.rolloutDiff.added.map((item) => ({ kind: "ADDED" as const, item })),
    ...input.rolloutDiff.updated.map((item) => ({ kind: "UPDATED" as const, item })),
  ]

  if (changedItems.length > 0 && remainingBudget > 250) {
    const detailBlocks: string[] = ["\nCHANGED SESSION ROLLOUT DETAILS:"]
    const perItemBytes = Math.max(800, Math.min(6_000, Math.floor((remainingBudget * 3) / changedItems.length)))
    for (const entry of changedItems) {
      const block = `[${entry.kind}]\n${formatDetailedRolloutBlock(entry.item, perItemBytes)}`
      const weight = evidenceWeight(block) + 4
      if (weight > remainingBudget && detailBlocks.length > 1) break
      detailBlocks.push(block)
      remainingBudget = Math.max(0, remainingBudget - weight)
    }
    if (detailBlocks.length > 1) {
      currentText = `${currentText}\n${detailBlocks.join("\n\n")}`
    }
  }

  return currentText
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
  model: Provider.Model
}) {
  const budget = Math.min(input.configuredInputBudget, usableInputTokens(input.model))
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

function organizerMessages(input: {
  baseRevision: number
  document: string
  documentTokens: number
  documentTokenLimit: number
  capacityExceeded: boolean
  occurrenceIDs: string[]
  evidence: string
  rolloutSection?: string
}): ModelMessage[] {
  const document = [
    "Return one JSON object with baseRevision, coveredOccurrenceIDs and disposition.",
    `Current document uses ${input.documentTokens} of ${input.documentTokenLimit} estimated tokens.`,
    'For "edited" add edits, an ordered array of {"oldString":string,"newString":string}. Each oldString must be nonblank and match exactly once at that step. Repeat the anchor for insertion. Use an empty newString for deletion.',
    'For "organized" add markdown with the complete document. Create it only for reusable Project information.',
    'For "unchanged" return only the three required fields. An empty document can stay empty. Keep the document within the limit.',
    "\nCURRENT PROJECT MEMORY.MD\n",
    input.document || "(empty)",
  ].join("\n")
  const batch = [
    "INPUT COVERAGE\n",
    ...(input.capacityExceeded
      ? [
          "A previous candidate for this revision exceeded the document limit. The current document and pending inputs were preserved. Consolidate the whole document to make room for future updates.",
        ]
      : []),
    `baseRevision must be ${input.baseRevision}.`,
    `coveredOccurrenceIDs must be exactly ${JSON.stringify(input.occurrenceIDs)}.`,
    "\nORDERED USER INPUTS AT CAPTURE\n",
    input.evidence,
  ].join("\n")
  const messages: ModelMessage[] = [
    { role: "user", content: document },
    { role: "user", content: batch },
  ]
  if (input.rolloutSection) {
    messages.push({ role: "user", content: input.rolloutSection })
  }
  return messages
}

function parseCandidate(text: string) {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim()
  const raw = cleaned.startsWith("```") ? cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "") : cleaned
  return Candidate.parse(JSON.parse(raw))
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
  sessionID: string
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
    return { scope: { taskID: entry.taskID }, sessionID: entry.sessionID ?? rootSessionID }
  }
  if (entry.sessionID) return { scope: { sessionID: entry.sessionID }, sessionID: entry.sessionID }
  throw new MissingModelConfigError({
    message: `Project MEMORY.MD pending occurrence ${entry.occurrenceID} has no owning Session model configuration.`,
  })
}

function rolloutOrganizerOwner(
  projectID: string,
  activeRollouts: readonly SessionRolloutMemory.ConsolidationSnapshotItem[],
  rolloutDiff: RolloutConsolidationDiff,
): OrganizerOwnerResolution {
  const candidateSessionIDs = [
    ...rolloutDiff.added.map((r) => r.sessionID),
    ...rolloutDiff.updated.map((r) => r.sessionID),
    ...activeRollouts.map((r) => r.sessionID),
  ]
  return Database.use((db) => {
    for (const sessionID of candidateSessionIDs) {
      const task = db
        .select({ id: EngineTaskTable.id, sessionID: EngineTaskTable.session_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.session_id, sessionID))
        .get()
      if (task?.sessionID) return { scope: { taskID: task.id }, sessionID: task.sessionID }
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
      if (session) return { scope: { sessionID: session.id }, sessionID: session.id }
    }

    const latestRoot = db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.project_id, projectID),
          isNull(SessionTable.parent_id),
          sessionNotDeletedSql(SessionTable.id),
        ),
      )
      .orderBy(desc(SessionTable.time_updated))
      .limit(1)
      .get()
    if (latestRoot) {
      const task = db
        .select({ id: EngineTaskTable.id, sessionID: EngineTaskTable.session_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.session_id, latestRoot.id))
        .get()
      if (task?.sessionID) return { scope: { taskID: task.id }, sessionID: task.sessionID }
      return { scope: { sessionID: latestRoot.id }, sessionID: latestRoot.id }
    }

    // All sessions may have been deleted while surgical forgetting cleans MEMORY.MD; fall back to project base config.
    return { scope: undefined, sessionID: `project-memory:${projectID}` }
  })
}

export namespace ProjectMemoryOrganizer {
  export const protocolReserveTokens = PROTOCOL_RESERVE_TOKENS

  export async function run(input?: { projectID?: string; abort?: AbortSignal }) {
    const projectID = input?.projectID ?? Instance.project.id
    return withKeyedLock(
      organizerLocks,
      projectID,
      () => runUnlocked({ ...input, projectID }),
      10 * 60_000,
      input?.abort,
    )
  }

  async function runUnlocked(input: { projectID: string; abort?: AbortSignal }) {
    const checkpoint = () => input.abort?.throwIfAborted()
    checkpoint()
    const projectID = input.projectID
    const initial = ProjectMemory.readForOrganization(projectID)
    const { snapshot, pending } = initial
    let activeRollouts = initial.activeRollouts
    let rolloutDiff = initial.rolloutDiff
    if (pending.length === 0 && !rolloutDiff.hasChanges) {
      return { status: "idle" as const, revision: snapshot.revision }
    }

    const leaseID = randomUUID()
    checkpoint()
    const claim = Database.immediateTransaction((db) => {
      const lease = ProjectMemory.beginOrganizerAttemptInTransaction(db, {
        projectID,
        leaseID,
        expectedRevision: snapshot.revision,
      })
      if (lease) return { lease }
      return { incumbent: ProjectMemory.organizerLeaseInTransaction(db, projectID) }
    })
    if (!claim.lease) {
      if (!claim.incumbent) throw new Error("Project MEMORY.MD changed before the Organizer attempt began")
      scheduleLeaseRecovery(projectID, claim.incumbent)
      return { status: "organizing" as const, revision: claim.incumbent.revision }
    }
    const lease = claim.lease
    const releaseLease = () =>
      Database.immediateTransaction((db) => ProjectMemory.releaseOrganizerAttemptInTransaction(db, { projectID, leaseID }))
    try {
      let owner!: OrganizerOwnerResolution
      let config: Awaited<ReturnType<typeof EffectiveConfig.effective>> | undefined
      let helper!: Awaited<ReturnType<typeof HelperAgentRegistry.get>>
      let model!: Provider.Model
      try {
        owner =
          pending.length > 0
            ? organizerOwner(pending[0]!)
            : rolloutOrganizerOwner(projectID, activeRollouts, rolloutDiff)
        config = await EffectiveConfig.effective(owner.scope)
        checkpoint()
        helper = await HelperAgentRegistry.get("memory", { config })
        const modelRef = configuredDefaultModelRef(config)
        model = await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
      } catch (error) {
        if (!(error instanceof MissingModelConfigError)) throw error
        const message = unavailableMessage(error)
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
          checkpoint()
          const unavailable = Database.immediateTransaction((db) =>
            ProjectMemory.markUnavailableAndTrimInTransaction(db, {
              projectID,
              leaseID,
              generation: unavailableKey,
              expectedRevision: snapshot.revision,
              expectedOccurrenceIDs,
              pendingAvailabilityLimit,
              allowTrim: snapshot.status === "unavailable" && snapshot.notice?.generation === unavailableKey,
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
      if (
        (activeRollouts.length > 0 || rolloutDiff.hasChanges) &&
        (memoryConfig?.max_rollouts_for_consolidation !== undefined || memoryConfig?.max_unused_days !== undefined)
      ) {
        activeRollouts = Database.use((db) =>
          SessionRolloutMemory.selectForConsolidationInTransaction(db, {
            projectID,
            maxRollouts: memoryConfig?.max_rollouts_for_consolidation,
            maxUnusedDays: memoryConfig?.max_unused_days,
          }),
        )
        rolloutDiff = computeRolloutDiff(snapshot.consolidatedRollouts, activeRollouts)
        if (pending.length === 0 && !rolloutDiff.hasChanges) {
          Database.immediateTransaction((db) =>
            ProjectMemory.setStatusInTransaction(db, {
              projectID,
              leaseID,
              status: "idle",
              generation: `idle:${projectID}:${snapshot.revision}`,
              expectedRevision: snapshot.revision,
            }),
          )
          return { status: "idle" as const, revision: snapshot.revision }
        }
      }

      // Fast-path when all rollouts were removed, no pending user inputs exist, and MEMORY.MD is already empty.
      if (
        pending.length === 0 &&
        activeRollouts.length === 0 &&
        rolloutDiff.removed.length > 0 &&
        !snapshot.markdown.trim()
      ) {
        const committed = Database.immediateTransaction((db) =>
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID,
            leaseID,
            baseRevision: snapshot.revision,
            coveredOccurrenceIDs: [],
            markdown: null,
            consolidatedRollouts: [],
            allowEmptyMarkdown: true,
          }),
        )
        return { status: "idle" as const, ...committed }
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
            : "The oldest pending input cannot fit the Memory Organizer input budget. Organize MEMORY.MD or increase the configured Organizer input budget."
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
      const candidateText = await collectLLMText({
        context: { sessionID, provider: model.providerID, model: model.id },
        external,
        start: (run) =>
          LLM.stream({
            activity: { id: run.id, attempt: run.attempt },
            agentID: "memory",
            agent: sessionRuntimeFromNativeAgent(helper),
            requestID,
            system: [],
            small: true,
            tools: {},
            model,
            abort: run.signal,
            sessionID,
            config,
            messages,
            toolChoice: "none",
          }),
      })
      checkpoint()
      const candidate = parseCandidate(candidateText)
      checkpoint()
      if (
        candidate.baseRevision !== snapshot.revision ||
        candidate.coveredOccurrenceIDs.length !== selected.occurrenceIDs.length ||
        selected.occurrenceIDs.some((id, index) => id !== candidate.coveredOccurrenceIDs[index])
      ) {
        throw new Error("Project MEMORY.MD response does not cover the exact revision and selected inputs")
      }
      const allowEmptyMarkdown = rolloutDiff.removed.length > 0 && selected.occurrenceIDs.length === 0
      const markdown = candidateMarkdown(candidate, snapshot.markdown, allowEmptyMarkdown)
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
          consolidatedRollouts,
          allowEmptyMarkdown,
          documentTokenLimit,
        }),
      )
      log.info("Project MEMORY.MD organized", {
        projectID,
        disposition: candidate.disposition,
        rolloutCount: consolidatedRollouts?.length,
        ...committed,
      })
      return { status: "idle" as const, ...committed }
    } catch (error) {
      releaseLease()
      throw error
    }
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
              await run({ projectID, abort: signal })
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
      const projectConfigListener = (event: { directory?: string; payload?: { type?: string } }) => {
        if (event.directory !== directory || event.payload?.type !== Config.Event.ProjectChanged.type) return
        Database.immediateTransaction((db) => {
          ProjectMemory.invalidateOrganizerAvailabilityInTransaction(db, { projectID })
          ProjectMemory.requestOrganizationInTransaction(db, { projectID })
        })
      }
      GlobalBus.on("event", projectConfigListener)
      unsubs.push(() => GlobalBus.off("event", projectConfigListener))
      Database.immediateTransaction((db) => ProjectMemory.requestOrganizationInTransaction(db, { projectID }))
    } catch (error) {
      if (state.unsub === dispose) state.unsub = undefined
      dispose()
      throw error
    }
  }
}
