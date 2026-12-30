import { Log } from "../util/log"
import { SchedulerTaskOwner } from "./task-owner"

class SchedulerDisposalInactivityError extends Error {
  override readonly name = "SchedulerDisposalInactivityError"

  constructor(
    public readonly taskIDs: readonly string[],
    public readonly inactivityTimeoutMilliseconds: number,
  ) {
    super(
      `scheduler made no disposal progress for ${inactivityTimeoutMilliseconds}ms; ` +
        `${taskIDs.length} task(s) remain active: ${taskIDs.join(", ")}`,
    )
  }
}

export class SchedulerTaskTimeoutError extends Error {
  override readonly name = "SchedulerTaskTimeoutError"

  constructor(
    public readonly taskID: string,
    public readonly timeoutMilliseconds: number,
  ) {
    super(`scheduled task "${taskID}" exceeded its per-run timeout of ${timeoutMilliseconds}ms`)
  }
}

export namespace Scheduler {
  const log = Log.create({ service: "scheduler" })

  export const DEFAULT_RUN_TIMEOUT_MILLISECONDS = 5 * 60_000
  const SKIP_WARN_REPEAT_INTERVAL_MILLISECONDS = 60_000

  export type Task = {
    id: string
    interval: number
    runAtStart: boolean
    /**
     * Optional delay in milliseconds before the initial `runAtStart` execution.
     * Lets startup maintenance tasks defer behind interactive cold-start work
     * while remaining owned and cancelled by Scheduler disposal.
     */
    initialDelayMs?: number
    /**
     * Per-run timeout in milliseconds. Defaults to DEFAULT_RUN_TIMEOUT_MILLISECONDS.
     * Pass `null` explicitly only for long-lived orchestrator polls that enforce
     * their own internal progress/inactivity fences.
     */
    runTimeoutMs?: number | null
    run: (signal: AbortSignal, lifecycleSignal: AbortSignal) => Promise<void>
  }

  type ActiveRunState = {
    startedAt: number
    skippedTicks: number
    lastSkipWarnAt?: number
    timedOut: boolean
  }

  type Timer = ReturnType<typeof setInterval>
  type InitialTimer = ReturnType<typeof setTimeout>
  type Entry = {
    tasks: Map<string, Task>
    timers: Map<string, Timer>
    initialTimers: Map<string, InitialTimer>
    active: Map<Promise<void>, string>
    activeByTask: Map<string, Promise<void>>
    activeState: Map<string, ActiveRunState>
    starting: Map<string, Promise<void>>
    startingAt: Map<string, number>
    coalesced: Set<string>
    lifecycle: AbortController
    disposal?: Promise<void>
  }

  const createEntry = (): Entry => {
    const tasks = new Map<string, Task>()
    const timers = new Map<string, Timer>()
    const initialTimers = new Map<string, InitialTimer>()
    const active = new Map<Promise<void>, string>()
    return {
      tasks,
      timers,
      initialTimers,
      active,
      activeByTask: new Map(),
      activeState: new Map(),
      starting: new Map(),
      startingAt: new Map(),
      coalesced: new Set(),
      lifecycle: new AbortController(),
    }
  }

  let shared = createEntry()
  let globalSettlementGate: symbol | undefined

  /**
   * Register one recurring task.
   *
   * There used to be an optional `scope` selecting between this registry and a
   * per-project-instance one, with opposite semantics for a repeated id —
   * silently ignored here, silently replaced there. Every registration in the
   * repository passed `"global"`, so the instance registry could never hold a
   * task; it and its disposal path are gone.
   */
  export function register(task: Task) {
    if (!Number.isInteger(task.interval) || task.interval <= 0) {
      throw new Error(`Invalid scheduler interval ${task.interval} for task "${task.id}"`)
    }
    if (
      task.initialDelayMs !== undefined &&
      (!Number.isInteger(task.initialDelayMs) || task.initialDelayMs < 0)
    ) {
      throw new Error(`Invalid scheduler initial delay ${task.initialDelayMs} for task "${task.id}"`)
    }
    if (
      task.runTimeoutMs !== undefined &&
      task.runTimeoutMs !== null &&
      (!Number.isInteger(task.runTimeoutMs) || task.runTimeoutMs <= 0)
    ) {
      throw new Error(`Invalid scheduler per-run timeout ${task.runTimeoutMs} for task "${task.id}"`)
    }
    const entry = shared
    // An admitted project may finish mounting shared services while this generation drains.
    // Timers are cleared before active owners finish, but the registered tasks still belong to this generation.
    if (entry.tasks.has(task.id)) return
    if (globalSettlementGate) {
      throw new Error(`Cannot register scheduled task "${task.id}" while the scheduler is settling`)
    }
    if (entry.lifecycle.signal.aborted) {
      throw new Error(`Cannot register scheduled task "${task.id}" while the scheduler is disposing`)
    }
    install(entry, task, task.runAtStart)
  }

