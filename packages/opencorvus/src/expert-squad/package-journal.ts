import { randomUUID } from "node:crypto"
import { lstat, open, readFile, readdir, rename, rm, writeFile } from "fs/promises"
import path from "path"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import { ExpertSquadInstallLock } from "./install-lock"
import { ExpertSquadPackageLocations } from "./locations"
import z from "zod"
import { Log } from "@/util/log"
import { Database } from "@/storage/db"
import { readExpertSquadMutationReceipt } from "@/engine/expert-squad-mutation-receipt"
import {
  listPendingExpertSquadMutationPreservations,
  listPendingExpertSquadMutationPreservationSubjects,
  preserveExpertSquadMutationEvidence,
  readExpertSquadMutationPreservation,
} from "./mutation-preservation"
import { ExpertSquadIDSchema, ExpertSquadNamespaceSchema } from "./id"
import { assertInside } from "./package-archive-input"
import { packageDigest } from "./registry/tree"
import { parseID } from "./registry/contract"
import { invalidateAvailable } from "./registry/inventory-cache"

async function retirePackageJournal(journalPath: string) {
  await invalidateAvailable()
  await rm(journalPath)
}

export const log = Log.create({ service: "expert-squad.package-manager" })

export class EvolutionMutationCleanupPendingError extends Error {
  constructor(cause: unknown) {
    super("Committed expert squad mutation cleanup remains pending", { cause })
    this.name = "EvolutionMutationCleanupPendingError"
  }
}

export function scratchBaseForLocation(location: ExpertSquadPackageLocations.Location) {
  return path.join(location.configRoot, "expert-squad-staging")
}

export function targetRootForLocation(location: ExpertSquadPackageLocations.Location, namespace: string, id: string) {
  return path.join(location.packagesRoot, namespace, id)
}

export function stagingRootForLocation(location: ExpertSquadPackageLocations.Location, label: string, operationID: string) {
  return path.join(scratchBaseForLocation(location), `.staging-${label}-${operationID}`)
}

export function backupRootForLocation(location: ExpertSquadPackageLocations.Location, label: string, operationID: string) {
  return path.join(scratchBaseForLocation(location), `.replace-${label}-${operationID}`)
}

export function discardRootForLocation(location: ExpertSquadPackageLocations.Location, label: string, operationID: string) {
  return path.join(scratchBaseForLocation(location), `.discard-${label}-${operationID}`)
}

