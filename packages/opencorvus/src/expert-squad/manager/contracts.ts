import { ExpertSquadPackageLocations } from "../locations"
import type { ExpertSquadGenerationMetadata } from "../installation-metadata"
import type { ExpertSquadRegistry } from "../registry"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import type { ProductPillar } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { PackageUpdateClient } from "@/package-update/client"

export class EvolutionMutationAbruptTerminationForTest extends Error {
  constructor() {
    super("Injected abrupt expert squad evolution mutation termination")
    this.name = "EvolutionMutationAbruptTerminationForTest"
  }
}
export class PackageMutationAbruptTerminationForTest extends Error {
  constructor() {
    super("Injected abrupt expert squad package mutation termination")
    this.name = "PackageMutationAbruptTerminationForTest"
  }
}
export let evolutionMutationInterruptForTest: (() => Promise<void>) | undefined
export let packageMutationAfterTargetMoveInterruptForTest: (() => Promise<void>) | undefined
export let packageMutationAfterTargetInstallInterruptForTest: (() => Promise<void>) | undefined
export let packageMutationAfterBackupRemovalFailureForTest: (() => Promise<void>) | undefined

export namespace TestHooks {
  export function interruptAfterTargetInstallBeforeReceiptOnce() {
    const previous = evolutionMutationInterruptForTest
    let pending = true
    evolutionMutationInterruptForTest = async () => {
      if (!pending) return
      pending = false
      throw new EvolutionMutationAbruptTerminationForTest()
    }
    return () => {
      evolutionMutationInterruptForTest = previous
    }
  }

  export function interruptAfterTargetMoveBeforeInstallOnce() {
    const previous = packageMutationAfterTargetMoveInterruptForTest
    let pending = true
    packageMutationAfterTargetMoveInterruptForTest = async () => {
      if (!pending) return
      pending = false
      throw new PackageMutationAbruptTerminationForTest()
    }
    return () => {
      packageMutationAfterTargetMoveInterruptForTest = previous
    }
  }

  export function failAfterBackupRemovalBeforeJournalRemovalOnce() {
    const previous = packageMutationAfterBackupRemovalFailureForTest
    let pending = true
    packageMutationAfterBackupRemovalFailureForTest = async () => {
      if (!pending) return
      pending = false
      throw new Error("Injected replacement journal removal failure after commit")
    }
    return () => {
      packageMutationAfterBackupRemovalFailureForTest = previous
    }
  }

  export function interruptAfterTargetInstallBeforeBackupCleanupOnce() {
    const previous = packageMutationAfterTargetInstallInterruptForTest
    let pending = true
    packageMutationAfterTargetInstallInterruptForTest = async () => {
      if (!pending) return
      pending = false
      throw new PackageMutationAbruptTerminationForTest()
    }
    return () => {
      packageMutationAfterTargetInstallInterruptForTest = previous
    }
  }
}
export interface ImportDirectoryInput {
  projectDirectory: string
  sourceDirectory: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  generation?: ExpertSquadGenerationMetadata
  expectedCurrentPackageDigest?: string
  beforeReplace?: (loaded: ExpertSquadRegistry.LoadedPackage) => Promise<void>
}

export interface ValidateDirectoryInput {
  projectDirectory: string
  sourceDirectory: string
}

export interface ImportArchiveInput {
  projectDirectory: string
  archiveBase64: string
  filename?: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  expectedCurrentPackageDigest?: string
  expectedNamespace?: string
  expectedID?: string
  expectedVersion?: string
  expectedPackageDigest?: string
  beforeReplace?: (loaded: ExpertSquadRegistry.LoadedPackage) => Promise<void>
}

export interface ExportInput {
  projectDirectory: string
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
}

export interface InstalledPackageRevision {
  installationScope: ExpertSquadPackageLocations.InstallationScope
  projectDirectory: string | null
  namespace: string
  id: string
  version: string | null
  packageDigest: string
  targetRoot: string
}

export type PackageMutationReceipt =
  | { operation: "installed"; before: null; after: InstalledPackageRevision }
  | { operation: "unchanged"; before: InstalledPackageRevision; after: InstalledPackageRevision }
  | {
      operation: "replaced" | "restored"
      before: InstalledPackageRevision
      after: InstalledPackageRevision
    }

export type DurableMutationReceipt = {
  identity: { taskID: string; artifactID: string }
  commit: (receipt: PackageMutationReceipt) => Promise<void>
}

export const ExpertSquadPackageMutationConflictError = NamedError.create(
  "ExpertSquadPackageMutationConflictError",
  z.object({
    message: z.string(),
    id: z.string(),
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    expectedCurrentPackageDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    actualCurrentPackageDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  }),
)

export const ExpertSquadReplacementSkillMountConflictError = NamedError.create(
  "ExpertSquadReplacementSkillMountConflictError",
  z.object({
    message: z.string(),
    id: z.string(),
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    conflicts: z.array(
      z.object({
        scope: z.enum(["project", "session"]),
        targetID: z.string(),
        agentID: z.string(),
        reason: z.enum(["undeclared_agent", "not_skill_mountable"]),
        skillRefs: z.array(z.string()),
      }),
    ),
  }),
)

export interface ExportResult {
  namespace: string
  id: string
  version: string
  packageDigest: string
  filename: string
  bytes: Uint8Array
  archiveSha256: string
  fileCount: number
}

export interface ReleasePayloadResult {
  installed: PackageMutationReceipt[]
  skipped: PackageMutationReceipt[]
}

interface PayloadMarketAgent {
  id: string
  label: string
  description?: string
  baseRole: string
}

export interface PayloadMarketItem {
  namespace: string
  id: string
  name: string
  label: string
  description?: string
  version: string
  productPillars: ProductPillar[]
  packageDigest: string
  selectorSummary: string
  agents: PayloadMarketAgent[]
  skillCount: number
  toolCount: number
  mcpCount: number
  installations: Array<{
    installationScope: ExpertSquadPackageLocations.InstallationScope
    installedVersion: string | null
    installedPackageDigest: string
    updateAvailable: boolean
  }>
}

interface PayloadMarketIndexItem {
  namespace: string
  id: string
  name: string
  label: string
  description?: string
  version: string
  productPillars: ProductPillar[]
  installationScopes: ExpertSquadPackageLocations.InstallationScope[]
}

export interface PayloadMarketPage {
  catalogRevision: string
  entries: PayloadMarketIndexItem[]
  nextCursor: string | null
  totalCount: number
}

export type PayloadMarketAvailability = "all" | "available" | "installed"

export type InstallPayloadResult = PackageMutationReceipt

export interface UninstallResult {
  namespace: string
  id: string
  targetRoot: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
}

export interface UpdateResult {
  source: PackageUpdateClient.Source
  receipt: PackageMutationReceipt
}
