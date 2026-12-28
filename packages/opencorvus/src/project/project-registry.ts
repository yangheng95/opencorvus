import { Filesystem } from "../util/filesystem"
import path from "path"
import { and, Database, eq, notExists } from "../storage/db"
import { ProjectMaintenanceFenceTable, ProjectTable, registeredProject } from "./project.sql"
import { GlobalBus } from "@/bus/global"
import { realpathSync } from "fs"
import { readdir, stat } from "fs/promises"
import { assertProjectDurableAdmissionOpen, ProjectDurableAdmissionClosedError } from "./deletion-registry"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { comparePath, discoverGitDirectory, sameFilesystemLocation, samePath, isMissingPathError } from "./project-identity"
import { fromRow, Info, RegisteredDirectoryConflictError, Event } from "./project-contracts"

export const DurableAdmissionClosedError = ProjectDurableAdmissionClosedError

export function assertDurableAdmissionOpen(db: Database.TxOrDb, projectID: string): void {
  if (!assertProjectDurableAdmissionOpen(db, projectID)) {
    throw new DurableAdmissionClosedError({
      projectID,
      message: `Project ${projectID} durable admission is closed during deletion`,
    })
  }
}

/** Admit a new durable Session/Task owner only when its exact physical
 * directory is outside every active reclamation for this Project. Existing
 * Task facts keep using `assertDurableAdmissionOpen` and therefore continue
 * on primary or sibling directories. */
export function assertDirectoryOwnerAdmissionOpen(db: Database.TxOrDb, projectID: string, directory: string): void {
  assertDurableAdmissionOpen(db, projectID)
  let reclamation = ProjectDirectoryAdmission.projectReclamation(db, projectID, directory)
  if (!reclamation && !ProjectDirectoryAdmission.directoryPresentSync(directory)) {
    const project = db.select().from(ProjectTable).where(eq(ProjectTable.id, projectID)).get()
    if (project?.sandboxes.some((sandbox) => samePath(sandbox, directory))) {
      reclamation = ProjectDirectoryAdmission.projectReclamation(db, projectID)
    }
  }
  if (reclamation) {
    throw new ProjectDirectoryAdmission.ClosedError({
      directory: reclamation.directory,
      operationID: reclamation.operation_id,
      kind: reclamation.kind,
      message: `Project ${projectID} durable owner admission is closed by directory reclamation ${reclamation.operation_id}`,
    })
  }
}

export function assertRegistryAdmissionOpen(db: Database.TxOrDb, projectID: string) {
  if (!assertProjectDurableAdmissionOpen(db, projectID)) {
    throw new DurableAdmissionClosedError({
      projectID,
      message: `Project ${projectID} registry admission is closed during deletion`,
    })
  }
}

export function replayOwner(id: string) {
  return Database.use(db =>
    db.select({ run: ProjectTable.replay_run_id }).from(ProjectTable).where(eq(ProjectTable.id, id)).get()?.run ?? undefined,
  )
}

export function isReplay(id: string): boolean {
  return Boolean(replayOwner(id))
}

export function list() {
  return Database.use((db) =>
    db
      .select()
      .from(ProjectTable)
      .where(and(
        registeredProject,
        notExists(
          db
            .select({ projectID: ProjectMaintenanceFenceTable.project_id })
            .from(ProjectMaintenanceFenceTable)
            .where(
              and(
                eq(ProjectMaintenanceFenceTable.project_id, ProjectTable.id),
                eq(ProjectMaintenanceFenceTable.kind, "promotion"),
              ),
            ),
        ),
      ))
      .all()
      .map((row) => fromRow(row)),
  )
}

export function registeredDirectories(): string[] {
  const directories: string[] = []
  for (const project of list()) {
    for (const directory of [project.worktree, ...project.sandboxes]) {
      if (!directories.some((candidate) => samePath(candidate, directory))) directories.push(directory)
    }
  }
  return directories
}

