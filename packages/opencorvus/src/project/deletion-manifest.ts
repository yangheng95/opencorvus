import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { assertSubagentWorktreePath } from "@/session/subagent-worktree-cleanup"
import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { ImplicitProject } from "./implicit-project"
import { ProjectRuntimePaths } from "./runtime-paths"
import { PROJECT_DELETION_CLEANUP_FORMAT, projectDeletionCleanupRoot } from "./deletion-cleanup-admission"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { ProjectDeletionIdentity } from "./deletion-cleanup-identity"

export const CleanupTarget = z.object({
  source: z.string().min(1),
  quarantine: z.string().min(1),
  occurrence: ProjectDirectoryAdmission.DirectoryOccurrence.nullable(),
})

const RegisteredDirectory = z.object({
  path: z.string().min(1),
  physicalPath: z.string().min(1).nullable(),
})

const SessionOwner = z.object({
  id: Identifier.schema("session"),
  directory: z.string().min(1),
  worktree: z
    .object({
      base: z.string().min(1),
      directory: z.string().min(1),
      rootOccurrence: ProjectDirectoryAdmission.DirectoryOccurrence.nullable(),
      occurrence: ProjectDirectoryAdmission.DirectoryOccurrence.nullable(),
    })
    .optional(),
})

const ProjectResources = z.object({
  sessions: z.array(SessionOwner),
  genomeRepo: z.string().min(1),
  genomeOccurrence: ProjectDirectoryAdmission.DirectoryOccurrence.nullable(),
})

export const CleanupManifest = ProjectDeletionIdentity.extend({
  format: z.literal(PROJECT_DELETION_CLEANUP_FORMAT),
  projectKind: z.enum(["ordinary", "anonymous"]),
  directory: z.string().min(1),
  registeredDirectories: z.array(RegisteredDirectory).min(1).max(256),
  targets: z.array(CleanupTarget).max(256),
  // Earlier v6 records only authorize their registered roots and credentials.
  resources: ProjectResources.optional(),
  timeCreated: z.number().int().nonnegative(),
})

// A completed receipt is historical evidence, not authority to interpret old
// numeric filesystem identities. Only its immutable envelope is projected.
export type ProjectDeletionCleanupManifest = z.infer<typeof CleanupManifest>
export type ProjectDeletionCleanupPlan = {
  manifest: ProjectDeletionCleanupManifest
  manifestPath: string
}

export const ProjectDeletionCleanupFormatError = NamedError.create(
  "ProjectDeletionCleanupFormatError",
  z.object({ manifestPath: z.string(), received: z.string(), expected: z.string() }),
)

export function completedCleanupBaseRoot(): string {
  return path.join(Global.Path.data, "maintenance", "project-deletion-cleanup", "completed")
}

export function completedCleanupRoot(databaseInstanceID = Database.Identity()): string {
  return path.join(completedCleanupBaseRoot(), databaseInstanceID)
}

export function samePath(left: string, right: string): boolean {
  const normalize = (value: string) => {
    const resolved = path.resolve(value)
    return process.platform === "win32" ? resolved.toLowerCase() : resolved
  }
  return normalize(left) === normalize(right)
}

export async function physicalDirectoryPath(directory: string): Promise<string | null> {
  try {
    const info = await fs.stat(directory)
    if (!info.isDirectory()) throw new Error(`Project registered directory is not a directory: ${directory}`)
    return path.resolve(await fs.realpath(directory))
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return null
    throw error
  }
}

export async function observeDirectoryOccurrence(
  directory: string,
): Promise<ProjectDirectoryAdmission.DirectoryOccurrence | null> {
  try {
    return await ProjectDirectoryAdmission.observeDirectory(directory)
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return null
    throw error
  }
}

export function samePhysicalOccurrence(
  left: ProjectDirectoryAdmission.DirectoryOccurrence,
  right: ProjectDirectoryAdmission.DirectoryOccurrence,
): boolean {
  return left.device === right.device && left.inode === right.inode && left.birthtimeNs === right.birthtimeNs
}

