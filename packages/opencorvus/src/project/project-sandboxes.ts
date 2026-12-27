import { acquireRegistrationAdmissions, capturePhysicalRegistrationAuthority } from "./registration-authority"
import { Filesystem } from "../util/filesystem"
import { Database, NotFoundError, eq } from "../storage/db"
import { ProjectTable } from "./project.sql"
import { GlobalBus } from "@/bus/global"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { addSandboxRow, findByRegisteredDirectory, removeSandboxRows } from "./project-registry"
import {
  DirectoryOccurrenceChangedError,
  Event,
  ExecutionDirectoryNotGitError,
  ExecutionDirectoryProjectConflictError,
  type Info,
} from "./project-contracts"
import { isGitRepo } from "./project-identity"

export async function addSandbox(id: string, directory: string) {
  const target = Filesystem.resolve(directory)
  return addSandboxWithValidation(id, target)
}

async function addSandboxWithValidation(id: string, target: string, validate?: () => void | Promise<void>) {
  const discoveredOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
  const physicalRegistration = await capturePhysicalRegistrationAuthority(id, [target])
  const inherited = ProjectDirectoryAdmission.current()
  if (inherited && inherited.directoryKey === discoveredOccurrence.directoryKey) {
    await physicalRegistration.revalidate()
    const admittedOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
    if (!ProjectDirectoryAdmission.sameOccurrence(discoveredOccurrence, admittedOccurrence)) {
      throw new DirectoryOccurrenceChangedError({
        directory: target,
        message: `Project sandbox occurrence changed during inherited durable admission: ${target}`,
      })
    }
    await validate?.()
    let result!: Info
    Database.immediateTransaction((db) => {
      ProjectDirectoryAdmission.assertOwned(db, inherited)
      result = addSandboxRow(db, id, target)
    })
    GlobalBus.emit("event", {
      payload: { type: Event.Updated.type, properties: result },
    })
    return result
  }
  return ProjectDirectoryAdmission.run(async () => {
    const registrations = await acquireRegistrationAdmissions([target])
    let settled = false
    try {
      await physicalRegistration.revalidate()
      const admittedOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
      if (!ProjectDirectoryAdmission.sameOccurrence(discoveredOccurrence, admittedOccurrence)) {
        throw new DirectoryOccurrenceChangedError({
          directory: target,
          message: `Project sandbox occurrence changed while registration waited for admission: ${target}`,
        })
      }
      await validate?.()
      let result!: Info
      ProjectDirectoryAdmission.settleMany(registrations, (db) => {
        result = addSandboxRow(db, id, target)
      })
      settled = true
      GlobalBus.emit("event", {
        payload: {
          type: Event.Updated.type,
          properties: result,
        },
      })
      return result
    } finally {
      if (!settled) ProjectDirectoryAdmission.settleMany(registrations, () => undefined)
    }
  })
}

/**
 * Bind a Task execution repository to an existing durable project namespace.
 * Registration is explicit and exclusive: Project discovery may then project
 * this directory as the project's sandbox without re-identifying a nested
 * standalone clone as a second storage project.
 */
export async function registerExecutionDirectory(
  projectID: string,
  directory: string,
  admission?: ProjectDirectoryAdmission.Token,
) {
  const target = Filesystem.resolve(directory)
  const ownerExists = Database.use((db) =>
    db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get(),
  )
  if (!ownerExists) throw new NotFoundError({ message: `Project not found: ${projectID}` })
  const registered = findByRegisteredDirectory(target)
  if (registered) {
    if (registered.project.id !== projectID) {
      throw new ExecutionDirectoryProjectConflictError({
        directory: target,
        projectID: registered.project.id,
        expectedProjectID: projectID,
        message: `Task execution directory ${target} belongs to project ${registered.project.id}, expected ${projectID}`,
      })
    }
    if (admission) {
      ProjectDirectoryAdmission.assertOwnedNow(admission)
      if (!(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, target))) {
        throw new DirectoryOccurrenceChangedError({
          directory: target,
          message: `Task execution directory occurrence changed during durable admission: ${target}`,
        })
      }
    }
    return target
  }
  if (admission) {
    if (!isGitRepo(target)) {
      throw new ExecutionDirectoryNotGitError({
        directory: target,
        message: `Task execution directory is not a Git repository (${target}).`,
      })
    }
    if (!(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, target))) {
      throw new DirectoryOccurrenceChangedError({
        directory: target,
        message: `Task execution directory occurrence changed before durable registration: ${target}`,
      })
    }
    const physicalRegistration = await capturePhysicalRegistrationAuthority(projectID, [target])
    await physicalRegistration.revalidate()
    const admittedOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
    if (
      !admission.occurrence ||
      !ProjectDirectoryAdmission.sameOccurrence(admission.occurrence, admittedOccurrence)
    ) {
      throw new DirectoryOccurrenceChangedError({
        directory: target,
        message: `Task execution directory occurrence changed during durable admission: ${target}`,
      })
    }
    let result!: Info
    Database.immediateTransaction((db) => {
      ProjectDirectoryAdmission.assertOwned(db, admission)
      result = addSandboxRow(db, projectID, target)
    })
    GlobalBus.emit("event", {
      payload: { type: Event.Updated.type, properties: result },
    })
    return target
  }
  await addSandboxWithValidation(projectID, target, () => {
    if (!isGitRepo(target)) throw new Error(`Task execution directory is not a git repository: ${target}`)
  })
  return target
}

export async function removeSandbox(id: string, directory: string) {
  return Database.immediateTransaction(db => removeSandboxRows(db, id, [directory]))
}

export function removeExactSandboxesWithAdmission(input: {
  id: string
  directories: readonly string[]
  expected: { sandboxes: readonly string[]; timeUpdated: number }
  admission: ProjectDirectoryAdmission.Token
  assertFilesystemSettlement?: () => void
}): Info {
  let result!: Info
  ProjectDirectoryAdmission.settle(input.admission, (db) => {
    input.assertFilesystemSettlement?.()
    result = removeSandboxRows(db, input.id, input.directories, input.expected)
  })
  return result
}

export function exactSandboxAuthority(id: string): { sandboxes: string[]; timeUpdated: number } | undefined {
  const row = Database.use((db) =>
    db
      .select({ sandboxes: ProjectTable.sandboxes, timeUpdated: ProjectTable.time_updated })
      .from(ProjectTable)
      .where(eq(ProjectTable.id, id))
      .get(),
  )
  if (!row) return undefined
  return { sandboxes: [...row.sandboxes], timeUpdated: row.timeUpdated }
}
