import { projectExecution } from "@/application/execution"
import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { Instance, runOutsideInstanceContext, type ProjectAdmissionResult } from "./instance"

export async function provideInitializedProjectExecution<R>(input: {
  directory: string
  signal?: AbortSignal
  fn: () => R
}): Promise<Awaited<R>> {
  const InstanceBootstrap = await projectExecution.get().initialize()
  return await Instance.provide({
    directory: Filesystem.resolve(input.directory),
    signal: input.signal,
    fn: () => {
      // Initialization can outlive admission. Once started, the caller owns
      // settlement and needs the result even if a stop races its return.
      input.signal?.throwIfAborted()
      return input.fn()
    },
    init: InstanceBootstrap,
  })
}

/**
 * Run an executable project lifecycle under a fresh, fully initialized lease.
 * Session loops and ingress recovery use this owner because a process restart
 * leaves the Instance cache empty even though their durable database rows
 * remain runnable. Identity-only owners stay reserved for persistence,
 * publication, and cleanup paths that do not execute project capabilities.
 */
export async function runWithInitializedIndependentProject<R>(input: {
  directory: string
  signal?: AbortSignal
  fn: () => R
}): Promise<Awaited<R>> {
  const directory = Filesystem.resolve(input.directory)
  return await Database.runOutsideContext(() =>
    runOutsideInstanceContext(() =>
      provideInitializedProjectExecution({ directory, signal: input.signal, fn: input.fn }),
    ),
  )
}

/**
 * Scheduled recovery and reconciliation loops treat a closing project or
 * process drain as a typed decline rather than an operational error.
 */
export async function tryRunWithInitializedIndependentProject<R>(input: {
  directory: string
  signal?: AbortSignal
  fn: () => R
}): Promise<ProjectAdmissionResult<R>> {
  const directory = Filesystem.resolve(input.directory)
  return await Database.runOutsideContext(() =>
    runOutsideInstanceContext(async () => {
      const InstanceBootstrap = await projectExecution.get().initialize()
      return await Instance.tryProvide({
        directory,
        signal: input.signal,
        fn: () => {
          input.signal?.throwIfAborted()
          return input.fn()
        },
        init: InstanceBootstrap,
      })
    }),
  )
}
