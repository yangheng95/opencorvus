import { Log } from "@/util/log"
import { FifoPermitPool, settledWork } from "@/util/queue"
import { awaitWithAbort } from "@/util/abort"

export const DELIVERY_LEASE_MS = 120_000
export const MAX_DELIVERY_ATTEMPTS = 5
export function deliveryRetryDelay(attempt: number) {
  return Math.min(30_000, 500 * 2 ** Math.max(0, attempt - 1))
}
export const DELIVERY_POLL_INTERVAL_MS = 1_000
const DELIVERY_RECIPIENT_PAGE_SIZE = 32
const DELIVERY_PROJECT_PAGE_SIZE = 32
export const log = Log.create({ service: "scheduler-message-delivery" })
const recipientExecutionPermits = new FifoPermitPool(4)

type DiscoveryWake = { revision: number; changed: ReturnType<typeof Promise.withResolvers<void>> }

// Only admitted keys live in memory. A completed scan stays receptive while
// another recipient runs, so free workers can discover later durable input.
function schedulerDiscovery<T>(input: {
  scan: () => Iterable<T>
  key: (item: T) => string
  signal: AbortSignal
  wake?: DiscoveryWake
}) {
  const active = new Set<string>()
  const wake = input.wake ?? { revision: 0, changed: Promise.withResolvers<void>() }
  function settled(item: T) {
    active.delete(input.key(item))
    wake.changed.resolve()
    wake.changed = Promise.withResolvers<void>()
  }
  async function* items(): AsyncGenerator<T> {
    while (true) {
      input.signal.throwIfAborted()
      const revision = wake.revision
      for (const item of input.scan()) {
        const key = input.key(item)
        if (active.has(key)) continue
        active.add(key)
        yield item
      }
      const rescanAt = Date.now() + DELIVERY_POLL_INTERVAL_MS
      while (revision === wake.revision && active.size > 0 && Date.now() < rescanAt) {
        await new Promise<void>((resolve, reject) => {
          const changed = wake.changed
          let completed = false
          const finish = (aborted: boolean) => {
            if (completed) return
            completed = true
            clearTimeout(timer)
            input.signal.removeEventListener("abort", onAbort)
            if (wake.changed === changed) wake.changed = Promise.withResolvers<void>()
            changed.resolve()
            if (aborted) reject(input.signal.reason)
            else resolve()
          }
          const done = () => finish(false)
          const onAbort = () => finish(true)
          const timer = setTimeout(done, Math.max(1, rescanAt - Date.now()))
          input.signal.addEventListener("abort", onAbort, { once: true })
          void changed.promise.then(done)
          if (input.signal.aborted) onAbort()
        })
      }
      if (revision === wake.revision && active.size === 0) return
    }
  }
  return { items: items(), settled }
}

type RecoveryWake = { inboxID: string; sessionID: string; messageID: string }

