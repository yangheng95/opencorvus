import { Instance, reenterActiveInstance, runInstanceBackgroundWork } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"

const log = Log.create({ service: "memory.deadline" })

// A wake holds no serving handle. The durable source rows are checked again
// on every admission, including the first catch-up after process restart.
export function memoryDeadline(name: string) {
  const lifecycle = createInstanceState(
    () => ({ owner: new AbortController(), timer: undefined as ReturnType<typeof setTimeout> | undefined }),
    async (state) => {
      state.owner.abort()
      clearTimeout(state.timer)
    },
    name,
  )
  return (at: number | null, work: (signal: AbortSignal) => Promise<void>) => {
    const state = lifecycle()
    const { directory, project } = Instance
    clearTimeout(state.timer)
    // Also revoke a callback already waiting to reenter the instance.
    state.timer = undefined
    if (at === null || state.owner.signal.aborted) return
    const timer = setTimeout(
      () => {
        if (state.timer !== timer || state.owner.signal.aborted) return
        void Database.runOutsideContext(() =>
          reenterActiveInstance({
            directory,
            signal: state.owner.signal,
            fn: () => {
              if (state.timer !== timer || lifecycle() !== state || Instance.project.id !== project.id) return
              state.timer = undefined
              return runInstanceBackgroundWork(name, work)
            },
          }),
        ).catch((error) => {
          if (!state.owner.signal.aborted) log.warn("Memory wake failed", { name, projectID: project.id, error })
        })
      },
      Math.max(1, Math.min(at - Date.now(), 2_147_483_647)),
    )
    timer.unref?.()
    state.timer = timer
  }
}
