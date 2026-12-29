import { memoryDeadline } from "./deadline"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import { Config } from "@/config/config"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Event as EngineEvent } from "@/engine/model"
import { Instance, reenterActiveInstance, runInstanceBackgroundWork } from "@/project/instance"
import { Project } from "@/project/project"
import { createInstanceState } from "@/project/instance-state"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { Database, and, eq, isNull } from "@/storage/db"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import { GlobalUserMemory } from "./global-user-memory"
import { ProjectMemoryOrganizer } from "./project-memory-organizer"
import { SessionRolloutMemory } from "./rollout-summary"
import { WelcomeSuggestions } from "./welcome-suggestions"

const log = Log.create({ service: "memory.cross-session" })

const DEFAULT_ROLLOUT_IDLE_MS = 15_000
const STARTUP_CATCHUP_DELAY_MS = 2_500
const ROOT_SESSION_KINDS = new Set(["assistant", "root", "mission"])

const scheduleExtraction = memoryDeadline("cross-session-memory.extraction")
const syncLocks = new Map<string, Promise<unknown>>()
const scheduledSyncs = new Map<
  string,
  {
    again: boolean
    minIdleMs: number
    sessionID?: string
    excludeSessionID?: string
  }
>()

const lifecycle = createInstanceState(
  () => ({
    unsub: undefined as (() => void) | undefined,
    owner: new AbortController(),
    debounceTimers: new Map<string, ReturnType<typeof setTimeout>>(),
    startupTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  }),
  async (state) => {
    state.owner.abort()
    if (state.startupTimer) {
      clearTimeout(state.startupTimer)
      state.startupTimer = undefined
    }
    for (const timer of state.debounceTimers.values()) {
      clearTimeout(timer)
    }
    state.debounceTimers.clear()
    state.unsub?.()
  },
  "cross-session-memory-coordinator",
)

function isEligibleRootSession(projectID: string, sessionID: string): boolean {
  const row = Database.use((db) =>
    db
      .select({ kind: SessionTable.kind, parentID: SessionTable.parent_id, projectID: SessionTable.project_id })
      .from(SessionTable)
      .where(and(eq(SessionTable.id, sessionID), isNull(SessionTable.parent_id)))
      .get(),
  )
  return Boolean(row && row.projectID === projectID && ROOT_SESSION_KINDS.has(row.kind))
}

function resolveTaskRootSessionID(projectID: string, taskID: string): string | undefined {
  const row = Database.use((db) =>
    db
      .select({ sessionID: EngineTaskTable.session_id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, taskID))
      .get(),
  )
  if (!row?.sessionID) return undefined
  return isEligibleRootSession(projectID, row.sessionID) ? row.sessionID : undefined
}

export namespace CrossSessionMemoryCoordinator {
  export interface SyncResult {
    projectID: string
    extraction: Awaited<ReturnType<typeof SessionRolloutMemory.extractEligibleForProject>>
    projectMemory: { status: string; revision: number }
    globalMemory: { status: string; revision: number }
  }