  function install(entry: Entry, task: Task, runAtStart: boolean) {
    entry.tasks.set(task.id, task)
    if (runAtStart) {
      if (task.initialDelayMs && task.initialDelayMs > 0) {
        const initialTimer = setTimeout(() => {
          if (entry.initialTimers.get(task.id) === initialTimer) {
            entry.initialTimers.delete(task.id)
          }
          requestStart(entry, task)
        }, task.initialDelayMs)
        initialTimer.unref()
        entry.initialTimers.set(task.id, initialTimer)
      } else {
        requestStart(entry, task)
      }
    }
    const timer = setInterval(() => {
      requestStart(entry, task)
    }, task.interval)
    timer.unref()
    entry.timers.set(task.id, timer)
  }

  export const DEFAULT_DISPOSAL_INACTIVITY_TIMEOUT_MILLISECONDS = 60_000

  export async function disposeGlobal(options?: { inactivityTimeoutMilliseconds?: number }) {
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("global scheduler disposal")
    const entry = shared
    await disposeEntry(entry, options?.inactivityTimeoutMilliseconds)
    if (shared === entry && !globalSettlementGate) shared = createEntry()
  }

  export function acquireGlobalSettlementGate(): Disposable & { commit(): void; restored(): Promise<void> } {
    if (globalSettlementGate) throw new Error("Global scheduler settlement is already in progress")
    const token = Symbol("global-scheduler-settlement")
    const entry = shared
    const registeredTasks = [...entry.tasks.values()]
    let committed = false
    let restoration = Promise.resolve()
    globalSettlementGate = token
    return {
      restored: () => restoration,
      commit() {
        if (globalSettlementGate !== token) {
          throw new Error("Global scheduler settlement gate is no longer authoritative")
        }
        committed = true
      },
      [Symbol.dispose]() {
        if (globalSettlementGate !== token) return
        const restore = () => {
          if (globalSettlementGate !== token) return
          globalSettlementGate = undefined
          if (shared !== entry || !entry.lifecycle.signal.aborted) return
          shared = createEntry()
          if (!committed) {
            for (const task of registeredTasks) install(shared, task, false)
          }
        }
        if (entry.disposal) {
          restoration = entry.disposal.then(restore)
          void restoration.catch((error) => {
            log.error("global scheduler rollback could not reach physical idle", { error })
          })
          return
        }
        restore()
      },
    }
  }

  function requestStart(entry: Entry, task: Task) {
    if (entry.lifecycle.signal.aborted) return
    if (entry.tasks.get(task.id) !== task) return
    if (entry.starting.has(task.id) || entry.activeByTask.has(task.id)) {
      entry.coalesced.add(task.id)
      const now = Date.now()
      const state = entry.activeState.get(task.id)
      if (state) {
        state.skippedTicks += 1
        if (
          state.lastSkipWarnAt === undefined ||
          now - state.lastSkipWarnAt >= Math.max(task.interval, SKIP_WARN_REPEAT_INTERVAL_MILLISECONDS)
        ) {
          state.lastSkipWarnAt = now
          log.warn("scheduled task tick skipped while previous run is still active", {
            id: task.id,
            state: "active",
            elapsedMs: now - state.startedAt,
            skippedTicks: state.skippedTicks,
            intervalMs: task.interval,
            timedOut: state.timedOut,
          })
        }
      } else {
        const startingAt = entry.startingAt.get(task.id) ?? now
        log.warn("scheduled task tick skipped while previous run is acquiring runtime owner", {
          id: task.id,
          state: "starting",
          elapsedMs: now - startingAt,
          intervalMs: task.interval,
        })
      }
      return
    }
    entry.coalesced.delete(task.id)
    const request: Promise<void> = import("../project/instance").then(({ runOutsideInstanceContext }) =>
      runOutsideInstanceContext(() => start(entry, task)),
    )
    entry.starting.set(task.id, request)
    entry.startingAt.set(task.id, Date.now())
    void request
      .catch((error) => {
        log.error("scheduled task could not acquire its runtime owner", { id: task.id, error })
      })
      .finally(() => {
        if (entry.starting.get(task.id) === request) {
          entry.starting.delete(task.id)
          entry.startingAt.delete(task.id)
        }
      })
  }

