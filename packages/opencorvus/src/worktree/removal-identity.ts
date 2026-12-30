import z from "zod"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import fsSync, { type BigIntStats } from "node:fs"
import { createHash } from "node:crypto"
import path from "path"
import { directoryNamespaceMissing } from "./git-operations"
import { ProjectGitLock } from "@/worktree/git-lock"
import { Filesystem } from "@/util/filesystem"
import { Project } from "../project/project"
import fs from "fs/promises"
import { afterSandboxAliasObservation } from "./lifecycle-hooks"
import { occurrenceChanged } from "./contracts"
import { type RegisteredWorktreeEntry, worktreeOccurrenceID } from "./registry"

export const ManagedRemovalPlan = z
  .object({
    version: z.literal(3),
    projectID: z.string().min(1),
    projectGeneration: z.string().uuid(),
    primaryDirectory: z.string().min(1),
    directoryKey: z.string().min(1),
    ...ProjectDirectoryAdmission.PhysicalOccurrence.shape,
    authority: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("public"),
          releaseSandboxOwnership: z.boolean(),
        })
        .strict(),
      z.object({ kind: z.literal("project_delete") }).strict(),
    ]),
    registration: z
      .object({
        directory: z.string().min(1),
        branch: z.string().min(1).optional(),
        targetCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
      })
      .strict(),
    sandboxAuthority: z.object({ sandboxes: z.array(z.string()), timeUpdated: z.number() }).nullable(),
    matchedSandboxes: z.array(
      z.object({
        directory: z.string(),
        ...ProjectDirectoryAdmission.PhysicalOccurrence.shape,
        symbolicLink: z.boolean(),
      }),
    ),
  })
  .strict()
export type ManagedRemovalPlan = z.infer<typeof ManagedRemovalPlan>

export function removeOperationID(identity: ManagedRemovalPlan): string {
  return `worktree-remove:${Buffer.from(JSON.stringify(identity), "utf8").toString("base64url")}`
}

export function parseRemoveOperationID(operationID: string): ManagedRemovalPlan | undefined {
  const prefix = "worktree-remove:"
  if (!operationID.startsWith(prefix)) return undefined
  try {
    return ManagedRemovalPlan.parse(
      JSON.parse(Buffer.from(operationID.slice(prefix.length), "base64url").toString("utf8")),
    )
  } catch {
    return undefined
  }
}

export class RetainedReclamationConflict extends Error {}

export function namespacePresentSync(directory: string): boolean {
  try {
    fsSync.lstatSync(directory)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") return false
    throw error
  }
}

function aliasQuarantine(identity: ManagedRemovalPlan, alias: string, index: number): string {
  const suffix = createHash("sha256")
    .update(`${removeOperationID(identity)}\0${index}\0${path.resolve(alias)}`)
    .digest("hex")
    .slice(0, 24)
  return `${alias}.opencorvus-remove-${suffix}`
}

function matchesAliasOccurrence(current: BigIntStats, alias: ManagedRemovalPlan["matchedSandboxes"][number]): boolean {
  return (
    String(current.dev) === alias.device &&
    String(current.ino) === alias.inode &&
    String(current.birthtimeNs) === alias.birthtimeNs &&
    current.isSymbolicLink() === alias.symbolicLink
  )
}

async function restoreAliasQuarantine(source: string, quarantine: string): Promise<void> {
  if (!(await directoryNamespaceMissing(source))) return
  ProjectGitLock.requireOwned()
  await Filesystem.renameDurableNoReplace(quarantine, source).catch(() => undefined)
}

export async function settleExactSandboxAliases(identity: ManagedRemovalPlan, targetDirectory: string): Promise<void> {
  for (const [index, alias] of identity.matchedSandboxes.entries()) {
    if (!alias.symbolicLink || Project.samePath(alias.directory, targetDirectory)) continue
    const quarantine = aliasQuarantine(identity, alias.directory, index)
    let source: BigIntStats | undefined
    let retained: BigIntStats | undefined
    try {
      source = await fs.lstat(alias.directory, { bigint: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    try {
      retained = await fs.lstat(quarantine, { bigint: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    if (source && retained) {
      throw new RetainedReclamationConflict(`Sandbox alias and quarantine both exist: ${alias.directory}`)
    }
    if (source) {
      await afterSandboxAliasObservation?.(alias.directory)
      ProjectGitLock.requireOwned()
      await Filesystem.renameDurableNoReplace(alias.directory, quarantine)
      retained = await fs.lstat(quarantine, { bigint: true })
    }
    if (!retained) continue
    if (!matchesAliasOccurrence(retained, alias)) {
      await restoreAliasQuarantine(alias.directory, quarantine)
      throw new RetainedReclamationConflict(`Sandbox alias occurrence changed during removal: ${alias.directory}`)
    }
    try {
      ProjectGitLock.requireOwned()
      await fs.rm(quarantine, { recursive: true, force: false })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw error
    }
  }
}

export function assertRemovalNamespacesClear(identity: ManagedRemovalPlan, targetDirectory: string): void {
  if (namespacePresentSync(targetDirectory)) {
    throw new RetainedReclamationConflict(`Replacement appeared before retained settlement: ${targetDirectory}`)
  }
  for (const [index, alias] of identity.matchedSandboxes.entries()) {
    if (!alias.symbolicLink || Project.samePath(alias.directory, targetDirectory)) continue
    if (
      !namespacePresentSync(alias.directory) &&
      !namespacePresentSync(aliasQuarantine(identity, alias.directory, index))
    ) {
      continue
    }
    throw new RetainedReclamationConflict(`Sandbox alias namespace changed before settlement: ${alias.directory}`)
  }
}

export async function assertSelectedOccurrence(
  directory: string,
  registration: RegisteredWorktreeEntry | undefined,
  expected: string,
) {
  if (
    registration &&
    !registration.locked &&
    !registration.prunable &&
    (await worktreeOccurrenceID(registration.path, registration.branch)) === expected
  )
    return
  throw occurrenceChanged(directory)
}