export async function captureRegisteredDirectories(input: {
  projectID: string
  projectKind: "ordinary" | "anonymous"
  directories: string[]
}): Promise<Array<z.infer<typeof RegisteredDirectory>>> {
  const registeredDirectories = await Promise.all(
    input.directories.map(async (registeredDirectory) => {
      const resolved = path.resolve(registeredDirectory)
      return { path: resolved, physicalPath: await physicalDirectoryPath(resolved) }
    }),
  )
  if (input.projectKind === "anonymous" && registeredDirectories.length !== 1) {
    throw new Error(`Anonymous Project ${input.projectID} cannot own additional registered deletion roots`)
  }
  const physicalRoots = registeredDirectories.flatMap((registeredDirectory) =>
    registeredDirectory.physicalPath ? [ProjectRuntimePaths.projectRuntimeRoot(registeredDirectory.physicalPath)] : [],
  )
  for (let index = 0; index < physicalRoots.length; index += 1) {
    for (let peer = 0; peer < index; peer += 1) {
      if (Filesystem.overlaps(physicalRoots[index]!, physicalRoots[peer]!)) {
        throw new Error(
          `Project ${input.projectID} physical registered deletion roots overlap: ${physicalRoots[peer]} and ${physicalRoots[index]}`,
        )
      }
    }
  }
  return registeredDirectories
}

export async function assertProjectDeletionRegisteredDirectoryAuthority(input: {
  projectID: string
  directory: string
  sandboxes: string[]
}): Promise<void> {
  const directory = path.resolve(input.directory)
  const projectKind = ImplicitProject.isAnonymousDirectory(directory) ? "anonymous" : "ordinary"
  await captureRegisteredDirectories({
    projectID: input.projectID,
    projectKind,
    directories: [directory, ...input.sandboxes],
  })
}

function validateResources(manifest: ProjectDeletionCleanupManifest) {
  const resources = manifest.resources
  if (!resources) return
  const { sessions, genomeRepo, genomeOccurrence } = resources
  if (
    new Set(sessions.map((session) => session.id)).size !== sessions.length ||
    genomeRepo !== GenomeTreeCache.repoPath("project", manifest.projectID) ||
    !samePath(path.dirname(genomeRepo), path.join(Global.Path.data, "genome", "projects")) ||
    (genomeOccurrence && !samePath(genomeOccurrence.directoryKey, genomeRepo))
  ) {
    throw new Error(`Project deletion resource identity mismatch for ${manifest.projectID}`)
  }
  for (const session of sessions) {
    if (!session.worktree) continue
    const { directory, base, rootOccurrence, occurrence } = session.worktree
    assertSubagentWorktreePath(directory)
    if (
      directory !== path.resolve(directory) ||
      !path.isAbsolute(base) ||
      (!samePath(session.directory, directory) && !samePath(session.directory, base)) ||
      !manifest.registeredDirectories.some((entry) => Filesystem.contains(entry.path, base)) ||
      (rootOccurrence && !samePath(rootOccurrence.directoryKey, path.dirname(directory))) ||
      (occurrence && (!rootOccurrence || !samePath(occurrence.directoryKey, directory)))
    ) {
      throw new Error(`Project deletion worktree identity mismatch: ${directory}`)
    }
  }
}

