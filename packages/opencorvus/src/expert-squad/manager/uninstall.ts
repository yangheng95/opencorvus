import { squadRemovalDirectories } from "@/mission/squad-dependencies"
import { resolveInstalledIdentity } from "../registry/inventory"
import { readInstalledPackageRevision } from "../registry/tree"
import z from "zod"
import { ExpertSquadPackageLocations } from "../locations"
import { ExpertSquadIDSchema, ExpertSquadNamespaceSchema } from "../id"
import path from "path"
import {
  scratchBaseForLocation,
  targetRootForLocation,
  discardRootForLocation,
  packageStateAt,
  packageStateHasDigest,
  packageStateIsDisposable,
} from "../package-journal"
import { Filesystem } from "@/util/filesystem"
import { findExactWorktreeRow } from "@/project/project-identity"
import { Database } from "@/storage/db"
import { rename, rm, lstat, mkdir } from "fs/promises"
import { ExpertSquadRegistry } from "../registry"
import { ExpertSquadConfigurationStore } from "../configuration"
import type { UninstallResult } from "./contracts"
import { ExpertSquadInstallLock } from "../install-lock"
import { reconcilePendingPackageMutationUnderLease } from "./identity-and-recovery"
import { randomUUID } from "node:crypto"

const UninstallIntent = z.strictObject({
  version: z.literal(1),
  operationID: z.string().uuid(),
  databaseAuthority: z.string().uuid(),
  installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
  projectID: z.string().min(1).optional(),
  id: ExpertSquadIDSchema,
  namespace: ExpertSquadNamespaceSchema,
  packageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  phase: z.enum(["references", "deletion"]),
})

function uninstallFile(location: ExpertSquadPackageLocations.Location, id: string) {
  return path.join(scratchBaseForLocation(location), `.uninstall-${id}.json`)
}

export async function pendingUninstall(location: ExpertSquadPackageLocations.Location, id: string) {
  try {
    const intent = UninstallIntent.parse(await Filesystem.readJson(uninstallFile(location, id)))
    if (
      intent.id !== id ||
      intent.installationScope !== location.kind ||
      intent.databaseAuthority !== Database.Identity()
    ) {
      throw new Error("Expert squad uninstall intent does not match this installation authority")
    }
    return intent
  } catch (error) {
    if (!Filesystem.isEnoent(error)) throw error
    return undefined
  }
}

// Only an explicit retry re-enters reference migration. Catalog reads must
// never initiate configuration writes while a configuration owner is held.
async function resumeUninstall<T>(
  location: ExpertSquadPackageLocations.Location,
  intent: z.infer<typeof UninstallIntent>,
  migrate: () => Promise<T>,
  projectID?: string,
) {
  const { namespace, id, packageDigest, operationID } = intent
  if (location.kind === "project" && (!projectID || (intent.projectID && intent.projectID !== projectID))) {
    throw new Error("Expert squad uninstall intent does not match the authoritative projectID")
  }
  const targetRoot = targetRootForLocation(location, namespace, id)
  const discard = discardRootForLocation(location, id, operationID)
  const file = uninstallFile(location, id)
  const current = await packageStateAt(targetRoot)
  if (current.kind !== "absent" || intent.phase === "references") {
    if (!packageStateHasDigest(current, packageDigest)) throw new Error("Expert squad uninstall revision changed")
  }
  // Recheck the remaining references on retry. Already migrated references
  // and roots with frozen task bindings are skipped by the migration.
  const beforeRemove = await migrate()
  if (intent.phase === "references") {
    intent.phase = "deletion"
    await Filesystem.writeAtomic(file, JSON.stringify(intent), 0o600)
  }
  if (current.kind !== "absent") {
    if (
      !packageStateHasDigest(await packageStateAt(targetRoot), packageDigest) ||
      (await packageStateAt(discard)).kind !== "absent"
    )
      throw new Error("Expert squad uninstall ownership changed")
    await rename(targetRoot, discard)
  }
  await ExpertSquadRegistry.invalidateAvailable()
  if (!packageStateIsDisposable(await packageStateAt(discard), packageDigest)) {
    throw new Error("Expert squad uninstall scratch does not belong to this operation")
  }
  await rm(discard, { recursive: true, force: true })
  await ExpertSquadConfigurationStore.remove({
    installationScope: location.kind,
    projectID: location.kind === "project" ? projectID! : null,
    namespace,
    id,
  })
  await rm(file)
  return { namespace, id, targetRoot, installationScope: location.kind, beforeRemove }
}

export async function uninstallPackage<T>(input: {
  projectDirectory: string
  projectID?: string
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  beforeRemove: () => Promise<T>
}): Promise<UninstallResult & { beforeRemove: T }> {
  const id = ExpertSquadRegistry.parseID(input.id, "expert squad uninstall id")
  return await ExpertSquadInstallLock.run(id, async (lease) => {
    if (input.installationScope === "project") {
      if (!input.projectID?.trim()) throw new Error("Project squad uninstall requires projectID")
      const owner = await findExactWorktreeRow(input.projectDirectory)
      if (owner?.id !== input.projectID) throw new Error("Squad uninstall projectID does not own this worktree")
    }
    await reconcilePendingPackageMutationUnderLease({
      projectDirectory: input.projectDirectory,
      id,
      lease,
    })
    const location = ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory)
    const pending = await pendingUninstall(location, id)
    if (pending) {
      await squadRemovalDirectories({ ...input, id })
      return resumeUninstall(location, pending, input.beforeRemove, input.projectID)
    }
    const identity = await resolveInstalledIdentity({ ...input, id })
    if (!identity) throw new Error(`Expert squad package ${id} is not installed in ${input.installationScope} scope`)
    if (identity.source === "genome") {
      throw new Error(
        `Expert squad ${id} is managed by RSI Self-Evolution Genome; manage or roll it back from Self-Evolution.`,
      )
    }
    const expectedRoot = targetRootForLocation(
      ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory),
      identity.namespace,
      identity.id,
    )
    if (Filesystem.normalizePath(identity.root) !== Filesystem.normalizePath(expectedRoot)) {
      throw new Error(`Expert squad uninstall target does not match its canonical location: ${identity.root}`)
    }
    const state = await lstat(identity.root)
    if (state.isSymbolicLink() || !state.isDirectory()) {
      throw new Error(`Expert squad uninstall target is not a canonical directory: ${identity.root}`)
    }
    const revision = await readInstalledPackageRevision(identity.root)
    if (revision.id !== id || revision.namespace !== identity.namespace) {
      throw new Error(
        `Expert squad uninstall target manifest "${revision.namespace}/${revision.id}" does not match "${identity.namespace}/${id}"`,
      )
    }
    await squadRemovalDirectories({ ...input, id })
    const intent = UninstallIntent.parse({
      version: 1,
      operationID: randomUUID(),
      databaseAuthority: Database.Identity(),
      id,
      namespace: identity.namespace,
      installationScope: location.kind,
      ...(location.kind === "project" && input.projectID ? { projectID: input.projectID } : {}),
      packageDigest: revision.packageDigest,
      phase: "references",
    })
    await mkdir(scratchBaseForLocation(location), { recursive: true })
    await Filesystem.writeAtomic(uninstallFile(location, id), JSON.stringify(intent), 0o600)
    return resumeUninstall(location, intent, input.beforeRemove, input.projectID)
  })
}