const EvolutionMutationJournalSchema = z
  .object({
    protocol: z.enum([
      "opencorvus/expert-squad-evolution-mutation-intent@1",
      "opencorvus/expert-squad-evolution-mutation-intent@2",
    ]),
    databaseAuthority: z.string().uuid().optional(),
    operationID: z.string().uuid(),
    identity: z.object({ taskID: z.string().min(1), artifactID: z.string().min(1) }).strict(),
    target: z.string().min(1),
    staging: z.string().min(1),
    backup: z.string().min(1),
    discard: z.string().min(1),
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    projectDirectory: z.string().min(1).nullable(),
    namespace: ExpertSquadNamespaceSchema,
    id: ExpertSquadIDSchema,
    managerOperation: z.enum(["replaced", "restored"]),
    beforePackageDigest: z.string().regex(/^[a-f0-9]{64}$/),
    afterPackageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .superRefine((journal, context) => {
    if (journal.protocol.endsWith("@2") && journal.databaseAuthority === undefined)
      context.addIssue({
        code: "custom",
        path: ["databaseAuthority"],
        message: "Current mutation journal requires its original database authority",
      })
    if (journal.protocol.endsWith("@1") && journal.databaseAuthority !== undefined)
      context.addIssue({
        code: "custom",
        path: ["databaseAuthority"],
        message: "Historical journal cannot acquire a later database authority",
      })
  })

export type EvolutionMutationJournal = z.infer<typeof EvolutionMutationJournalSchema>

const PackageReplacementJournalSchema = z
  .object({
    protocol: z.literal("opencorvus/expert-squad-package-replacement-intent@1"),
    operationID: z.string().uuid(),
    target: z.string().min(1),
    staging: z.string().min(1),
    backup: z.string().min(1),
    discard: z.string().min(1),
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    projectDirectory: z.string().min(1).nullable(),
    namespace: ExpertSquadNamespaceSchema,
    id: ExpertSquadIDSchema,
    beforePackageDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    firstInstallValidated: z.literal(true).optional(),
    afterPackageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

export type PackageReplacementJournal = z.infer<typeof PackageReplacementJournalSchema>

export function evolutionMutationJournalPath(location: ExpertSquadPackageLocations.Location, id: string) {
  return path.join(scratchBaseForLocation(location), `.evolution-mutation-${id}.json`)
}

export function packageReplacementJournalPath(location: ExpertSquadPackageLocations.Location, id: string) {
  return path.join(scratchBaseForLocation(location), `.package-replacement-${id}.json`)
}

export async function writeMutationJournal(file: string, value: EvolutionMutationJournal | PackageReplacementJournal) {
  const temporary = `${file}.${randomUUID()}.tmp`
  const bytes = JSON.stringify(value)
  let published = false
  try {
    await writeFile(temporary, bytes, { encoding: "utf8", flag: "wx" })
    const handle = await open(temporary, "r+")
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
    published = true
    if (process.platform !== "win32") {
      const directory = await open(path.dirname(file), "r")
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
    }
  } catch (error) {
    const cleanup = await Promise.allSettled([
      rm(temporary, { force: true }),
      ...(published ? [rm(file, { force: true })] : []),
    ])
    const failures = cleanup.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failures.length > 0)
      throw new AggregateError(
        [error, ...failures.map((failure) => failure.reason)],
        "Expert squad mutation journal write failed and temporary cleanup was incomplete",
        { cause: error },
      )
    throw error
  }
}

type PackagePathState =
  | { kind: "absent" }
  | { kind: "package"; packageDigest: string }
  | { kind: "partial" }
  | { kind: "undetermined" }

// A package whose own content proves it incomplete is disposable. A package the
// environment merely refused to read is not: treating a permission, lock, or
// device fault as "incomplete" would let recovery discard or overwrite a valid
// installed revision. Only a missing member is content-level incompleteness.
function packageInspectionProvesIncomplete(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (typeof code !== "string") return true
  return code === "ENOENT" || code === "ENOTDIR"
}

export async function packageStateAt(root: string): Promise<PackagePathState> {
  const state = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (!state) return { kind: "absent" }
  if (!state.isDirectory() || state.isSymbolicLink())
    throw new Error(`Expert squad mutation recovery path is not an ordinary directory: ${root}`)
  try {
    return {
      kind: "package",
      packageDigest: await packageDigest(root),
    }
  } catch (error) {
    if (packageInspectionProvesIncomplete(error)) return { kind: "partial" }
    log.warn("expert squad package state is undetermined", { root, error })
    return { kind: "undetermined" }
  }
}

export function packageStateHasDigest(state: PackagePathState, packageDigest: string) {
  return state.kind === "package" && state.packageDigest === packageDigest
}

export function packageStateIsDisposable(state: PackagePathState, expectedPackageDigest: string) {
  return state.kind === "absent" || state.kind === "partial" || packageStateHasDigest(state, expectedPackageDigest)
}

function assertMutationJournalLocation(
  journal: {
    target: string
    staging: string
    backup: string
    discard: string
    operationID: string
    installationScope: ExpertSquadPackageLocations.InstallationScope
    projectDirectory: string | null
    namespace: string
    id: string
  },
  location: ExpertSquadPackageLocations.Location,
  id: string,
) {
  if (
    journal.id !== id ||
    journal.installationScope !== location.kind ||
    (location.kind === "global" && journal.projectDirectory !== null) ||
    (location.kind === "project" &&
      (journal.projectDirectory === null ||
        Filesystem.normalizePath(ProjectRuntimePaths.projectConfigRoot(journal.projectDirectory)) !==
          Filesystem.normalizePath(location.configRoot)))
  ) {
    throw new Error("Expert squad mutation journal installation identity does not equal its catalog location")
  }
  const target = targetRootForLocation(location, journal.namespace, journal.id)
  const scratch = scratchBaseForLocation(location)
  const label = `${journal.namespace}-${journal.id}`
  const expectedPaths = {
    target,
    staging: stagingRootForLocation(location, label, journal.operationID),
    backup: backupRootForLocation(location, label, journal.operationID),
    discard: discardRootForLocation(location, label, journal.operationID),
  }
  assertInside(location.packagesRoot, expectedPaths.target, "expert squad mutation journal target root")
  assertInside(scratch, expectedPaths.staging, "expert squad mutation journal staging root")
  assertInside(scratch, expectedPaths.backup, "expert squad mutation journal backup root")
  assertInside(scratch, expectedPaths.discard, "expert squad mutation journal discard root")
  for (const [kind, expected] of Object.entries(expectedPaths)) {
    if (journal[kind as keyof typeof expectedPaths] !== expected) {
      throw new Error(`Expert squad mutation journal ${kind} does not equal ${expected}`)
    }
  }
}

export async function reconcilePackageReplacementJournal(input: {
  location: ExpertSquadPackageLocations.Location
  id: string
}): Promise<"none" | "rolled-back" | "committed"> {
  const journalPath = packageReplacementJournalPath(input.location, input.id)
  const text = await readFile(journalPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (text === undefined) return "none"
  const journal = PackageReplacementJournalSchema.parse(JSON.parse(text))
  assertMutationJournalLocation(journal, input.location, input.id)
  const [targetState, stagingState, backupState, discardState] = await Promise.all([
    packageStateAt(journal.target),
    packageStateAt(journal.staging),
    packageStateAt(journal.backup),
    packageStateAt(journal.discard),
  ])

  // A first install has no backup to mark its commit point. Validation
  // publishes that fact atomically before the temporary journal is retired.
  if (journal.beforePackageDigest === null) {
    if (backupState.kind !== "absent" || discardState.kind !== "absent" ||
        !packageStateIsDisposable(stagingState, journal.afterPackageDigest))
      throw new Error("Unexpected first-install recovery paths")
    const published = packageStateHasDigest(targetState, journal.afterPackageDigest)
    if (journal.firstInstallValidated ? !published : !published && targetState.kind !== "absent")
      throw new Error("First-install target differs from its journal")
    if (published && !journal.firstInstallValidated) await rm(journal.target, { recursive: true, force: true })
    await rm(journal.staging, { recursive: true, force: true })
    await retirePackageJournal(journalPath)
    return journal.firstInstallValidated ? "committed" : "rolled-back"
  }

  if (
    packageStateHasDigest(targetState, journal.beforePackageDigest) &&
    packageStateIsDisposable(stagingState, journal.afterPackageDigest) &&
    backupState.kind === "absent" &&
    packageStateIsDisposable(discardState, journal.afterPackageDigest)
  ) {
    await rm(journal.staging, { recursive: true, force: true })
    await rm(journal.discard, { recursive: true, force: true })
    await retirePackageJournal(journalPath)
    return "rolled-back"
  }
  if (
    packageStateHasDigest(backupState, journal.beforePackageDigest) &&
    (targetState.kind === "absent" || packageStateHasDigest(targetState, journal.afterPackageDigest)) &&
    packageStateIsDisposable(stagingState, journal.afterPackageDigest) &&
    packageStateIsDisposable(discardState, journal.afterPackageDigest)
  ) {
    if (packageStateHasDigest(targetState, journal.afterPackageDigest)) {
      if (discardState.kind !== "absent") await rm(journal.discard, { recursive: true, force: true })
      await rename(journal.target, journal.discard)
    }
    await rename(journal.backup, journal.target)
    await rm(journal.staging, { recursive: true, force: true })
    await rm(journal.discard, { recursive: true, force: true })
    await retirePackageJournal(journalPath)
    return "rolled-back"
  }
  if (
    packageStateHasDigest(targetState, journal.afterPackageDigest) &&
    packageStateIsDisposable(stagingState, journal.afterPackageDigest) &&
    (backupState.kind === "absent" || backupState.kind === "partial") &&
    discardState.kind === "absent"
  ) {
    await rm(journal.staging, { recursive: true, force: true })
    await rm(journal.backup, { recursive: true, force: true })
    await retirePackageJournal(journalPath)
    return "committed"
  }
  throw new Error("Expert squad package replacement journal has an unknown interrupted filesystem state")
}

export function committedEvolutionReceipt(journal: EvolutionMutationJournal) {
  if (journal.databaseAuthority !== undefined && journal.databaseAuthority !== Database.Identity()) return undefined
  const identity = journal.identity
  const row = Database.use((db) => readExpertSquadMutationReceipt(db, identity.artifactID))
  if (!row) return undefined
  if (row.task_id !== identity.taskID)
    throw new Error("Expert squad mutation journal receipt belongs to a foreign Artifact partition")
  const envelope = row.envelope
  const receipt = row.receipt
  // The journal proves what the Manager did; the receipt's own operation
  // names what authorized it. Only restoration is pinned one-to-one — every
  // other authorization installs, so a new one must not have to edit this.
  const restoring = journal.managerOperation === "restored"
  if (
    (receipt.operation === "restoration") !== restoring ||
    receipt.authorization.task_id !== journal.identity.taskID ||
    envelope.producer.operation_id !== receipt.authorization.message_id ||
    receipt.target.scope !== journal.installationScope ||
    receipt.target.project_directory !== journal.projectDirectory ||
    receipt.target.namespace !== journal.namespace ||
    receipt.target.id !== journal.id ||
    receipt.before_digest !== journal.beforePackageDigest ||
    receipt.after_digest !== journal.afterPackageDigest ||
    receipt.manager_receipt.operation !== journal.managerOperation ||
    receipt.manager_receipt.before?.targetRoot !== journal.target ||
    receipt.manager_receipt.after.targetRoot !== journal.target
  )
    throw new Error("Expert squad mutation journal receipt does not equal the exact journaled mutation")
  return receipt
}

export async function reconcileEvolutionMutationJournal(input: {
  location: ExpertSquadPackageLocations.Location
  id: string
  confirmedUncommitted?: ExpertSquadInstallLock.Lease
}) {
  const journalPath = evolutionMutationJournalPath(input.location, input.id)
  const text = await readFile(journalPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  const current = text === undefined ? undefined : EvolutionMutationJournalSchema.parse(JSON.parse(text))
  if (current) assertMutationJournalLocation(current, input.location, input.id)
  const pending = await listPendingExpertSquadMutationPreservations({
    configRoot: input.location.configRoot,
    id: input.id,
  })
  const preserved: Awaited<ReturnType<typeof reconcileEvolutionMutationEvidence>>[] = []
  let currentResult: Awaited<ReturnType<typeof reconcileEvolutionMutationEvidence>> | undefined
  for (const occurrence of pending) {
    const originalText = z.string().parse(occurrence.intent.payload.journalText)
    const original = EvolutionMutationJournalSchema.parse(JSON.parse(originalText))
    assertMutationJournalLocation(original, input.location, input.id)
    if (original.operationID !== occurrence.intent.occurrenceID)
      throw new Error("Pending mutation preservation does not own its original journal operation")
    if (current?.operationID === original.operationID && text !== originalText)
      throw new Error("Current mutation journal differs from its preservation original")
    const result = await reconcileEvolutionMutationEvidence({
      ...input,
      journal: original,
      journalText: originalText,
      retireCurrentJournal: originalText === text,
    })
    preserved.push(result)
    if (originalText === text) currentResult = result
  }
  if (currentResult) return currentResult
  if (current && text !== undefined)
    return reconcileEvolutionMutationEvidence({
      ...input,
      journal: current,
      journalText: text,
      retireCurrentJournal: true,
    })
  return preserved.length
    ? { disposition: "preservations_completed" as const, occurrences: preserved }
    : { disposition: "none" as const }
}

async function reconcileEvolutionMutationEvidence(input: {
  location: ExpertSquadPackageLocations.Location
  id: string
  journal: EvolutionMutationJournal
  journalText: string
  retireCurrentJournal: boolean
  confirmedUncommitted?: ExpertSquadInstallLock.Lease
}) {
  const journal = input.journal
  const text = input.journalText
  const journalPath = evolutionMutationJournalPath(input.location, input.id)
  const committed = committedEvolutionReceipt(journal)
  const targetState = await packageStateAt(journal.target)
  const backupState = await packageStateAt(journal.backup)
  const discardState = await packageStateAt(journal.discard)
  const preserveEvidence = () =>
    preserveExpertSquadMutationEvidence({
      configRoot: input.location.configRoot,
      id: input.id,
      journalPath,
      journalText: text,
      journal,
      databaseAuthority: Database.Identity(),
      retireCurrentJournal: input.retireCurrentJournal,
      ...(committed ? { commitReceiptIdentity: journal.identity } : {}),
      ...(committed && !packageStateHasDigest(targetState, journal.afterPackageDigest)
        ? { disposition: "committed_revision_changed" as const }
        : {}),
      targetRevision: {
        expectedPackageDigest: journal.afterPackageDigest,
        observedPackageDigest: targetState.kind === "package" ? targetState.packageDigest : null,
      },
    })
  const priorPreservation = await readExpertSquadMutationPreservation({
    configRoot: input.location.configRoot,
    id: input.id,
    operationID: journal.operationID,
  })
  if (priorPreservation) {
    // A restored database may expose a later commit while this earlier file
    // preservation is pending. Its immutable plan still owns every resource.
    const retained = await preserveEvidence()
    return {
      ...retained,
      disposition: committed
        ? packageStateHasDigest(targetState, journal.afterPackageDigest)
          ? ("committed" as const)
          : ("committed_revision_changed" as const)
        : ("commit_receipt_unavailable" as const),
    }
  }
  if (committed) {
    if (!packageStateHasDigest(targetState, journal.afterPackageDigest)) return preserveEvidence()
    const cleanup = await Promise.allSettled([
      rm(journal.backup, { recursive: true, force: true }),
      rm(journal.staging, { recursive: true, force: true }),
      rm(journal.discard, { recursive: true, force: true }),
    ])
    const failures = cleanup.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failures.length > 0)
      throw new EvolutionMutationCleanupPendingError(
        new AggregateError(
          failures.map((failure) => failure.reason),
          "Committed mutation backup cleanup failed",
        ),
      )
    try {
      await retirePackageJournal(journalPath)
    } catch (error) {
      throw new EvolutionMutationCleanupPendingError(error)
    }
    return { disposition: "committed" as const }
  }
  if (!input.confirmedUncommitted) return preserveEvidence()
  ExpertSquadInstallLock.assertHeld(input.confirmedUncommitted, input.id)
  if (journal.databaseAuthority !== Database.Identity())
    throw new Error("Current failed mutation lost its original database authority")
  if (
    packageStateHasDigest(targetState, journal.beforePackageDigest) &&
    backupState.kind === "absent" &&
    packageStateIsDisposable(discardState, journal.afterPackageDigest)
  ) {
    await rm(journal.staging, { recursive: true, force: true })
    await rm(journal.discard, { recursive: true, force: true })
    await retirePackageJournal(journalPath)
    return { disposition: "rolled_back" as const }
  }
  if (!packageStateHasDigest(backupState, journal.beforePackageDigest))
    throw new Error("Uncommitted expert squad mutation journal has no exact prior revision backup")
  if (!(targetState.kind === "absent" || packageStateHasDigest(targetState, journal.afterPackageDigest)))
    throw new Error("Uncommitted expert squad mutation journal target has an unknown revision")
  if (!packageStateIsDisposable(discardState, journal.afterPackageDigest))
    throw new Error("Uncommitted expert squad mutation journal discard has an unknown revision")
  if (packageStateHasDigest(targetState, journal.afterPackageDigest)) {
    if (discardState.kind !== "absent") await rm(journal.discard, { recursive: true, force: true })
    await rename(journal.target, journal.discard)
  }
  await rename(journal.backup, journal.target)
  await rm(journal.staging, { recursive: true, force: true })
  await rm(journal.discard, { recursive: true, force: true })
  await retirePackageJournal(journalPath)
  return { disposition: "rolled_back" as const }
}

export async function reconcileCommittedPackageMutation(input: {
  projectDirectory: string
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
}) {
  const id = parseID(input.id, "expert squad mutation reconciliation id")
  const location = ExpertSquadPackageLocations.resolve(input.installationScope, input.projectDirectory)
  return ExpertSquadInstallLock.run(id, () => reconcileEvolutionMutationJournal({ location, id }))
}

async function reconcilePendingLocations(locations: readonly ExpertSquadPackageLocations.Location[]) {
  for (const location of locations) {
    const scratch = scratchBaseForLocation(location)
    const entries = await readdir(scratch, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue
      const file = path.join(scratch, entry.name)
      // Background reconciliation runs while a project or catalog opens. One
      // unreconcilable journal is retained and reported so a later explicit
      // reconciliation can resolve it; it never blocks the surrounding open.
      try {
        if (entry.name.startsWith(".evolution-mutation-")) {
          const journal = EvolutionMutationJournalSchema.parse(JSON.parse(await readFile(file, "utf8")))
          if (
            Filesystem.normalizePath(file) !==
            Filesystem.normalizePath(evolutionMutationJournalPath(location, journal.id))
          )
            throw new Error(`Expert squad mutation journal filename does not equal its manifest ID: ${file}`)
          await ExpertSquadInstallLock.run(journal.id, () =>
            reconcileEvolutionMutationJournal({ location, id: journal.id }),
          )
          continue
        }
        if (entry.name.startsWith(".package-replacement-")) {
          const journal = PackageReplacementJournalSchema.parse(JSON.parse(await readFile(file, "utf8")))
          if (
            Filesystem.normalizePath(file) !==
            Filesystem.normalizePath(packageReplacementJournalPath(location, journal.id))
          )
            throw new Error(`Expert squad replacement journal filename does not equal its manifest ID: ${file}`)
          await ExpertSquadInstallLock.run(journal.id, () =>
            reconcilePackageReplacementJournal({ location, id: journal.id }),
          )
        }
      } catch (error) {
        log.error("expert squad package mutation journal was retained unreconciled", { file, error })
      }
    }
    const pendingSubjects = await listPendingExpertSquadMutationPreservationSubjects({
      configRoot: location.configRoot,
      onError: (id, error) =>
        log.error("expert squad mutation preservation was retained unreconciled", { id, location, error }),
    })
    for (const subject of pendingSubjects) {
      try {
        const id = parseID(subject, "pending expert squad mutation preservation id")
        await ExpertSquadInstallLock.run(id, () => reconcileEvolutionMutationJournal({ location, id }))
      } catch (error) {
        log.error("expert squad mutation preservation was retained unreconciled", { id: subject, location, error })
      }
    }
  }
}

export function reconcilePendingPackageMutations(projectDirectory: string) {
  return reconcilePendingLocations(ExpertSquadPackageLocations.discover(projectDirectory))
}

export function reconcilePendingGlobalPackageMutations() {
  return reconcilePendingLocations([ExpertSquadPackageLocations.global()])
}

export async function reconcilePendingPackageMutationUnderLease(input: {
  projectDirectory: string
  id: string
  lease: ExpertSquadInstallLock.Lease
}) {
  const id = parseID(input.id, "expert squad mutation reconciliation id")
  ExpertSquadInstallLock.assertHeld(input.lease, id)
  for (const location of ExpertSquadPackageLocations.discover(input.projectDirectory)) {
    await reconcilePackageReplacementJournal({ location, id })
    await reconcileEvolutionMutationJournal({ location, id })
  }
}