export function validateManifest(manifest: ProjectDeletionCleanupManifest): void {
  validateResources(manifest)
  const directory = path.resolve(manifest.directory)
  if (!path.isAbsolute(manifest.directory) || !samePath(manifest.directory, directory)) {
    throw new Error(`Project deletion cleanup directory is not canonical: ${manifest.directory}`)
  }
  const registeredDirectories = manifest.registeredDirectories.map((registeredDirectory) => {
    const resolved = path.resolve(registeredDirectory.path)
    if (!path.isAbsolute(registeredDirectory.path) || !samePath(registeredDirectory.path, resolved)) {
      throw new Error(`Project deletion cleanup registered directory is not canonical: ${registeredDirectory.path}`)
    }
    if (
      registeredDirectory.physicalPath &&
      (!path.isAbsolute(registeredDirectory.physicalPath) ||
        !samePath(registeredDirectory.physicalPath, path.resolve(registeredDirectory.physicalPath)))
    ) {
      throw new Error(
        `Project deletion cleanup physical directory identity is not canonical: ${registeredDirectory.physicalPath}`,
      )
    }
    return { path: resolved, physicalPath: registeredDirectory.physicalPath }
  })
  if (!samePath(registeredDirectories[0]!.path, directory)) {
    throw new Error(`Project deletion cleanup primary directory does not match its registered-directory authority`)
  }
  const anonymous = ImplicitProject.isAnonymousDirectory(directory)
  if ((anonymous ? "anonymous" : "ordinary") !== manifest.projectKind) {
    throw new Error(`Project deletion cleanup kind does not match its exact primary directory`)
  }
  if (anonymous && registeredDirectories.length !== 1) {
    throw new Error(`Anonymous Project deletion cleanup must own exactly one registered directory`)
  }
  const expectedSources = anonymous
    ? [directory]
    : registeredDirectories.flatMap((registeredDirectory) =>
        registeredDirectory.physicalPath
          ? [path.resolve(ProjectRuntimePaths.projectRuntimeRoot(registeredDirectory.physicalPath))]
          : [],
      )
  const expectedOccurrenceKeys = anonymous ? [registeredDirectories[0]!.physicalPath] : expectedSources
  for (let index = 0; index < expectedSources.length; index += 1) {
    for (let peer = 0; peer < index; peer += 1) {
      if (Filesystem.overlaps(expectedSources[index]!, expectedSources[peer]!)) {
        throw new Error(
          `Project deletion cleanup registered roots overlap: ${expectedSources[peer]} and ${expectedSources[index]}`,
        )
      }
    }
  }
  if (manifest.targets.length !== expectedSources.length) {
    throw new Error(`Project deletion cleanup target set does not match its registered-directory authority`)
  }
  manifest.targets.forEach((target, index) => {
    const source = path.resolve(target.source)
    const expectedSource = expectedSources[index]!
    if (!path.isAbsolute(target.source) || !samePath(source, expectedSource)) {
      throw new Error(`Project deletion cleanup source is outside the exact Project-owned root: ${target.source}`)
    }
    const expected = `${source}.deleting-${manifest.operationID}-${index}`
    if (!samePath(target.quarantine, expected)) {
      throw new Error(`Project deletion cleanup target is not the exact quarantine for ${source}`)
    }
    const expectedOccurrenceKey = expectedOccurrenceKeys[index]
    if (
      target.occurrence &&
      (!expectedOccurrenceKey || !samePath(target.occurrence.directoryKey, expectedOccurrenceKey))
    ) {
      throw new Error(`Project deletion cleanup target occurrence does not match its source: ${source}`)
    }
  })
  for (let index = 0; index < registeredDirectories.length; index += 1) {
    for (let peer = 0; peer < index; peer += 1) {
      if (samePath(registeredDirectories[index]!.path, registeredDirectories[peer]!.path)) {
        throw new Error(`Project deletion cleanup repeats a registered directory`)
      }
    }
  }
}

export function parseManifest(
  value: unknown,
  manifestPath: string,
  state: "active" | "completed",
): ProjectDeletionCleanupManifest {
  const received = typeof value === "object" && value && "format" in value ? String(value.format) : "missing"
  if (received !== PROJECT_DELETION_CLEANUP_FORMAT) {
    throw new ProjectDeletionCleanupFormatError({
      manifestPath,
      received,
      expected: PROJECT_DELETION_CLEANUP_FORMAT,
    })
  }
  const manifest = CleanupManifest.parse(value)
  validateManifest(manifest)
  const root = state === "active" ? projectDeletionCleanupRoot() : completedCleanupRoot(manifest.databaseInstanceID)
  if (!samePath(manifestPath, path.join(root, `${manifest.operationID}.json`))) {
    throw new Error(`Project deletion cleanup manifest path does not match operation ${manifest.operationID}`)
  }
  return manifest
}