function physicalPathSync(value: string): string | undefined {
  try {
    return comparePath(realpathSync(value))
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    return undefined
  }
}

function registeredDirectoryMatches(directory: string, projects: Info[]) {
  const target = path.resolve(directory)
  const matches = new Map<string, { project: Info; directory: string }>()
  for (const project of projects) {
    if (samePath(project.worktree, target)) {
      matches.set(project.id, { project, directory: project.worktree })
      continue
    }
    const sandbox = project.sandboxes.find((candidate) => samePath(candidate, target))
    if (sandbox) matches.set(project.id, { project, directory: sandbox })
  }
  if (matches.size > 0) return [...matches.values()]

  const targetPhysical = physicalPathSync(target)
  if (!targetPhysical) return []
  for (const project of projects) {
    const worktreePhysical = physicalPathSync(project.worktree)
    if (worktreePhysical && worktreePhysical === targetPhysical) {
      matches.set(project.id, { project, directory: project.worktree })
      continue
    }
    const sandbox = project.sandboxes.find((candidate) => {
      const candidatePhysical = physicalPathSync(candidate)
      return candidatePhysical !== undefined && candidatePhysical === targetPhysical
    })
    if (sandbox) matches.set(project.id, { project, directory: sandbox })
  }
  return [...matches.values()]
}

export function assertRegisteredDirectoryAvailable(projectID: string, directory: string, projects: Info[]) {
  const target = path.resolve(directory)
  const conflictingProjectIDs = [
    ...new Set(
      registeredDirectoryMatches(target, projects)
        .map((match) => match.project.id)
        .filter((value) => value !== projectID),
    ),
  ]
  if (conflictingProjectIDs.length === 0) return
  const projectIDs = [projectID, ...conflictingProjectIDs].sort()
  throw new RegisteredDirectoryConflictError({
    directory: target,
    projectIDs,
    message: `Cannot register ${target} for Project ${projectID}; it belongs to Project${conflictingProjectIDs.length === 1 ? "" : "s"} ${conflictingProjectIDs.join(", ")}`,
  })
}

export function findByRegisteredDirectory(directory: string) {
  const target = path.resolve(directory)
  const matches = registeredDirectoryMatches(target, list())
  if (matches.length > 1) {
    const projectIDs = matches.map((match) => match.project.id).sort()
    throw new RegisteredDirectoryConflictError({
      directory: target,
      projectIDs,
      message: `Registered directory ${target} belongs to multiple Projects: ${projectIDs.join(", ")}`,
    })
  }
  return matches[0]
}

export function findByRegisteredSandbox(directory: string) {
  const target = path.resolve(directory)
  const matches: Array<{ project: Info; directory: string }> = []
  for (const project of list()) {
    const sandbox = project.sandboxes.find((candidate) => samePath(candidate, target))
    if (sandbox) matches.push({ project, directory: sandbox })
  }
  if (matches.length > 1) {
    const projectIDs = matches.map((match) => match.project.id).sort()
    throw new RegisteredDirectoryConflictError({
      directory: target,
      projectIDs,
      message: `Registered sandbox ${target} belongs to multiple Projects: ${projectIDs.join(", ")}`,
    })
  }
  return matches[0]
}

export function explicitLaunchProjectDirectory() {
  const value = process.env.OPENCORVUS_PROJECT_DIR
  return typeof value === "string" && value.trim() ? Filesystem.resolve(value) : ""
}

export function launchDirectory() {
  return explicitLaunchProjectDirectory() || Filesystem.resolve(process.cwd())
}

export function projectName(directory: string) {
  return path.basename(directory.replace(/[\\/]+$/, "")) || directory
}

export async function hasOpenCorvusMarker(directory: string) {
  try {
    return (await stat(path.join(directory, ".opencorvus"))).isDirectory()
  } catch (error) {
    if (isMissingPathError(error)) return false
    throw error
  }
}

