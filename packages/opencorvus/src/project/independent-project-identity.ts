import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import {
  Instance,
  reenterActiveInstance,
  runOutsideInstanceContext,
  type ProjectAdmissionResult,
  type ProjectDeletionAdmission,
} from "./instance"

/**
 * Run asynchronous project work under a fresh project lease without
 * inheriting the caller's request, transaction, or post-commit ownership.
 * Persistence, publication and cleanup use identity without initializing new
 * capabilities. Executable work uses runWithInitializedIndependentProject;
 * this primitive establishes identity and lifetime, not execution admission.
 */
export async function runWithIndependentProjectIdentity<R>(input: {
  directory: string
  fn: () => R
}): Promise<Awaited<R>> {
  return await Database.runOutsideContext(() => runOutsideInstanceContext(() => Instance.provideProjectIdentity(input)))
}

/**
 * Scheduled identity scans treat a closing project or process drain as a typed
 * decline so deletion does not produce repeated spurious errors while pending
 * Tasks settle.
 */
export async function tryRunWithIndependentProjectIdentity<R>(input: {
  directory: string
  signal?: AbortSignal
  fn: () => R
}): Promise<ProjectAdmissionResult<R>> {
  return await Database.runOutsideContext(() =>
    runOutsideInstanceContext(() => Instance.tryProvideProjectIdentity(input)),
  )
}

/** Timers can outlive their original request and the start of process or project drain.
 * Only an active, independently leased identity may run a control scan. */
export function projectControlReentry(directory: string) {
  return (fn: () => Promise<void>) =>
    Database.runOutsideContext(() =>
      reenterActiveInstance({
        directory,
        admission: "identity",
        ifProcessClosing: "decline",
        ifProjectClosing: "decline",
        fn,
      }),
    )
}

/**
 * Publish or persist deletion-settlement facts through the exact Project
 * deletion authority. Deletion may reuse an initialized entry or the
 * identity-only entry seeded when admission closes, but must never reopen
 * ordinary discovery or capability initialization.
 */
export async function runWithProjectDeletionIdentity<R>(input: {
  directory: string
  projectDeletionAdmission: ProjectDeletionAdmission
  fn: () => R
}): Promise<Awaited<R>> {
  const result = await Database.runOutsideContext(() =>
    runOutsideInstanceContext(() =>
      Instance.tryProvideActive({
        directory: input.directory,
        projectDeletionAdmission: input.projectDeletionAdmission,
        fn: async () => ({ value: await input.fn() }),
      }),
    ),
  )
  if (result === undefined) {
    throw new Error(
      `Project ${input.projectDeletionAdmission.projectID} deletion requires its admitted identity for ${Filesystem.resolve(input.directory)}`,
    )
  }
  return result.value
}