export function createMessageFrontier<Wake extends RecoveryWake>(ops: {
  currentProject(): { id: string; worktree: string } | undefined
  drainState(): DiscoveryWake & { lifecycle: AbortController; drain: Promise<void> | undefined }
  runBackground(run: (signal: AbortSignal) => Promise<void>, signal: AbortSignal): Promise<unknown>
  capacity(): Promise<number>
  listUnansweredSchedulerSessionWakes(input: { projectID: string; afterInboxID?: string; limit: number }): Wake[]
  listPendingSchedulerRecipientIDs(input: { actor: "session" | "task"; projectID: string; afterActorID?: string; limit: number }): string[]
  listPendingSchedulerProjectIDs(input: { afterProjectID?: string; limit: number }): string[]
  nextSchedulerDeliveryDueAt(projectID: string, now: number): number | undefined
  drainMissionRecipient(id: string, signal: AbortSignal): Promise<void>
  drainTaskRecipient(id: string, signal: AbortSignal): Promise<void>
  schedulerSessionWakeNeedsRecovery(wake: Wake): boolean
  requireMissionSession(sessionID: string): Promise<{ missionID: string }>
  recover(mission: { missionID: string }, wake: Wake, directory: string, signal: AbortSignal): Promise<void>
  closed(error: unknown): boolean
  recoveryFence(error: unknown): string | undefined
  beforeGlobalPoll(): void | Promise<void>
  getProject(projectID: string): { worktree: string } | undefined
  requestSchedulerMessageDrainForProject(id: string, directory: string, signal: AbortSignal): Promise<void>
}) {
  const { listUnansweredSchedulerSessionWakes, listPendingSchedulerRecipientIDs, listPendingSchedulerProjectIDs,
    drainMissionRecipient, drainTaskRecipient, schedulerSessionWakeNeedsRecovery, nextSchedulerDeliveryDueAt,
    requestSchedulerMessageDrainForProject } = ops

  async function drainSchedulerMessagesForCurrentProject(input?: {
    excludeSessionIDs?: ReadonlySet<string>
    signal?: AbortSignal
  }): Promise<void> {
    const current = ops.currentProject()
    if (!current) return
    const state = ops.drainState()
    state.lifecycle.signal.throwIfAborted()
    input?.signal?.throwIfAborted()
    state.revision += 1
    state.changed.resolve()
    state.changed = Promise.withResolvers<void>()
    // A joining poll owns only its wait; the existing background owner keeps
    // its Project lease until all previously admitted materialization settles.
    if (state.drain) return awaitWithAbort(state.drain, input?.signal)
    let failure: { error: unknown } | undefined
    const ownerSignal = input?.signal ? AbortSignal.any([state.lifecycle.signal, input.signal]) : state.lifecycle.signal
    const drain = ops.runBackground(
      async (signal) => {
        try {
          await drainSchedulerRecipientFrontier({
            projectID: current.id,
            projectWorktree: current.worktree,
            excludeSessionIDs: input?.excludeSessionIDs,
            signal,
            discovery: state,
          })
        } catch (error) {
          failure = { error }
          throw error
        }
      },
      ownerSignal,
    )
      .then(() => {
        if (failure) throw failure.error
        ownerSignal.throwIfAborted()
      })
      .finally(() => {
        if (state.drain === drain) state.drain = undefined
      })
    state.drain = drain
    return drain
  }

  type SchedulerRecipientWorkItem =
    | {
        kind: "wake"
        wake: Wake
      }
    | {
        kind: "session"
        actorID: string
      }
    | {
        kind: "task"
        actorID: string
      }

  function interleaveSchedulerRecipientPages(
    pages: readonly (readonly SchedulerRecipientWorkItem[])[],
  ): SchedulerRecipientWorkItem[] {
    const result: SchedulerRecipientWorkItem[] = []
    const length = Math.max(0, ...pages.map((page) => page.length))
    for (let index = 0; index < length; index += 1) {
      for (const page of pages) {
        const item = page[index]
        if (item) result.push(item)
      }
    }
    return result
  }

  async function drainSchedulerRecipientFrontier(input: {
    projectID: string
    projectWorktree: string
    excludeSessionIDs?: ReadonlySet<string>
    signal: AbortSignal
    discovery: DiscoveryWake
  }): Promise<void> {
    const concurrency = await ops.capacity()
    recipientExecutionPermits.resize(concurrency)
    function* recipients(): Generator<SchedulerRecipientWorkItem> {
      let afterWakeInboxID: string | undefined
      let afterSessionID: string | undefined
      let afterTaskID: string | undefined
      let wakesExhausted = false
      let sessionsExhausted = false
      let tasksExhausted = false
      while (true) {
        const wakes = wakesExhausted
          ? []
          : listUnansweredSchedulerSessionWakes({
              projectID: input.projectID,
              afterInboxID: afterWakeInboxID,
              limit: DELIVERY_RECIPIENT_PAGE_SIZE,
            })
        const sessionIDs = sessionsExhausted
          ? []
          : listPendingSchedulerRecipientIDs({
              actor: "session",
              projectID: input.projectID,
              afterActorID: afterSessionID,
              limit: DELIVERY_RECIPIENT_PAGE_SIZE,
            })
        const taskIDs = tasksExhausted
          ? []
          : listPendingSchedulerRecipientIDs({
              actor: "task",
              projectID: input.projectID,
              afterActorID: afterTaskID,
              limit: DELIVERY_RECIPIENT_PAGE_SIZE,
            })
        wakesExhausted = wakes.length === 0
        sessionsExhausted = sessionIDs.length === 0
        tasksExhausted = taskIDs.length === 0
        if (wakesExhausted && sessionsExhausted && tasksExhausted) return
        const work = interleaveSchedulerRecipientPages([
          wakes
            .filter((wake) => !input.excludeSessionIDs?.has(wake.sessionID))
            .map((wake) => ({ kind: "wake", wake }) satisfies SchedulerRecipientWorkItem),
          sessionIDs
            .filter((sessionID) => !input.excludeSessionIDs?.has(sessionID))
            .map((actorID) => ({ kind: "session", actorID }) satisfies SchedulerRecipientWorkItem),
          taskIDs.map((actorID) => ({ kind: "task", actorID }) satisfies SchedulerRecipientWorkItem),
        ])
        afterWakeInboxID = wakes.at(-1)?.inboxID ?? afterWakeInboxID
        afterSessionID = sessionIDs.at(-1) ?? afterSessionID
        afterTaskID = taskIDs.at(-1) ?? afterTaskID
        yield* work
      }
    }
    const discovery = schedulerDiscovery({
      scan: recipients,
      key: (item: SchedulerRecipientWorkItem) =>
        item.kind === "wake" ? `session:${item.wake.sessionID}` : `${item.kind}:${item.actorID}`,
      signal: input.signal,
      wake: input.discovery,
    })
    let failure: { error: unknown } | undefined
    await settledWork({
      concurrency,
      items: discovery.items,
      signal: input.signal,
      onSettled: (result) => {
        if (result.status === "rejected") failure ??= { error: result.reason }
      },
      run: (item) =>
        recipientExecutionPermits
          .run(async () => {
            if (item.kind === "session") return drainMissionRecipient(item.actorID, input.signal)
            if (item.kind === "task") return drainTaskRecipient(item.actorID, input.signal)
            const { wake } = item
            try {
              if (!schedulerSessionWakeNeedsRecovery(wake)) return
            } catch (error) {
              log.error("scheduler wake recovery validation failed", { projectID: input.projectID, ...wake, error })
              throw error
            }
            const mission = await ops.requireMissionSession(wake.sessionID)
            try {
              await ops.recover(mission, wake, input.projectWorktree, input.signal)
            } catch (error) {
              if (ops.closed(error)) return
              const recoveryMessageID = ops.recoveryFence(error)
              if (recoveryMessageID !== undefined) {
                log.info("deferred scheduler wake recovery behind Mission process recovery fence", {
                  sessionID: wake.sessionID,
                  inboxID: wake.inboxID,
                  messageID: wake.messageID,
                  recoveryMessageID,
                })
                return
              }
              throw error
            }
          }, input.signal)
          .finally(() => discovery.settled(item)),
    })
    if (failure) throw failure.error
  }

  async function pollSchedulerMessageDeliveries(signal: AbortSignal): Promise<void> {
    await ops.beforeGlobalPoll()
    const concurrency = await ops.capacity()
    function* projects(): Generator<string> {
      let afterProjectID: string | undefined
      while (true) {
        const projectIDs = listPendingSchedulerProjectIDs({
          afterProjectID,
          limit: DELIVERY_PROJECT_PAGE_SIZE,
        })
        if (projectIDs.length === 0) return
        afterProjectID = projectIDs.at(-1)
        yield* projectIDs
      }
    }
    const discovery = schedulerDiscovery({ scan: projects, key: (projectID) => projectID, signal })
    let failure: { error: unknown } | undefined
    await settledWork({
      concurrency,
      items: discovery.items,
      signal,
      onSettled: (result) => {
        if (result.status === "rejected") failure ??= { error: result.reason }
      },
      run: async (projectID) => {
        try {
          const now = Date.now()
          const dueAt = nextSchedulerDeliveryDueAt(projectID, now)
          if ((dueAt === undefined || dueAt > now) && !listUnansweredSchedulerSessionWakes({ projectID, limit: 1 }).length) return
          const project = ops.getProject(projectID)
          if (project) await requestSchedulerMessageDrainForProject(projectID, project.worktree, signal)
        } finally {
          discovery.settled(projectID)
        }
      },
    })
    if (failure) throw failure.error
    if (signal.aborted) throw signal.reason
  }

  return { drainSchedulerMessagesForCurrentProject, pollSchedulerMessageDeliveries }
}