export async function immediateDirectories(root: string) {
  const entries = await readdir(root, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(root, entry.name))
    .sort((a, b) => a.localeCompare(b))
}

export function occurrence(id: string): { project: Info; generation: string } | undefined {
  const row = Database.use((db) =>
    db
      .select()
      .from(ProjectTable)
      .where(
        and(
          eq(ProjectTable.id, id),
          notExists(
            db
              .select({ projectID: ProjectMaintenanceFenceTable.project_id })
              .from(ProjectMaintenanceFenceTable)
              .where(
                and(
                  eq(ProjectMaintenanceFenceTable.project_id, ProjectTable.id),
                  eq(ProjectMaintenanceFenceTable.kind, "promotion"),
                ),
              ),
          ),
        ),
      )
      .get(),
  )
  if (!row) return undefined
  return { project: fromRow(row), generation: row.generation }
}

export function get(id: string): Info | undefined {
  return occurrence(id)?.project
}

export async function sandboxes(id: string) {
  const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get())
  if (!row) return []
  const data = fromRow(row)
  const valid: string[] = []
  for (const dir of data.sandboxes) {
    const s = Filesystem.stat(dir)
    if (!s?.isDirectory()) continue
    const repo = await discoverGitDirectory(dir).catch(() => undefined)
    if (
      repo &&
      !samePath(repo.worktree, data.worktree) &&
      !(await sameFilesystemLocation(repo.worktree, data.worktree))
    ) {
      continue
    }
    valid.push(dir)
  }
  return valid
}

export function addSandboxRow(db: Database.TxOrDb, id: string, target: string) {
  assertRegistryAdmissionOpen(db, id)
  const rows = db.select().from(ProjectTable).where(registeredProject).all()
  const row = rows.find((candidate) => candidate.id === id)
  if (!row) throw new Error(`Project not found: ${id}`)
  const projects = rows.map((candidate) => fromRow(candidate))
  assertRegisteredDirectoryAvailable(id, target, projects)
  const matches = registeredDirectoryMatches(target, projects)
  if (matches.some((match) => match.project.id === id)) return fromRow(row)
  return fromRow(
    db
      .update(ProjectTable)
      .set({ sandboxes: [...row.sandboxes, target], time_updated: Date.now() })
      .where(eq(ProjectTable.id, id))
      .returning()
      .get(),
  )
}

export function removeSandboxRows(
  db: Database.TxOrDb,
  id: string,
  directories: readonly string[],
  expected?: { sandboxes: readonly string[]; timeUpdated: number },
): Info {
  const key = (directory: string) => comparePath(path.resolve(directory))
  const targets = new Set(directories.map(key))
  assertRegistryAdmissionOpen(db, id)
  const row = db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get()
  if (!row) throw new Error(`Project not found: ${id}`)
  if (expected && (
    row.time_updated !== expected.timeUpdated ||
    row.sandboxes.length !== expected.sandboxes.length ||
    row.sandboxes.some((sandbox, index) => sandbox !== expected.sandboxes[index])
  )) {
    throw new Error(`Project sandbox authority changed during explicit release: ${id}`)
  }
  const remainingTargets = new Set(targets)
  for (const sandbox of row.sandboxes) remainingTargets.delete(key(sandbox))
  if (expected && remainingTargets.size > 0) {
    throw new Error(`Project sandbox authority changed during explicit release: ${id}`)
  }
  if (targets.size === remainingTargets.size) return fromRow(row)
  const result = fromRow(
    db
      .update(ProjectTable)
      .set({ sandboxes: row.sandboxes.filter((sandbox) => !targets.has(key(sandbox))), time_updated: Date.now() })
      .where(eq(ProjectTable.id, id))
      .returning()
      .get(),
  )
  Database.effect(() => {
    GlobalBus.emit("event", { payload: { type: Event.Updated.type, properties: result } })
  })
  return result
}
