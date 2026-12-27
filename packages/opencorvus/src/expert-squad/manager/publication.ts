import { ExpertSquadRegistry } from "../registry"
import { ExpertSquadPackageLocations } from "../locations"
import { type ExpertSquadGenerationMetadata, writeExpertSquadInstallationMetadata } from "../installation-metadata"
import {
  type DurableMutationReceipt,
  type PackageMutationReceipt,
  packageMutationAfterTargetMoveInterruptForTest,
  packageMutationAfterTargetInstallInterruptForTest,
  evolutionMutationInterruptForTest,
  packageMutationAfterBackupRemovalFailureForTest,
  EvolutionMutationAbruptTerminationForTest,
  PackageMutationAbruptTerminationForTest,
  type ImportDirectoryInput,
} from "./contracts"
import { Filesystem } from "@/util/filesystem"
import {
  targetRootForLocation,
  reconcilePackageReplacementJournal,
  reconcileEvolutionMutationJournal,
  scratchBaseForLocation,
  stagingRootForLocation,
  backupRootForLocation,
  discardRootForLocation,
  type EvolutionMutationJournal,
  evolutionMutationJournalPath,
  type PackageReplacementJournal,
  packageReplacementJournalPath,
  writeMutationJournal,
  committedEvolutionReceipt,
  EvolutionMutationCleanupPendingError,
  log,
} from "../package-journal"
import { ExpertSquadInstallLock } from "../install-lock"
import { pendingUninstall } from "./uninstall"
import {
  installationExistingPackage,
  assertNoCrossNamespaceDuplicate,
  installedRevision,
  mutationConflict,
  loadImportableSourceDirectory,
} from "./identity-and-recovery"
import { randomUUID } from "node:crypto"
import { lstat, mkdir, rm, cp, rename } from "fs/promises"
import { assertInside } from "../package-archive-input"
import path from "path"
import { Database } from "@/storage/db"
import { ExpertSquadCleanup } from "../cleanup"
import { ExpertSquadConfigurationStore } from "../configuration"
import { findExactWorktreeRow } from "@/project/project-identity"

