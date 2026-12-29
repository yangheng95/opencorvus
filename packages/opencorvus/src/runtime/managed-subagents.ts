import { Bus } from "@/bus"
import type { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { ProjectInstanceContext } from "@/project/instance-context"
import { DEFAULT_SUBAGENT_WAIT_MS, MAX_SUBAGENT_WAIT_MS } from "./harness-protocol"
import { createInstanceState } from "@/project/instance-state"
import { Session } from "@/session"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { SessionWakeHub } from "@/session/wake-hub"
import { Database, NotFoundError, and, eq, inArray, sql } from "@/storage/db"
import { abortAfterAny, awaitWithAbort } from "@/util/abort"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { Log } from "@/util/log"
import {
  type SubagentRunHandle,
  type ManagedSubagentRunStatus,
  type ManagedSubagentRunSnapshot,
  type ManagedSubagentEntry,
  MAX_MANAGED_RUNS_PER_PARENT,
  toManagedSnapshot,
  type RunActivity,
  type ObservedRun,
  readPersistedManagedRuns,
} from "./subagent-history"

const log = Log.create({ service: "runtime.subagent" })

const MAX_TRACKED_PARENTS = 256

interface ManagedSubagentStore {
  readonly bySessionID: Map<string, ManagedSubagentEntry>
  readonly byParentID: Map<string, Set<string>>
  unsubscribeDeleted?: () => void
}

type RunOrder = Pick<ObservedRun, "status" | "startedAt" | "sessionID">
function compareManagedRuns(left: RunOrder, right: RunOrder) {
  return Number(right.status === "running") - Number(left.status === "running") ||
    right.startedAt - left.startedAt || compareCanonicalStrings(right.sessionID, left.sessionID)
}

function pruneSettledManagedRuns(store: ManagedSubagentStore, parentSessionID: string): void {
  const inUse = (entry: ManagedSubagentEntry | undefined) =>
    entry && (entry.status === "running" || entry.waiters.size > 0 || entry.onSettled !== undefined)
  const ids = store.byParentID.get(parentSessionID)
  if (ids && ids.size > MAX_MANAGED_RUNS_PER_PARENT) {
    const idle = [...ids]
      .map(id => store.bySessionID.get(id))
      .filter((entry): entry is ManagedSubagentEntry => !!entry && !inUse(entry))
      .sort(compareManagedRuns)
    while (ids.size > MAX_MANAGED_RUNS_PER_PARENT && idle.length) {
      const { sessionID } = idle.pop()!
      ids.delete(sessionID)
      store.bySessionID.delete(sessionID)
    }
  }
  if (store.byParentID.size <= MAX_TRACKED_PARENTS) return
  for (const [parentID, children] of store.byParentID) {
    if (store.byParentID.size <= MAX_TRACKED_PARENTS) break
    if ([...children].some(id => inUse(store.bySessionID.get(id)))) continue
    for (const id of children) store.bySessionID.delete(id)
    store.byParentID.delete(parentID)
  }
}

function cancelEntryInBackground(entry: ManagedSubagentEntry, reason: string): void {
  if (entry.status !== "running") return
  void entry.handle.cancel({ reason }).catch(() => undefined)
}

const managedSubagentStore = createInstanceState<ManagedSubagentStore>(
  () => {
    const store: ManagedSubagentStore = {
      bySessionID: new Map(),
      byParentID: new Map(),
    }
    store.unsubscribeDeleted = Bus.subscribe(Session.Event.Deleted, (evt) => {
      const deletedID = evt.properties.info.id
      const childIDs = store.byParentID.get(deletedID)
      if (childIDs) {
        for (const childID of [...childIDs]) {
          const entry = store.bySessionID.get(childID)
          if (entry) cancelEntryInBackground(entry, `Parent session ${deletedID} deleted`)
          store.bySessionID.delete(childID)
        }
        store.byParentID.delete(deletedID)
      }
      const direct = store.bySessionID.get(deletedID)
      if (direct) {
        cancelEntryInBackground(direct, `Subagent session ${deletedID} deleted`)
        store.bySessionID.delete(deletedID)
        const parentChildren = store.byParentID.get(direct.parentSessionID)
        if (parentChildren) {
          parentChildren.delete(deletedID)
          if (parentChildren.size === 0) store.byParentID.delete(direct.parentSessionID)
        }
      }
    })
    return store
  },
  async (store) => {
    store.unsubscribeDeleted?.()
    store.unsubscribeDeleted = undefined
    const running = [...store.bySessionID.values()].filter((entry) => entry.status === "running")
    for (const entry of running) {
      cancelEntryInBackground(entry, "Project instance disposed")
    }
    await Promise.allSettled(running.map((entry) => entry.handle.completion))
    store.bySessionID.clear()
    store.byParentID.clear()
  },
  "runtime-managed-subagents",
)

// The batch owns its notification through collection. Unlike callbacks on a
// shared promise, its registration can be removed when the caller leaves.
function observeSettlements(store: ManagedSubagentStore, active: ManagedSubagentEntry[]) {
  const done = Promise.withResolvers<void>()
  let remaining = active.length
  const waiter = {
    resolve() { if (--remaining === 0) done.resolve() },
    reject: done.reject,
  }
  for (const entry of active) entry.waiters.add(waiter)
  if (!remaining) done.resolve()
  return {
    promise: done.promise,
    [Symbol.dispose]() {
      for (const entry of active) {
        entry.waiters.delete(waiter)
        publishUnclaimedSettlement(store, entry)
      }
    },
  }
}

// Waiters observe the first terminal state, even when physical cleanup is late.
function settleManagedRun(store: ManagedSubagentStore, entry: ManagedSubagentEntry, status: Exclude<ManagedSubagentRunStatus, "running">) {
  entry.status = status
  for (const waiter of entry.waiters) waiter.resolve()
  publishUnclaimedSettlement(store, entry)
}

// Keep the original receipt reachable until the last waiter and asynchronous
// worktree inspection agree on whether this occurrence has been collected.
function publishUnclaimedSettlement(store: ManagedSubagentStore, entry: ManagedSubagentEntry) {
  if (entry.waiters.size || entry.status === "running") return
  const notify = entry.onSettled
  const release = () => {
    entry.onSettled = undefined
    pruneSettledManagedRuns(store, entry.parentSessionID)
  }
  if (!notify || entry.status === "aborted" || entry.consumedByParent) return release()
  queueMicrotask(async () => {
    try {
      if (entry.consumedByParent) return
      const [snapshot] = snapshotsOf([entry], "omit")
      if (snapshot) await notify(snapshot, () => entry.consumedByParent)
    } catch (error) {
      log.warn("subagent settlement notification failed", { sessionID: entry.sessionID, error })
    } finally {
      release()
    }
  })
}

/**
 * Registers an active spawned, forked, or resumed subagent handle under its
 * owning `parentSessionID`, attaching a safe completion observer so background
 * runs settle deterministically without unhandled promise rejections.
 */
export function registerManagedRun(
  handle: SubagentRunHandle,
  onSettled?: ManagedSubagentEntry["onSettled"],
): ManagedSubagentRunSnapshot {
  const { id: sessionID, parentID: parentSessionID } = handle.session
  if (!parentSessionID) throw new Error(`Cannot register subagent session ${sessionID} without a parent`)
  const store = managedSubagentStore()
  if (store.bySessionID.get(sessionID)?.status === "running") {
    throw new Error(`Subagent session ${sessionID} already has an active run in progress`)
  }
  const entry: ManagedSubagentEntry = {
    sessionID,
    parentSessionID,
    status: "running",
    get startedAt() { return this.handle.time.created },
    handle,
    waiters: new Set(),
    consumedByParent: false,
    onSettled,
  }
  void handle.completion.then(
    (outcome) => {
      if (entry.status !== "running") return
      entry.endedAt = entry.handle.time.completed
      entry.finalMessageID = outcome.finalMessageID
      entry.handoff = outcome.handoff
      if (outcome.hookFeedback?.length) entry.hookFeedback = outcome.hookFeedback
      settleManagedRun(store, entry, "completed")
    },
    (error) => {
      if (entry.status !== "running") return
      const { cancellationReason } = entry.handle
      entry.endedAt = entry.handle.time.completed ?? Date.now()
      entry.finalMessageID = entry.handle.finalMessageID
      entry.error = cancellationReason ?? (error instanceof Error ? error.message : String(error))
      settleManagedRun(store, entry, cancellationReason === undefined ? "error" : "aborted")
    },
  ).catch(error => {
    for (const waiter of entry.waiters) waiter.reject(error)
    log.error("subagent settlement failed", { sessionID, error })
  })
  store.bySessionID.set(sessionID, entry)
  const children = store.byParentID.get(parentSessionID) ?? new Set<string>()
  // Refresh parent recency for bounded LRU eviction of idle parent sessions.
  store.byParentID.delete(parentSessionID)
  store.byParentID.set(parentSessionID, children.add(sessionID))
  pruneSettledManagedRuns(store, parentSessionID)
  return toManagedSnapshot(entry, handle.session.title)
}

function selectManagedRuns(
  store: ManagedSubagentStore,
  parentSessionID: string,
  targets: ReadonlySet<string> | undefined,
  includeRunning = false,
) {
  const local = new Map<string, ManagedSubagentEntry>()
  const candidates = includeRunning ? store.byParentID.get(parentSessionID) : targets
  for (const id of candidates ?? []) {
    const entry = store.bySessionID.get(id)
    if (entry?.parentSessionID !== parentSessionID) continue
    if (targets && entry.status !== "running" && !targets.has(id)) continue
    local.set(id, entry)
  }
  const check = targets && [...targets].filter(id => local.get(id)?.status !== "running")
  return { local, check }
}

function resolveManagedRuns(
  store: ManagedSubagentStore,
  parentSessionID: string,
  targets: ReadonlySet<string> | undefined,
  options: { includeRunning?: boolean; waitInputs?: Map<string, string> } = {},
) {
  const { local, check } = selectManagedRuns(store, parentSessionID, targets, options.includeRunning)
  const runs = new Map<string, ManagedSubagentEntry | ManagedSubagentRunSnapshot>(local)
  for (const run of readPersistedManagedRuns(parentSessionID, check, { ...options, local })) runs.set(run.sessionID, run)
  return runs
}

// Handles own execution state. Titles belong to the Session and may change
// even while a caller is waiting for a reply. Read all local titles together.
function snapshotsOf(
  runs: readonly (ManagedSubagentEntry | ManagedSubagentRunSnapshot)[],
  missing: "omit" | "error" = "error",
): ManagedSubagentRunSnapshot[] {
  const localRuns = runs.filter((run): run is ManagedSubagentEntry => "handle" in run)
  const ids = localRuns.map(run => run.sessionID)
  const projectIDs = [...new Set(localRuns.map(run => run.handle.session.projectID))]
  const projectFilter =
    projectIDs.length === 1
      ? sql`likely(${eq(SessionTable.project_id, projectIDs[0]!)})`
      : projectIDs.length > 1
        ? inArray(SessionTable.project_id, projectIDs)
        : ProjectInstanceContext.tryUse()?.project.id
          ? sql`likely(${eq(SessionTable.project_id, ProjectInstanceContext.tryUse()!.project.id)})`
          : undefined
  const titles = new Map(ids.length ? Database.use(db => db
    .select({ id: SessionTable.id, title: SessionTable.title })
    .from(SessionTable)
    .where(and(
      inArray(SessionTable.id, ids),
      projectFilter,
      sessionNotDeletedSql(SessionTable.id),
    ))
    .all().map(row => [row.id, row.title] as const)) : [])
  return runs.flatMap(run => {
    if (!("handle" in run)) return [run]
    const title = titles.get(run.sessionID)
    if (title !== undefined) return [toManagedSnapshot(run, title)]
    if (missing === "omit") return []
    throw new NotFoundError({ message: `Session not found: ${run.sessionID}` })
  })
}

export function isManagedRunConsumed(parentSessionID: string, sessionID: string): boolean {
  const entry = managedSubagentStore().bySessionID.get(sessionID)
  return entry?.parentSessionID === parentSessionID && entry.consumedByParent === true
}

export function getManagedRun(parentSessionID: string, sessionID: string): ManagedSubagentRunSnapshot | undefined {
  const run = resolveManagedRuns(managedSubagentStore(), parentSessionID, new Set([sessionID])).get(sessionID)
  return run && snapshotsOf([run], "omit")[0]
}

/** Keep every live handle and resolve referenced IDs beyond the recent list. */
function orderedManagedRuns<T extends RunOrder>(runs: T[], referenced?: ReadonlySet<string>) {
  const ordered = runs.sort(compareManagedRuns)
  if (referenced || ordered.length <= MAX_MANAGED_RUNS_PER_PARENT) return ordered
  return ordered.filter((run, index) => index < MAX_MANAGED_RUNS_PER_PARENT || run.status === "running")
}

export function observeManagedRuns(parentSessionID: string, referenced?: ReadonlySet<string>): RunActivity[] {
  const { local, check } = selectManagedRuns(managedSubagentStore(), parentSessionID, referenced, true)
  const restored = readPersistedManagedRuns(parentSessionID, check, { includeRunning: true, local, activityOnly: true })
  for (const run of restored) local.delete(run.sessionID)
  return orderedManagedRuns([...snapshotsOf([...local.values()], "omit"), ...restored], referenced)
    .map(({ sessionID, agent, startedAt, status }) => ({
      sessionID, agent, startedAt, status: status === "running" || status === "aborted" ? status : "settled",
    }))
}

export function listManagedRuns(
  parentSessionID: string,
  referenced?: ReadonlySet<string>,
): ManagedSubagentRunSnapshot[] {
  const runs = resolveManagedRuns(managedSubagentStore(), parentSessionID, referenced, { includeRunning: true })
  return orderedManagedRuns(snapshotsOf([...runs.values()], "omit"), referenced)
}

export function listManagedRunPage(parentSessionID: string, offset = 0) {
  const { local } = selectManagedRuns(managedSubagentStore(), parentSessionID, undefined, true)
  const { total, runs } = readPersistedManagedRuns(parentSessionID, undefined, { local, pageOffset: offset })
  const returned = runs.length
  const hasMore = offset + returned < total
  return { runs, total, returned, offset, hasMore, nextOffset: hasMore ? offset + returned : null }
}

export async function waitManagedRuns(
  input: {
    readonly parentSessionID: string
    readonly sessionIDs: readonly string[]
    readonly waitMs?: number
    readonly signal?: AbortSignal
  },
  collect?: (snapshots: readonly ManagedSubagentRunSnapshot[], markConsumed: () => void) => Promise<void>,
): Promise<{
  readonly snapshots: ManagedSubagentRunSnapshot[]
  readonly allSettled: boolean
  readonly timedOut: boolean
}> {
  input.signal?.throwIfAborted()
  const uniqueIDs = new Set(input.sessionIDs)
  const waitInputs = new Map<string, string>()
  const store = managedSubagentStore()
  const runs = resolveManagedRuns(store, input.parentSessionID, uniqueIDs, { waitInputs })
  const resolved = Array.from(uniqueIDs, id => {
    const run = runs.get(id)
    if (!run) throw new Error(`Managed subagent '${id}' was not found under parent session ${input.parentSessionID}`)
    return "handle" in run ? { kind: "live" as const, entry: run } : { kind: "persisted" as const, snapshot: run }
  })
  const active = resolved.flatMap(item => item.kind === "live" && item.entry.status === "running" ? [item.entry] : [])
  const remote = resolved.flatMap(item => item.kind === "persisted" && item.snapshot.status === "running" ? [item] : [])
  using local = observeSettlements(store, active)
  const waitMs = Math.max(0, Math.min(input.waitMs ?? DEFAULT_SUBAGENT_WAIT_MS, MAX_SUBAGENT_WAIT_MS))
  if (waitMs && (active.length || remote.length)) {
    const deadline = abortAfterAny(waitMs, ...(input.signal ? [input.signal] : []))
    const observer = remote.length ? SessionWakeHub.createSignalWaiter({
      sessionID: input.parentSessionID,
      sources: ["external_db"],
      fallbackIntervalMs: SessionWakeHub.PEER_LIVENESS_INTERVAL_MS,
    }) : undefined
    const refresh = () => {
      const ids = remote.filter(item => item.snapshot.status === "running").map(item => item.snapshot.sessionID)
      if (!ids.length) return true
      const latest = new Map(readPersistedManagedRuns(input.parentSessionID, ids, { waitInputs }).map(run => [run.sessionID, run]))
      let complete = true
      for (const item of remote) {
        if (item.snapshot.status !== "running") continue
        const run = latest.get(item.snapshot.sessionID)
        if (!run) throw new Error(`Managed subagent '${item.snapshot.sessionID}' was not found under parent session ${input.parentSessionID}`)
        item.snapshot = run
        if (run.status === "running") complete = false
      }
      return complete
    }
    const followPeer = async () => {
      if (!observer) return
      while (!deadline.signal.aborted && !refresh()) await observer.waitNext()
    }
    try {
      await awaitWithAbort(Promise.all([followPeer(), local.promise]), deadline.signal)
    } catch (error) {
      if (!deadline.signal.aborted || error !== deadline.signal.reason) throw error
      input.signal?.throwIfAborted()
      if (observer) refresh()
    } finally {
      observer?.dispose()
      deadline.clearTimeout()
    }
  }
  input.signal?.throwIfAborted()
  const snapshots = snapshotsOf(resolved.map(item => item.kind === "live" ? item.entry : item.snapshot))
  const markConsumed = () => {
    // A running child may finish while a sibling is inspected or delivered.
    for (const [index, item] of resolved.entries()) {
      if (item.kind === "live" && snapshots[index]!.status !== "running") item.entry.consumedByParent = true
    }
  }
  if (collect) await collect(snapshots, markConsumed)
  else markConsumed()
  const allSettled = snapshots.every((item) => item.status !== "running")
  return { snapshots, allSettled, timedOut: !allSettled }
}

export function bindManagedRunConsumption(run: ManagedSubagentRunSnapshot) {
  const entry = managedSubagentStore().bySessionID.get(run.sessionID)
  if (!entry || entry.parentSessionID !== run.parentSessionID || entry.status !== run.status) return
  // A worktree operation can finish after this child has started another run.
  if (entry.startedAt === run.startedAt && entry.finalMessageID === run.finalMessageID && entry.endedAt === run.endedAt)
    return () => { entry.consumedByParent = true }
}

export async function cancelManagedRun(input: {
  readonly parentSessionID: string
  readonly sessionID: string
  readonly reason?: string
  readonly cancellation?: Partial<ExecutionCancellationOrigin>
}): Promise<{ snapshot: ManagedSubagentRunSnapshot; cancelled: boolean }> {
  const store = managedSubagentStore()
  const entry = resolveManagedRuns(store, input.parentSessionID, new Set([input.sessionID])).get(input.sessionID)
  if (!entry) throw new Error(`Managed subagent '${input.sessionID}' was not found under parent session ${input.parentSessionID}`)
  if (!("handle" in entry)) {
    if (entry.status === "running") throw new Session.BusyError(input.sessionID)
    return { snapshot: entry, cancelled: false }
  }
  const requested = entry.status === "running" && !entry.handle.signal.aborted
  if (entry.status === "running") {
    const reason = input.cancellation?.reason ?? input.reason ?? `Cancelled by parent session ${input.parentSessionID}`
    if (requested) await entry.handle.cancel({ ...input.cancellation, reason })
    if (entry.status === "running") {
      using local = observeSettlements(store, [entry])
      await local.promise
    }
  }
  const snapshot = snapshotsOf([entry])[0]!
  return { snapshot, cancelled: requested && snapshot.status === "aborted" && entry.handle.cancellationReason !== undefined }
}

export function listRunningManagedRunsForParent(
  parentSessionID: string,
): Array<{ readonly sessionID: string; readonly local: boolean }> {
  const store = managedSubagentStore()
  const localRunning = new Map<string, ManagedSubagentEntry>()
  for (const childID of store.byParentID.get(parentSessionID) ?? []) {
    const entry = store.bySessionID.get(childID)
    if (entry?.parentSessionID === parentSessionID && entry.status === "running") {
      localRunning.set(childID, entry)
    }
  }
  const persistedRunning = readPersistedManagedRuns(parentSessionID, undefined, {
    includeRunning: true,
    local: localRunning,
  }).filter((run) => run.status === "running" && !localRunning.has(run.sessionID))
  return [
    ...[...localRunning.keys()].map((sessionID) => ({ sessionID, local: true })),
    ...persistedRunning.map((run) => ({ sessionID: run.sessionID, local: false })),
  ]
}