  function start(entry: Entry, task: Task): Promise<void> {
    entry.starting.delete(task.id)
    entry.startingAt.delete(task.id)
    if (entry.lifecycle.signal.aborted) return Promise.resolve()
    if (entry.tasks.get(task.id) !== task) return Promise.resolve()
    const current = entry.activeByTask.get(task.id)
    if (current) {
      entry.coalesced.add(task.id)
      return current
    }
    let begin!: () => void
    const ownershipEstablished = new Promise<void>((resolve) => {
      begin = resolve
    })
    const runState: ActiveRunState = {
      startedAt: Date.now(),
      skippedTicks: 0,
      timedOut: false,
    }
    let active!: Promise<void>
    active = SchedulerTaskOwner.provide({ taskID: task.id }, async () => {
      await ownershipEstablished
      await run(task, entry.lifecycle.signal, runState)
    }).finally(() => {
      entry.active.delete(active)
      if (entry.activeByTask.get(task.id) === active) {
        entry.activeByTask.delete(task.id)
        entry.activeState.delete(task.id)
      }
      if (entry.coalesced.delete(task.id) && !entry.lifecycle.signal.aborted && entry.tasks.get(task.id) === task) {
        requestStart(entry, task)
      }
    })
    entry.active.set(active, task.id)
    entry.activeByTask.set(task.id, active)
    entry.activeState.set(task.id, runState)
    begin()
    return active
  }

  function disposeEntry(entry: Entry, inactivityTimeoutMilliseconds = DEFAULT_DISPOSAL_INACTIVITY_TIMEOUT_MILLISECONDS): Promise<void> {
    SchedulerTaskOwner.assertCanStartLifecycleDisposal("scheduler disposal")
    if (!Number.isInteger(inactivityTimeoutMilliseconds) || inactivityTimeoutMilliseconds <= 0) {
      throw new Error(`Invalid scheduler disposal inactivity timeout ${inactivityTimeoutMilliseconds}`)
    }
    if (!entry.disposal) {
      entry.lifecycle.abort(new Error("scheduler is disposing"))
      for (const timer of entry.initialTimers.values()) {
        clearTimeout(timer)
      }
      entry.initialTimers.clear()
      for (const timer of entry.timers.values()) {
        clearInterval(timer)
      }
      entry.timers.clear()
      const acquiringTaskIDs = [...entry.starting.keys()]
      if (acquiringTaskIDs.length > 0) {
        log.info("waiting for scheduled task runtime acquisition", { taskIDs: acquiringTaskIDs })
      }
      const activeTaskIDs = [...entry.active.values()]
      if (activeTaskIDs.length > 0) log.info("waiting for active scheduled tasks", { taskIDs: activeTaskIDs })
      entry.disposal = waitForPhysicalIdle(entry).then(() => {
        entry.active.clear()
        entry.activeByTask.clear()
        entry.activeState.clear()
        entry.starting.clear()
        entry.startingAt.clear()
        entry.coalesced.clear()
        entry.disposal = undefined
      })
    }
    return waitForPhysicalIdle(entry, inactivityTimeoutMilliseconds).then(() => entry.disposal)
  }

  async function waitForPhysicalIdle(entry: Entry, inactivityTimeoutMilliseconds?: number): Promise<void> {
    for (;;) {
      const pending = [...entry.starting.values(), ...entry.active.keys()]
      if (pending.length === 0) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          ...pending.map((operation) => operation.then(() => undefined, () => undefined)),
          ...(inactivityTimeoutMilliseconds === undefined ? [] : [new Promise<void>((_, reject) => {
            timer = setTimeout(() => {
              const taskIDs = [...new Set([...entry.starting.keys(), ...entry.active.values()])]
              reject(new SchedulerDisposalInactivityError(taskIDs, inactivityTimeoutMilliseconds))
            }, inactivityTimeoutMilliseconds)
          })]),
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  }

  async function run(task: Task, lifecycleSignal: AbortSignal, runState: ActiveRunState) {
    log.debug("run", { id: task.id })
    const timeoutMs = task.runTimeoutMs === undefined ? DEFAULT_RUN_TIMEOUT_MILLISECONDS : task.runTimeoutMs
    let runController: AbortController | undefined
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
    let signal = lifecycleSignal
    if (timeoutMs !== null) {
      runController = new AbortController()
      signal = AbortSignal.any([lifecycleSignal, runController.signal])
      timeoutTimer = setTimeout(() => {
        runState.timedOut = true
        const error = new SchedulerTaskTimeoutError(task.id, timeoutMs)
        log.error("scheduled task run timed out", { id: task.id, timeoutMs })
        runController!.abort(error)
      }, timeoutMs)
      timeoutTimer.unref?.()
    }
    try {
      await task.run(signal, lifecycleSignal).catch((error) => {
        if (lifecycleSignal.aborted && error === lifecycleSignal.reason) return
        if (runController?.signal.aborted && error === runController.signal.reason) return
        log.error("run failed", { id: task.id, error })
      })
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer)
    }
  }
}
