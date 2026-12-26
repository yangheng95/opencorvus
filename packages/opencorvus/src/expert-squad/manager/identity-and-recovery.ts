import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import { Filesystem } from "@/util/filesystem"
import { ExpertSquadPackageLocations } from "../locations"
import { ExpertSquadRegistry } from "../registry"
import { getLoadedBuiltInPackages } from "../builtin"
import path from "path"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import {
  scratchBaseForLocation,
  reconcileCommittedPackageMutation as reconcileCommittedPackageMutationImpl,
  reconcilePendingPackageMutations as reconcilePendingPackageMutationsImpl,
  reconcilePendingGlobalPackageMutations as reconcilePendingGlobalPackageMutationsImpl,
  reconcilePendingPackageMutationUnderLease as reconcilePendingPackageMutationUnderLeaseImpl,
} from "../package-journal"
import {
  type ValidateDirectoryInput,
  type InstalledPackageRevision,
  ExpertSquadPackageMutationConflictError,
} from "./contracts"
import { inspectExpertSquadMutationPreservation } from "../mutation-preservation"

export const archiveImportLimits = EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS

export function assertNoCrossNamespaceDuplicate(input: {
  id: string
  target: string
  existing: { targetRoot: string } | undefined
}) {
  if (!input.existing) return
  if (Filesystem.normalizePath(input.existing.targetRoot) === Filesystem.normalizePath(input.target)) return
  throw new Error(
    `Expert squad package id "${input.id}" already exists at ${input.existing.targetRoot}; manifest id is unique across namespaces.`,
  )
}

export async function installationExistingPackage(input: {
  projectDirectory: string
  targetLocation: ExpertSquadPackageLocations.Location
  id: string
  target: string
}): Promise<
  | {
      namespace: string
      id: string
      version: string | null
      targetRoot: string
    }
  | undefined
> {
  const identities = await ExpertSquadRegistry.discoverAvailableIdentities(input.projectDirectory, {
    view: "installations",
    reconcileEvolutionMutations: false,
  })
  const issue = identities.issues.find(
    (issue) => issue.id === input.id && Filesystem.contains(input.targetLocation.packagesRoot, issue.location),
  )
  if (issue) throw new Error(issue.message)
  const existing = identities.items.find(
    (identity) => identity.id === input.id && identity.location === input.targetLocation.kind,
  )
  if (!existing) return
  return {
    namespace: existing.namespace,
    id: existing.id,
    version: existing.version,
    targetRoot: existing.root,
  }
}

export function assertInsideLocation(input: {
  locations: readonly ExpertSquadPackageLocations.Location[]
  child: string
  context: string
}) {
  if (input.locations.some((location) => Filesystem.contains(location.packagesRoot, input.child))) return
  throw new Error(`${input.context}: path escapes expert squad package directories`)
}

export function assertNoBuiltInCollision(id: string) {
  if (getLoadedBuiltInPackages().some((pkg) => pkg.id === id)) {
    throw new Error(`Expert squad package id ${JSON.stringify(id)} collides with a built-in expert squad id`)
  }
}

function assertSourceNotRuntimeInternal(projectDirectory: string, sourceDirectory: string) {
  const projectRoot = Filesystem.resolve(projectDirectory)
  const source = Filesystem.resolve(sourceDirectory)
  if (Filesystem.contains(projectRoot, source)) {
    const relativePath = path.relative(projectRoot, source).replace(/\\/g, "/")
    if (ProjectRuntimePaths.isInternalRuntimeRelativePath(relativePath)) {
      throw new Error(`Expert squad source directory is inside OpenCorvus runtime storage: ${relativePath}`)
    }
  }
  for (const location of ExpertSquadPackageLocations.discover(projectDirectory)) {
    if (
      Filesystem.contains(location.packagesRoot, source) ||
      Filesystem.contains(scratchBaseForLocation(location), source)
    ) {
      throw new Error(`Expert squad source directory is inside OpenCorvus runtime storage: ${source}`)
    }
  }
}

export async function loadImportableSourceDirectory(
  input: ValidateDirectoryInput,
  options: { persistSnapshot?: boolean } = {},
) {
  assertSourceNotRuntimeInternal(input.projectDirectory, input.sourceDirectory)
  const source = Filesystem.resolve(input.sourceDirectory)
  const loaded = await ExpertSquadRegistry.loadSourcePackage(source, options)
  assertNoBuiltInCollision(loaded.id)
  return loaded
}

export async function validateDirectory(input: ValidateDirectoryInput): Promise<ExpertSquadRegistry.Manifest> {
  return (await loadImportableSourceDirectory(input, { persistSnapshot: false })).manifest
}

export function installedRevision(input: {
  projectDirectory: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  loaded: Pick<InstalledPackageRevision, "namespace" | "id" | "version" | "packageDigest">
  targetRoot: string
}): InstalledPackageRevision {
  return {
    installationScope: input.installationScope,
    projectDirectory: input.installationScope === "project" ? Filesystem.resolve(input.projectDirectory) : null,
    namespace: input.loaded.namespace,
    id: input.loaded.id,
    version: input.loaded.version,
    packageDigest: input.loaded.packageDigest,
    targetRoot: input.targetRoot,
  }
}

export function mutationConflict(input: {
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  expectedCurrentPackageDigest: string | null
  actualCurrentPackageDigest: string | null
}) {
  return new ExpertSquadPackageMutationConflictError({
    message: `Expert squad ${input.id} ${input.installationScope} installation digest is ${input.actualCurrentPackageDigest ?? "absent"}, expected ${input.expectedCurrentPackageDigest ?? "absent"}`,
    ...input,
  })
}
export const reconcileCommittedPackageMutation = reconcileCommittedPackageMutationImpl

export function inspectMutationRecovery(input: {
  projectDirectory: string
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  occurrenceID?: string
  cursor?: string
  byteOffset?: number
}) {
  const id = ExpertSquadRegistry.parseID(input.id, "expert squad mutation recovery inspection id")
  const location = ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory)
  return inspectExpertSquadMutationPreservation({ ...input, id, configRoot: location.configRoot })
}
export const reconcilePendingPackageMutations = reconcilePendingPackageMutationsImpl
export const reconcilePendingGlobalPackageMutations = reconcilePendingGlobalPackageMutationsImpl
export const reconcilePendingPackageMutationUnderLease = reconcilePendingPackageMutationUnderLeaseImpl
