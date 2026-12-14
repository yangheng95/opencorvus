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
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { ProjectMemory, type Entry } from "./project-memory"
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
  coveredOccurrenceIDs: z.array(z.string().min(1)).min(1),
})
const Candidate = z.discriminatedUnion("disposition", [
  Coverage.extend({ disposition: z.literal("organized"), markdown: z.string().trim().min(1) }),
  Coverage.extend({
    disposition: z.literal("edited"),
    edits: z.array(z.strictObject({ oldString: z.string().regex(/\S/), newString: z.string() })).min(1),
  }),
  Coverage.extend({ disposition: z.literal("unchanged") }),
])

function candidateMarkdown(candidate: z.infer<typeof Candidate>, current: string): string | null {
  if (candidate.disposition === "organized") return candidate.markdown
  if (candidate.disposition === "unchanged") return null
  if (!current.trim()) throw new Error("Project MEMORY.MD requires an initial document")
  let draft = current
  for (const edit of candidate.edits) draft = replaceExact(draft, edit.oldString, edit.newString)
  return draft.trim()
}

function usableInputTokens(model: Provider.Model) {
  const declared = model.limit.input && model.limit.input > 0 ? model.limit.input : model.limit.context
  return Math.max(0, declared - RUNTIME_RESERVE_TOKENS)
}

function evidenceWeight(value: string) {
  return Token.weightCounts(Token.countScripts(value))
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
    ) return snapshot
    const { text, ...metadata } = snapshot
    const reference = { textFromOccurrenceID: source.occurrenceID }
    if (evidenceWeight(JSON.stringify(reference)) >= evidenceWeight(JSON.stringify({ text }))) return snapshot
    return { ...metadata, ...reference }
  })
  return JSON.stringify({ ...entry, context })
}

function selectPrefix(input: {
  pending: Entry[]
  documentTokens: number
  documentTokenLimit: number
  configuredInputBudget: number
  model: Provider.Model
}) {
  const budget = Math.min(input.configuredInputBudget, usableInputTokens(input.model))
  if (budget <= input.documentTokenLimit + PROTOCOL_RESERVE_TOKENS) {
    return { kind: "model_context_incompatible" as const, budget }
  }
  const available = budget - input.documentTokens - PROTOCOL_RESERVE_TOKENS
  if (available <= 0) return { kind: "model_context_incompatible" as const, budget }
  const earlier = new Map<string, Entry>()
  const occurrenceIDs: string[] = []
  const evidence: string[] = []
  // Account for both JSON arrays, including separators, without rounding each entry.
  let used = evidenceWeight("[][]")
  for (const entry of input.pending.slice(0, 500)) {
    const row = serializeEvidence(entry, earlier)
    const weight = evidenceWeight(row) + evidenceWeight(JSON.stringify(entry.occurrenceID)) +
      (evidence.length ? evidenceWeight(",,") : 0)
    if (used + weight > available) break
    evidence.push(row)
    occurrenceIDs.push(entry.occurrenceID)
    if (entry.occurrenceKind === "message") earlier.set(entry.occurrenceID, entry)
    used += weight
  }
  if (evidence.length === 0 && input.pending.length > 0) return { kind: "evidence_too_large" as const, budget }
  return { kind: "selected" as const, budget, occurrenceIDs, evidence: `[${evidence.join(",")}]` }
}

function organizerMessages(input: {
  baseRevision: number
  document: string
  documentTokens: number
  documentTokenLimit: number
  capacityExceeded: boolean
  occurrenceIDs: string[]
  evidence: string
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
    ...(input.capacityExceeded ? [
      "A previous candidate for this revision exceeded the document limit. The current document and pending inputs were preserved. Consolidate the whole document to make room for future updates.",
    ] : []),
    `baseRevision must be ${input.baseRevision}.`,
    `coveredOccurrenceIDs must be exactly ${JSON.stringify(input.occurrenceIDs)}.`,
    "\nORDERED USER INPUTS AT CAPTURE\n",
    input.evidence,
  ].join("\n")
  return [
    { role: "user", content: document },
    { role: "user", content: batch },
  ]
}

function parseCandidate(text: string) {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim()
  const raw = cleaned.startsWith("```") ? cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "") : cleaned
  return Candidate.parse(JSON.parse(raw))
}

function generation(input: { projectID: string; revision: number; pending: Entry[]; model?: Provider.Model }) {
  return JSON.stringify({
    projectID: input.projectID,
    revision: input.revision,
    pending: input.pending.map((entry) => entry.occurrenceID),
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

function unavailableMessage(error: unknown) {
  if (error instanceof MissingModelConfigError) return error.data.message
  return error instanceof Error ? error.message : String(error)
}

function organizerOwner(entry: Entry) {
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
    const { snapshot, pending } = ProjectMemory.readForOrganization(projectID)
    if (pending.length === 0) return { status: "idle" as const, revision: snapshot.revision }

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
      let owner!: ReturnType<typeof organizerOwner>
      let config: Awaited<ReturnType<typeof EffectiveConfig.effective>> | undefined
      let helper!: Awaited<ReturnType<typeof HelperAgentRegistry.get>>
      let model!: Provider.Model
      try {
        owner = organizerOwner(pending[0]!)
        config = await EffectiveConfig.effective(owner.scope)
        checkpoint()
        helper = await HelperAgentRegistry.get("memory", { config })
        const modelRef = configuredDefaultModelRef(config)
        model = await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
      } catch (error) {
        if (!(error instanceof MissingModelConfigError)) throw error
        const message = unavailableMessage(error)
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
      const memoryConfig = config.experimental?.memory
      const documentTokenLimit = memoryConfig?.document_token_limit ?? ProjectMemory.documentTokenLimit
      const configuredInputBudget = memoryConfig?.organizer_input_token_budget ?? 32_000
      const selected = selectPrefix({
        pending,
        documentTokens: snapshot.tokenCount,
        documentTokenLimit,
        configuredInputBudget,
        model,
      })
      if (selected.kind !== "selected") {
        const statusGeneration = generation({ projectID, revision: snapshot.revision, pending, model })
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
      })
      const sessionID = owner.sessionID
      const external = input?.abort ?? new AbortController().signal
      const candidateText = await collectLLMText({
        context: { sessionID, provider: model.providerID, model: model.id },
        external,
        start: (run) =>
          LLM.stream({
            activity: { id: run.id, attempt: run.attempt },
            agentID: "memory",
            agent: sessionRuntimeFromNativeAgent(helper),
            requestID: selected.occurrenceIDs[0]!,
            system: [],
            small: true,
            tools: {},
            model,
            abort: run.signal,
            sessionID,
            config,
            retries: 0,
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
      const markdown = candidateMarkdown(candidate, snapshot.markdown)
      const candidateTokens = markdown === null ? snapshot.tokenCount : Token.estimate(markdown + "\n")
      if (candidateTokens > documentTokenLimit) {
        checkpoint()
        const applied = Database.immediateTransaction((db) =>
          ProjectMemory.setStatusInTransaction(db, {
            projectID,
            leaseID,
            status: "capacity_reached",
            generation: generation({ projectID, revision: snapshot.revision, pending, model }),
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
      const committed = Database.immediateTransaction((db) =>
        ProjectMemory.commitOrganizationInTransaction(db, {
          projectID,
          leaseID,
          baseRevision: candidate.baseRevision,
          coveredOccurrenceIDs: candidate.coveredOccurrenceIDs,
          markdown,
          documentTokenLimit,
        }),
      )
      log.info("Project MEMORY.MD organized", { projectID, disposition: candidate.disposition, ...committed })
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
