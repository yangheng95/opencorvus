import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { GlobalBus } from "@/bus/global"
import { Database, eq } from "@/storage/db"
import { Session } from "@/session"
import { Filesystem } from "@/util/filesystem"
import { PromotionJournal } from "./promotion-journal"
import { Project } from "./project"
import { ProjectTable } from "./project.sql"
import {
  ensureProjectPromotionFenceInTransaction,
  releaseProjectMaintenanceFencesInTransaction,
} from "./deletion-registry"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { captureProjectOwningInfo } from "./implicit-creation"
import {
  sameJson,
  isAnonymousDirectory,
  PromotionInput,
  PromotionResult,
  PromotionError,
  assertDigest,
  promotionDatabaseSnapshot,
  promotionDatabaseSnapshotInTransaction,
  mappedDirectory,
} from "./promotion-contracts"
import {
  recoverPromotionJournalEntry,
  afterPromotionAdmissions,
  afterPromotionPrepared,
  rollbackPromotion,
} from "./promotion-recovery"

async function promoteOwned(
  input: z.infer<typeof PromotionInput> & { project: Project.Info; beforeMove?: () => Promise<void> },
) {
  const recovered = await recoverPromotionJournalEntry(input.project.id)
  if (recovered === "forward") {
    throw new Error(`Project ${input.project.id} already completed an earlier anonymous promotion`)
  }
  const configuredSource = path.resolve(input.project.worktree)
  const physicalSource = await fs.realpath(configuredSource)
  const source = configuredSource
  if (!isAnonymousDirectory(configuredSource)) {
    throw new PromotionError({
      message: `Only a canonical anonymous project can be converted: ${source}`,
      sourceDirectory: source,
      reason: "not_anonymous",
    })
  }
  const nameStatus = classifyEntryBasename(input.name, process.platform === "win32")
  if (nameStatus !== "valid") {
    throw new PromotionError({
      message:
        nameStatus === "windows-invalid"
          ? `Project name is invalid on Windows: ${input.name}`
          : nameStatus === "windows-reserved"
            ? `Project name is reserved on Windows: ${input.name}`
            : "Project name must be one directory segment.",
      sourceDirectory: source,
      reason: "invalid_name",
    })
  }

  let destinationParent: string
  try {
    destinationParent = await fs.realpath(input.destinationParent)
    if (!(await fs.stat(destinationParent)).isDirectory()) throw new Error("not a directory")
  } catch (cause) {
    throw new PromotionError(
      {
        message: `Destination parent is not an existing directory: ${input.destinationParent}`,
        sourceDirectory: source,
        reason: "invalid_destination",
      },
      { cause },
    )
  }
  const destination = path.join(destinationParent, input.name)
  if (Filesystem.overlaps(source, destination)) {
    throw new PromotionError({
      message: "Anonymous source and named destination must not overlap.",
      sourceDirectory: source,
      destination,
      reason: "path_overlap",
    })
  }
  if (await Filesystem.exists(destination)) {
    throw new PromotionError({
      message: `Destination already exists: ${destination}`,
      sourceDirectory: source,
      destination,
      reason: "destination_exists",
    })
  }

  await input.beforeMove?.()
  const operationID = randomUUID()
  const quarantine = path.join(
    path.dirname(physicalSource),
    `.${path.basename(physicalSource)}.promoting-${operationID}`,
  )
  const staging = path.join(destinationParent, `.opencorvus-promoting-${operationID}`)
  const database = promotionDatabaseSnapshot(input.project.id)
  if (!Project.samePath(database.project.worktree, source)) {
    throw new Error(`Anonymous Project identity changed before promotion intent was recorded: ${input.project.id}`)
  }
  const sourceDigest = await PromotionJournal.digestDirectory(physicalSource)
  let published = false
  // The durable occurrence commits BEFORE the first rename: from this point
  // a process death leaves a journal whose recovery converges the physical
  // and database identities to exactly one side.
  await PromotionJournal.record({
    operationID,
    projectID: input.project.id,
    projectGeneration: database.project.generation,
    source,
    physicalSource,
    quarantine,
    staging,
    destination,
    name: input.name,
    sourceDigest,
    database,
    time_created: Date.now(),
  })
  const promotionAdmissions: ProjectDirectoryAdmission.Token[] = []
  const promotionPhysicalRevalidations: (() => Promise<void>)[] = []
  let destinationAdmission!: ProjectDirectoryAdmission.Token
  let quarantineAdmission!: ProjectDirectoryAdmission.Token
  let stagingAdmission!: ProjectDirectoryAdmission.Token
  try {
    const destinationOwnership = await captureProjectOwningInfo(destination)
    const decision = await ProjectDirectoryAdmission.acquire({
      directory: destination,
      operationID,
      kind: "promotion_publish",
      findOwner: destinationOwnership.findOwner,
    })
    if (decision.outcome === "owned") {
      throw new Project.RegisteredDirectoryConflictError({
        directory: destination,
        projectIDs: [input.project.id, decision.owner.project.id].sort(),
        message: `Promotion destination ${destination} is owned by Project ${decision.owner.project.id}`,
      })
    }
    destinationAdmission = decision.token
    promotionAdmissions.push(destinationAdmission)
    promotionPhysicalRevalidations.push(destinationOwnership.revalidatePhysical)
    for (const [directory, assign] of [
      [quarantine, (token: ProjectDirectoryAdmission.Token) => (quarantineAdmission = token)],
      [staging, (token: ProjectDirectoryAdmission.Token) => (stagingAdmission = token)],
    ] as const) {
      const workspaceOwnership = await captureProjectOwningInfo(directory)
      const workspace = await ProjectDirectoryAdmission.acquire({
        directory,
        operationID,
        kind: "promotion_workspace",
        findOwner: workspaceOwnership.findOwner,
      })
      if (workspace.outcome === "owned") {
        throw new Error(`Promotion workspace ${directory} is owned by Project ${workspace.owner.project.id}`)
      }
      assign(workspace.token)
      promotionAdmissions.push(workspace.token)
      promotionPhysicalRevalidations.push(workspaceOwnership.revalidatePhysical)
    }
    await afterPromotionAdmissions?.()
    for (const revalidate of promotionPhysicalRevalidations) await revalidate()
  } catch (cause) {
    for (const token of promotionAdmissions.reverse()) {
      ProjectDirectoryAdmission.settle(token, () => undefined)
    }
    await PromotionJournal.settle(operationID, "rolled_back", {
      projectID: input.project.id,
      projectGeneration: database.project.generation,
      reason: "promotion destination admission is closed",
    })
    throw cause
  }
  try {
    Database.immediateTransaction((db) => {
      const current = promotionDatabaseSnapshotInTransaction(db, input.project.id)
      if (!sameJson(current, database) || !Project.samePath(current.project.worktree, source)) {
        throw new Error(`Anonymous Project identity changed before promotion fencing: ${input.project.id}`)
      }
      const project = db.select().from(ProjectTable).where(eq(ProjectTable.id, input.project.id)).get()
      if (!project || project.generation !== database.project.generation) {
        throw new Error(`Project generation changed before promotion fencing: ${input.project.id}`)
      }
      ensureProjectPromotionFenceInTransaction(db, { project, operationID })
    })
  } catch (cause) {
    for (const token of promotionAdmissions.reverse()) {
      ProjectDirectoryAdmission.settle(token, () => undefined)
    }
    await PromotionJournal.settle(operationID, "rolled_back", {
      projectID: input.project.id,
      projectGeneration: database.project.generation,
      reason: "promotion admission changed before filesystem publication",
    })
    throw cause
  }
  try {
    for (const revalidate of promotionPhysicalRevalidations) await revalidate()
    await Filesystem.renameAfterTransientContention(physicalSource, quarantine)
    await fs.cp(quarantine, staging, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true })
    await PromotionJournal.markPrepared(operationID, await PromotionJournal.digestDirectory(staging))
    await afterPromotionPrepared?.()
    await Filesystem.renameAfterTransientContention(staging, destination)
    published = true
    await PromotionJournal.markPublished(operationID)
  } catch (cause) {
    return rollbackPromotion({
      cause,
      projectID: input.project.id,
      database,
      physicalSource,
      destination,
      staging,
      quarantine,
      published,
      operationID,
    })
  }

  let preparedDigest: string
  try {
    const prepared = await PromotionJournal.get(input.project.id)
    if (!prepared?.destinationDigest) {
      throw new Error(`Published promotion has no prepared destination digest: ${destination}`)
    }
    preparedDigest = prepared.destinationDigest
    await assertDigest("Promotion prepared destination", destination, preparedDigest)
  } catch (cause) {
    return rollbackPromotion({
      cause,
      projectID: input.project.id,
      database,
      physicalSource,
      destination,
      staging,
      quarantine,
      published,
      operationID,
    })
  }

  try {
    ProjectDirectoryAdmission.settle(destinationAdmission, (db) => {
      Project.beginPromotionCommit(
        { projectID: input.project.id, operationID, expectedGeneration: database.project.generation },
        db,
      )
      Project.relocate(
        {
          projectID: input.project.id,
          operationID,
          expectedGeneration: database.project.generation,
          expectedWorktree: source,
          worktree: destination,
          name: input.name,
          sandboxes: input.project.sandboxes.map((item) => mappedDirectory(item, source, destination)),
          directoryAdmission: destinationAdmission,
        },
        db,
      )
      Session.relocateProject(
        {
          projectID: input.project.id,
          sourceDirectory: source,
          destinationDirectory: destination,
        },
        db,
      )
      Project.finishPromotionCommit(
        { projectID: input.project.id, operationID, expectedGeneration: database.project.generation },
        db,
      )
    })
  } catch (cause) {
    return rollbackPromotion({
      cause,
      projectID: input.project.id,
      database,
      physicalSource,
      destination,
      staging,
      quarantine,
      published,
      operationID,
    })
  }

  await assertDigest("Promotion quarantine", quarantine, sourceDigest)
  await fs.rm(quarantine, { recursive: true, force: false })
  await PromotionJournal.settle(operationID, "committed", {
    projectID: input.project.id,
    projectGeneration: database.project.generation,
    destinationDigest: preparedDigest,
  })
  ProjectDirectoryAdmission.settle(stagingAdmission, () => undefined)
  ProjectDirectoryAdmission.settle(quarantineAdmission, () => undefined)
  Database.transaction((db) => releaseProjectMaintenanceFencesInTransaction(db, { operationID }))
  const project = Project.get(input.project.id)
  if (!project) throw new Error(`Promoted project row disappeared: ${input.project.id}`)
  GlobalBus.emit("event", {
    payload: {
      type: Project.Event.Updated.type,
      properties: project,
    },
  })
  return PromotionResult.parse({ project, sourceDirectory: source, directory: destination, cleanupPending: false })
}

export function promote(
  input: z.infer<typeof PromotionInput> & { project: Project.Info; beforeMove?: () => Promise<void> },
) {
  return PromotionJournal.withProjectOwner(input.project.id, () => promoteOwned(input))
}