export async function publishLoadedSourceDirectory(input: {
  projectDirectory: string
  sourceDirectory: string
  loaded: ExpertSquadRegistry.LoadedPackage
  expectedCurrentPackageDigest?: string
  allowUnchangedSameBytes?: boolean
  replacementOperation?: "replaced" | "restored"
  targetLocation: ExpertSquadPackageLocations.Location
  generation?: ExpertSquadGenerationMetadata
  durableReceipt?: DurableMutationReceipt
  beforeReplace?: (loaded: ExpertSquadRegistry.LoadedPackage) => Promise<void>
}): Promise<PackageMutationReceipt> {
  const source = Filesystem.resolve(input.sourceDirectory)
  const loaded = input.loaded
  const targetLocation = input.targetLocation
  const target = targetRootForLocation(targetLocation, loaded.namespace, loaded.id)
  return ExpertSquadInstallLock.run(loaded.id, async (lease) => {
    if (await pendingUninstall(targetLocation, loaded.id))
      throw new Error("Resume the pending expert squad uninstall before replacing this package")
    await reconcilePackageReplacementJournal({
      location: targetLocation,
      id: loaded.id,
    })
    await reconcileEvolutionMutationJournal({
      location: targetLocation,
      id: loaded.id,
    })
    const existingIdentity = await installationExistingPackage({
      projectDirectory: input.projectDirectory,
      targetLocation,
      id: loaded.id,
      target,
    })
    assertNoCrossNamespaceDuplicate({ id: loaded.id, target, existing: existingIdentity })
    const base = targetLocation.packagesRoot
    const scratch = scratchBaseForLocation(targetLocation)
    const installLabel = `${loaded.namespace}-${loaded.id}`
    const operationID = randomUUID()
    const staging = stagingRootForLocation(targetLocation, installLabel, operationID)
    const backup = backupRootForLocation(targetLocation, installLabel, operationID)
    const discard = discardRootForLocation(targetLocation, installLabel, operationID)
    const targetState = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (targetState?.isSymbolicLink()) throw new Error(`Expert squad target is a symbolic link: ${target}`)
    if (targetState && !targetState.isDirectory()) {
      throw new Error(`Expert squad target exists and is not a directory: ${target}`)
    }
    const existing = !!targetState
    const beforeLoaded = existing
      ? await ExpertSquadRegistry.readInstalledPackageRevision(target, { preserveSnapshot: true })
      : undefined
    const before = beforeLoaded
      ? installedRevision({
          projectDirectory: input.projectDirectory,
          installationScope: targetLocation.kind,
          loaded: beforeLoaded,
          targetRoot: target,
        })
      : null

    if (
      existing &&
      input.expectedCurrentPackageDigest !== undefined &&
      input.expectedCurrentPackageDigest !== before?.packageDigest
    ) {
      throw mutationConflict({
        id: loaded.id,
        installationScope: targetLocation.kind,
        expectedCurrentPackageDigest: input.expectedCurrentPackageDigest ?? null,
        actualCurrentPackageDigest: before?.packageDigest ?? null,
      })
    }
    if (!existing && input.expectedCurrentPackageDigest !== undefined) {
      throw mutationConflict({
        id: loaded.id,
        installationScope: targetLocation.kind,
        expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
        actualCurrentPackageDigest: null,
      })
    }
    if (existing && input.allowUnchangedSameBytes && before?.packageDigest === loaded.packageDigest) {
      return { operation: "unchanged", before, after: before }
    }
    if (existing && !input.replacementOperation) {
      throw mutationConflict({
        id: loaded.id,
        installationScope: targetLocation.kind,
        expectedCurrentPackageDigest: null,
        actualCurrentPackageDigest: before!.packageDigest,
      })
    }
    if (existing) {
      const projectID =
        targetLocation.kind === "project" ? (await findExactWorktreeRow(input.projectDirectory))?.id ?? null : null
      if (targetLocation.kind === "global" || projectID) {
        await ExpertSquadConfigurationStore.assertStoredCompatible({
          identity: {
            installationScope: targetLocation.kind,
            projectID,
            namespace: loaded.namespace,
            id: loaded.id,
          },
          configuration: loaded.manifest.configuration,
        })
      }
      if (input.beforeReplace) {
        await input.beforeReplace(loaded)
      }
    }

    await mkdir(base, { recursive: true })
    await mkdir(scratch, { recursive: true })
    assertInside(scratch, staging, "expert squad staging root")
    assertInside(scratch, backup, "expert squad replacement backup")
    assertInside(scratch, discard, "expert squad replacement discard")
    assertInside(base, target, "expert squad target root")
    await mkdir(path.dirname(target), { recursive: true })
    await rm(staging, { recursive: true, force: true })
    await rm(backup, { recursive: true, force: true })
    await rm(discard, { recursive: true, force: true })

    let targetMoved = false
    let targetInstalled = false
    let committedReceipt: PackageMutationReceipt | undefined
    let completedReceipt: PackageMutationReceipt | undefined
    let mutationJournal: EvolutionMutationJournal | undefined
    const journalPath = evolutionMutationJournalPath(targetLocation, loaded.id)
    let replacementJournal: PackageReplacementJournal | undefined
    let replacementJournalWritten = false
    const replacementJournalFile = packageReplacementJournalPath(targetLocation, loaded.id)
    try {
      await cp(source, staging, {
        recursive: true,
        force: false,
        errorOnExist: true,
        verbatimSymlinks: true,
      })
      if (input.generation) await writeExpertSquadInstallationMetadata(staging, input.generation)
      // The source package above has already passed the complete Registry
      // validation, including tool compilation. Recompiling from `staging`
      // before publication leaves Bun build file handles on that temporary
      // tree on Windows and makes the following atomic rename fail with
      // Error: operation not permitted (EPERM). Verify the copied bytes and canonical identity without
      // compiling staging-path tools; the final-path load below performs the
      // complete installed-package validation.
      const staged = await ExpertSquadRegistry.loadCatalogPackage(staging, { canonicalFolder: false })
      if (staged.id !== loaded.id) {
        throw new Error(`Expert squad package id changed during import: expected ${loaded.id}, got ${staged.id}`)
      }
      if (staged.namespace !== loaded.namespace) {
        throw new Error(
          `Expert squad package namespace changed during import: expected ${loaded.namespace}, got ${staged.namespace}`,
        )
      }
      if (staged.packageDigest !== loaded.packageDigest) {
        throw new Error(
          `Expert squad package bytes changed during import: expected ${loaded.packageDigest}, got ${staged.packageDigest}`,
        )
      }

      if (input.durableReceipt) {
        if (!before) throw new Error("Durable expert squad evolution mutation requires an installed prior revision")
        const journal: EvolutionMutationJournal = {
          protocol: "opencorvus/expert-squad-evolution-mutation-intent@2",
          databaseAuthority: Database.Identity(),
          operationID,
          identity: input.durableReceipt.identity,
          target,
          staging,
          backup,
          discard,
          installationScope: targetLocation.kind,
          projectDirectory: before.projectDirectory,
          namespace: loaded.namespace,
          id: loaded.id,
          managerOperation: input.replacementOperation!,
          beforePackageDigest: before.packageDigest,
          afterPackageDigest: loaded.packageDigest,
        }
        await writeMutationJournal(journalPath, journal)
        mutationJournal = journal
      } else {
        replacementJournal = {
          protocol: "opencorvus/expert-squad-package-replacement-intent@1",
          operationID,
          target,
          staging,
          backup,
          discard,
          installationScope: targetLocation.kind,
          projectDirectory: targetLocation.kind === "project" ? Filesystem.resolve(input.projectDirectory) : null,
          namespace: loaded.namespace,
          id: loaded.id,
          beforePackageDigest: before?.packageDigest ?? null,
          afterPackageDigest: loaded.packageDigest,
        }
        await writeMutationJournal(replacementJournalFile, replacementJournal)
        replacementJournalWritten = true
      }

      if (existing) {
        await rename(target, backup)
        targetMoved = true
        await packageMutationAfterTargetMoveInterruptForTest?.()
      }
      await rename(staging, target)
      targetInstalled = true
      const installed = await ExpertSquadRegistry.loadPackage(target)
      await ExpertSquadRegistry.invalidateAvailable()
      const after = installedRevision({
        projectDirectory: input.projectDirectory,
        installationScope: targetLocation.kind,
        loaded: installed,
        targetRoot: target,
      })
      const receipt: PackageMutationReceipt = !before
        ? { operation: "installed", before: null, after }
        : { operation: input.replacementOperation!, before, after }
      completedReceipt = receipt
      await packageMutationAfterTargetInstallInterruptForTest?.()
      await evolutionMutationInterruptForTest?.()
      if (input.durableReceipt) {
        await input.durableReceipt.commit(receipt)
        if (!mutationJournal || !committedEvolutionReceipt(mutationJournal))
          throw new Error("Expert squad evolution mutation receipt was not durably committed")
        committedReceipt = receipt
      }
      if (replacementJournal?.beforePackageDigest === null) {
        await writeMutationJournal(replacementJournalFile, { ...replacementJournal, firstInstallValidated: true })
        committedReceipt = receipt
      } else {
        await rm(backup, { recursive: true, force: true })
      }
      if (replacementJournal) await packageMutationAfterBackupRemovalFailureForTest?.()
      if (input.durableReceipt) await rm(journalPath)
      if (replacementJournal) await rm(replacementJournalFile)
      return receipt
    } catch (error) {
      if (
        error instanceof EvolutionMutationAbruptTerminationForTest ||
        error instanceof PackageMutationAbruptTerminationForTest
      ) {
        throw error
      }
      if (input.durableReceipt && mutationJournal) {
        let durableReceipt
        try {
          durableReceipt = committedEvolutionReceipt(mutationJournal)
        } catch (readError) {
          throw new AggregateError(
            [error, readError],
            "Expert squad mutation receipt outcome is unavailable; journaled target is preserved",
          )
        }
        if (durableReceipt) {
          committedReceipt ??= durableReceipt.manager_receipt
          if (!committedReceipt) throw new Error("Committed expert squad mutation has no exact Manager receipt")
          try {
            await reconcileEvolutionMutationJournal({
              location: targetLocation,
              id: loaded.id,
            })
          } catch (cleanupError) {
            if (!(cleanupError instanceof EvolutionMutationCleanupPendingError)) throw cleanupError
            log.error("Committed expert squad mutation cleanup remains journaled", {
              error: cleanupError,
              journalPath,
              receiptIdentity: input.durableReceipt.identity,
            })
          }
          return committedReceipt
        }
        try {
          await reconcileEvolutionMutationJournal({
            location: targetLocation,
            id: loaded.id,
            confirmedUncommitted: lease,
          })
        } catch (recoveryError) {
          throw new AggregateError(
            [error, recoveryError],
            "Expert squad evolution mutation rollback remains journaled for recovery",
            { cause: error },
          )
        }
        throw error
      }
      if (replacementJournalWritten) {
        let disposition: "none" | "rolled-back" | "committed"
        try {
          disposition = await reconcilePackageReplacementJournal({
            location: targetLocation,
            id: loaded.id,
          })
        } catch (recoveryError) {
          if (committedReceipt) {
            log.warn("Committed first-install cleanup remains journaled", { operationID, error, recoveryError })
            return committedReceipt
          }
          throw new AggregateError(
            [error, recoveryError],
            "Expert squad package replacement outcome remains journaled for recovery",
            { cause: error },
          )
        }
        if (disposition === "committed") {
          if (!completedReceipt)
            throw new Error("Committed expert squad package replacement has no exact Manager receipt")
          return completedReceipt
        }
        if (disposition === "rolled-back") throw error
        throw new AggregateError([error], "Expert squad package replacement journal disappeared before recovery", {
          cause: error,
        })
      }
      const cleanupActions: Array<() => Promise<void>> = [() => rm(staging, { recursive: true, force: true })]
      if (targetMoved) {
        cleanupActions.push(async () => {
          await rm(target, { recursive: true, force: true })
          await rename(backup, target)
        })
      } else if (targetInstalled) {
        cleanupActions.push(() => rm(target, { recursive: true, force: true }))
      }
      if (targetMoved || targetInstalled) cleanupActions.push(() => ExpertSquadRegistry.invalidateAvailable())
      return await ExpertSquadCleanup.rethrowWithFailures(
        error,
        ExpertSquadCleanup.packageInstallationFailureMessage,
        cleanupActions,
      )
    }
  })
}

export async function installSourceDirectory(input: ImportDirectoryInput & { allowUnchangedSameBytes?: boolean }) {
  const loaded = await loadImportableSourceDirectory(input)
  return publishLoadedSourceDirectory({
    projectDirectory: input.projectDirectory,
    sourceDirectory: input.sourceDirectory,
    loaded,
    expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
    allowUnchangedSameBytes: input.allowUnchangedSameBytes ?? true,
    replacementOperation: input.expectedCurrentPackageDigest === undefined ? undefined : "replaced",
    targetLocation: ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory),
    generation: input.generation,
    beforeReplace: input.beforeReplace,
  })
}

export async function importDirectory(input: ImportDirectoryInput): Promise<PackageMutationReceipt> {
  return installSourceDirectory(input)
}