  /**
   * Synchronously coordinate Phase 1 session rollout extraction followed by
   * Phase 2 Project MEMORY.MD and Global USER_MEMORY.MD incremental consolidation.
   */
  export async function syncProject(input?: {
    projectID?: string
    sessionID?: string
    excludeSessionID?: string
    minIdleMs?: number
    abort?: AbortSignal
  }): Promise<SyncResult> {
    const projectID = input?.projectID ?? Instance.project.id
    if (Project.isReplay(projectID)) throw new Error("Cross-session memory requires a registered project")
    return withKeyedLock(
      syncLocks,
      projectID,
      async () => {
        input?.abort?.throwIfAborted()
        const extraction = await SessionRolloutMemory.extractEligibleForProject({
          projectID,
          sessionID: input?.sessionID,
          excludeSessionID: input?.excludeSessionID,
          minIdleMs: input?.minIdleMs,
          schedule: (at, minIdleMs) => {
            if (projectID !== Instance.project.id) return
            scheduleExtraction(at, async () => scheduleBackgroundSync({ projectID, minIdleMs }))
          },
          abort: input?.abort,
        })
        input?.abort?.throwIfAborted()

        const organized = await ProjectMemoryOrganizer.run({ projectID, abort: input?.abort, automatic: true })
        input?.abort?.throwIfAborted()
        if (organized.status !== "idle") {
          const { status, revision } = GlobalUserMemory.read()
          return {
            projectID,
            extraction,
            projectMemory: { status: organized.status, revision: organized.revision },
            globalMemory: { status, revision },
          }
        }
        let globalOrganized: Awaited<ReturnType<typeof GlobalUserMemory.organize>>
        try {
          globalOrganized = await GlobalUserMemory.organize({
            sessionID: input?.sessionID,
            abort: input?.abort,
            automatic: true,
          })
        } catch (error) {
          if (input?.abort?.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error
          log.warn("Global USER_MEMORY.MD organization failed during project sync; returning settled project state", {
            projectID,
            error: error instanceof Error ? error.message : String(error),
          })
          const snapshot = GlobalUserMemory.read()
          globalOrganized = {
            status: snapshot.status,
            revision: snapshot.revision,
          }
        }

        return {
          projectID,
          extraction,
          projectMemory: { status: organized.status, revision: organized.revision },
          globalMemory: {
            status: globalOrganized.status,
            revision: globalOrganized.revision,
          },
        }
      },
      10 * 60_000,
      input?.abort,
    )
  }

  export function scheduleBackgroundSync(input: {
    projectID: string
    minIdleMs: number
    sessionID?: string
    excludeSessionID?: string
  }): void {
    if (Project.isReplay(input.projectID)) return
    const existing = scheduledSyncs.get(input.projectID)
    if (existing) {
      existing.again = true
      existing.minIdleMs = Math.min(existing.minIdleMs, input.minIdleMs)
      // Broaden scope to project-wide when different sessions coalesce.
      if (existing.sessionID !== input.sessionID) {
        existing.sessionID = undefined
      }
      if (existing.excludeSessionID !== input.excludeSessionID) {
        existing.excludeSessionID = undefined
      }
      return
    }

    const entry = {
      again: false,
      minIdleMs: input.minIdleMs,
      sessionID: input.sessionID,
      excludeSessionID: input.excludeSessionID,
    }
    scheduledSyncs.set(input.projectID, entry)
    const clear = () => {
      if (scheduledSyncs.get(input.projectID) === entry) {
        scheduledSyncs.delete(input.projectID)
      }
    }

    try {
      void Database.runOutsideContext(() =>
        runInstanceBackgroundWork(`cross-session-memory.sync:${input.projectID}`, async (signal) => {
          try {
            do {
              entry.again = false
              const currentMinIdleMs = entry.minIdleMs
              const currentSessionID = entry.sessionID
              const currentExcludeID = entry.excludeSessionID
              try {
                await syncProject({
                  projectID: input.projectID,
                  sessionID: currentSessionID,
                  excludeSessionID: currentExcludeID,
                  minIdleMs: currentMinIdleMs,
                  abort: signal,
                })
                if (!signal.aborted) {
                  await WelcomeSuggestions.warmExistingCachesForProject({
                    projectID: input.projectID,
                    abort: signal,
                  })
                }
              } catch (error) {
                if (signal.aborted) return
                log.warn("background cross-session memory sync failed", {
                  projectID: input.projectID,
                  error: error instanceof Error ? error.message : String(error),
                })
              }
            } while (entry.again && !signal.aborted)
          } finally {
            clear()
          }
        }),
      ).finally(clear)
    } catch (error) {
      clear()
      throw error
    }
  }

  function scheduleDebouncedSessionExtraction(input: {
    directory: string
    projectID: string
    sessionID: string
  }): void {
    const state = lifecycle()
    if (state.owner.signal.aborted) return
    const existing = state.debounceTimers.get(input.sessionID)
    if (existing) clearTimeout(existing)

    void (async () => {
      const cfg = await Config.get().catch(() => undefined)
      const memCfg = cfg?.experimental?.memory
      if (memCfg?.enabled === false || memCfg?.rollout_extraction === false) return
      const idleMs = memCfg?.rollout_idle_ms ?? DEFAULT_ROLLOUT_IDLE_MS
      if (state.owner.signal.aborted) return

      const prev = state.debounceTimers.get(input.sessionID)
      if (prev) clearTimeout(prev)

      const timer = setTimeout(() => {
        if (state.debounceTimers.get(input.sessionID) === timer) {
          state.debounceTimers.delete(input.sessionID)
        }
        if (state.owner.signal.aborted) return
        void Database.runOutsideContext(() =>
          reenterActiveInstance({
            directory: input.directory,
            signal: state.owner.signal,
            fn: () => {
              if (state.owner.signal.aborted || Instance.project.id !== input.projectID) return
              scheduleBackgroundSync({
                projectID: input.projectID,
                sessionID: input.sessionID,
                minIdleMs: idleMs,
              })
            },
          }),
        ).catch((error) => {
          if (!state.owner.signal.aborted) {
            log.warn("debounced rollout extraction wake failed", {
              projectID: input.projectID,
              sessionID: input.sessionID,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        })
      }, Math.max(100, idleMs))
      timer.unref?.()
      state.debounceTimers.set(input.sessionID, timer)
    })()
  }

  export function init(): void {
    if (Project.isReplay(Instance.project.id)) return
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
        Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
          if (SessionStatus.isExecuting(properties.status)) {
            const pendingTimer = state.debounceTimers.get(properties.sessionID)
            if (pendingTimer) {
              clearTimeout(pendingTimer)
              state.debounceTimers.delete(properties.sessionID)
            }
            return
          }
          if (properties.status.type !== "idle" && properties.status.type !== "terminal") return
          if (!isEligibleRootSession(projectID, properties.sessionID)) return
          scheduleDebouncedSessionExtraction({
            directory,
            projectID,
            sessionID: properties.sessionID,
          })
        }),
      )

      unsubs.push(
        Bus.subscribe(EngineEvent.TaskSettled, ({ properties }) => {
          const rootSessionID = resolveTaskRootSessionID(projectID, properties.taskID)
          if (!rootSessionID) return
          scheduleDebouncedSessionExtraction({
            directory,
            projectID,
            sessionID: rootSessionID,
          })
        }),
      )

      unsubs.push(
        Bus.subscribe(Session.Event.Created, ({ properties }) => {
          const info = properties.info
          if (info.projectID !== projectID || info.parentID || !ROOT_SESSION_KINDS.has(info.kind)) return
          // Near-real-time handoff: immediately catch up any finished sibling sessions without waiting for debounce.
          scheduleBackgroundSync({
            projectID,
            minIdleMs: 0,
            excludeSessionID: info.id,
          })
        }),
      )

      unsubs.push(
        Bus.subscribe(Session.Event.Deleted, ({ properties }) => {
          const info = properties.info
          if (info.projectID !== projectID || info.parentID) return
          // Run surgical forgetting when a root session is deleted.
          scheduleBackgroundSync({
            projectID,
            minIdleMs: 0,
          })
        }),
      )

      unsubs.push(
        Bus.subscribe(Session.Event.ConfigChanged, ({ properties }) => {
          SessionRolloutMemory.clearMissingModelSuppression(projectID, properties.sessionID)
          scheduleBackgroundSync({
            projectID,
            minIdleMs: 0,
          })
        }),
      )

      const projectConfigListener = () => {
        SessionRolloutMemory.clearMissingModelSuppression(projectID)
        scheduleBackgroundSync({
          projectID,
          minIdleMs: 0,
        })
      }
      GlobalBus.on("event", projectConfigListener, {
        matches: (event) => event.directory === directory && event.payload?.type === Config.Event.ProjectChanged.type,
      })
      unsubs.push(() => GlobalBus.off("event", projectConfigListener))

      const startupTimer = setTimeout(() => {
        if (state.startupTimer === startupTimer) state.startupTimer = undefined
        if (state.owner.signal.aborted) return
        void Database.runOutsideContext(() =>
          reenterActiveInstance({
            directory,
            signal: state.owner.signal,
            fn: () => {
              if (state.owner.signal.aborted || Instance.project.id !== projectID) return
              scheduleBackgroundSync({
                projectID,
                minIdleMs: 0,
              })
            },
          }),
        ).catch((error) => {
          if (!state.owner.signal.aborted) {
            log.warn("startup rollout catch-up failed", {
              projectID,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        })
      }, STARTUP_CATCHUP_DELAY_MS)
      startupTimer.unref?.()
      state.startupTimer = startupTimer
    } catch (error) {
      if (state.unsub === dispose) state.unsub = undefined
      dispose()
      throw error
    }
  }
}
