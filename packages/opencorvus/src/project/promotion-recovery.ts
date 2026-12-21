import * as fs from "node:fs/promises"
import { GlobalBus } from "@/bus/global"
import { Database, eq } from "@/storage/db"
import { Session } from "@/session"
import { Filesystem } from "@/util/filesystem"
import { PromotionDatabaseSnapshot, PromotionJournal } from "./promotion-journal"
import { Project } from "./project"
import { ProjectMaintenanceFenceTable, ProjectTable } from "./project.sql"
import {
  ensureProjectPromotionFenceInTransaction,
  releaseProjectMaintenanceFencesInTransaction,
} from "./deletion-registry"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { captureProjectOwningInfo } from "./implicit-creation"
import {
  sameJson,
  type PromotionRollbackResidue,
  PromotionRollbackError,
  assertJournalPaths,
  assertDigest,
  promotionDatabaseSnapshot,
  promotionDatabaseSnapshotInTransaction,
  assertDatabaseProjection,
  mappedDirectory,
} from "./promotion-contracts"

let afterPromotionSourceRestore: (() => void | Promise<void>) | undefined
export let afterPromotionAdmissions: (() => void | Promise<void>) | undefined
export let afterPromotionPrepared: (() => void | Promise<void>) | undefined

async function inspectPath(label: string, target: string, rollbackFailures: unknown[]): Promise<boolean | null> {
  try {
    await fs.lstat(target)
    return true
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return false
    rollbackFailures.push(new Error(`Failed to inspect promotion ${label}: ${target}`, { cause }))
    return null
  }
}

export async function rollbackPromotion(input: {
  cause: unknown
  projectID: string
  database: PromotionDatabaseSnapshot
  physicalSource: string
  destination: string
  staging: string
  quarantine: string
  published: boolean
  operationID: string
}): Promise<never> {
  const rollbackFailures: unknown[] = []
  try {
    const entry = await PromotionJournal.get(input.projectID)
    if (!entry || entry.operationID !== input.operationID) {
      throw new Error(`Promotion rollback lost its exact journal occurrence ${input.operationID}`)
    }
    assertJournalPaths(entry)
    if (input.published && (await Filesystem.exists(entry.destination))) {
      if (!entry.destinationDigest) throw new Error("Published promotion has no prepared digest")
      await assertDigest("Promotion rollback destination", entry.destination, entry.destinationDigest)
      const current = promotionDatabaseSnapshot(entry.projectID)
      if (!Project.samePath(current.project.worktree, entry.source)) {
        throw new Error("Promotion rollback cannot remove a destination after the database identity changed")
      }
      await fs.rm(entry.destination, { recursive: true, force: false })
    }
    const outcome = await convergePromotionJournalEntry(entry)
    if (outcome !== "backward") throw new Error(`Promotion rollback converged ${outcome} instead of backward`)
    throw input.cause
  } catch (cause) {
    if (cause === input.cause) throw cause
    rollbackFailures.push(cause)
  }

  const [sourceExists, destinationExists, stagingExists, quarantineExists] = await Promise.all([
    inspectPath("source", input.physicalSource, rollbackFailures),
    inspectPath("destination", input.destination, rollbackFailures),
    inspectPath("staging directory", input.staging, rollbackFailures),
    inspectPath("quarantine directory", input.quarantine, rollbackFailures),
  ])

  let projectMappingChanged: boolean | null = null
  let changedSessionIDs: string[] | null = null
  try {
    const current = promotionDatabaseSnapshot(input.projectID)
    projectMappingChanged = !sameJson(current.project, input.database.project)
    const currentSessions = new Map(current.sessions.map((session) => [session.id, session]))
    changedSessionIDs = input.database.sessions
      .filter((session) => !sameJson(currentSessions.get(session.id), session))
      .map((session) => session.id)
    for (const session of current.sessions) {
      if (!input.database.sessions.some((candidate) => candidate.id === session.id)) changedSessionIDs.push(session.id)
    }
  } catch (cause) {
    rollbackFailures.push(new Error("Failed to inspect promotion database mappings after rollback", { cause }))
  }

  const residue: PromotionRollbackResidue = {
    sourceExists,
    destinationExists,
    stagingExists,
    quarantineExists,
    projectMappingChanged,
    changedSessionIDs,
  }
  const restored =
    sourceExists === true &&
    destinationExists === false &&
    stagingExists === false &&
    quarantineExists === false &&
    projectMappingChanged === false &&
    changedSessionIDs?.length === 0
  if (rollbackFailures.length === 0 && restored) throw input.cause
  throw new PromotionRollbackError(input.cause, rollbackFailures, residue, {
    source: input.physicalSource,
    destination: input.destination,
    staging: input.staging,
    quarantine: input.quarantine,
  })
}

/** Converge one Project's open promotion occurrence. The promote path calls
 *  this before it opens a new occurrence; the startup sweep calls it for
 *  every Project that has one. */
export async function recoverPromotionJournalEntry(projectID: string): Promise<"absent" | "forward" | "backward"> {
  return PromotionJournal.withProjectOwner(projectID, async () => {
    const entry = await PromotionJournal.get(projectID)
    if (!entry) return "absent"
    return convergePromotionJournalEntry(entry)
  })
}

async function convergePromotionJournalEntry(entry: PromotionJournal.Entry): Promise<"forward" | "backward"> {
  assertJournalPaths(entry)
  const authority = Database.immediateTransaction((db) => {
    const project = db.select().from(ProjectTable).where(eq(ProjectTable.id, entry.projectID)).get()
    if (project && project.generation !== entry.projectGeneration) return project
    if (project && !entry.terminal) {
      const fence = db
        .select()
        .from(ProjectMaintenanceFenceTable)
        .where(eq(ProjectMaintenanceFenceTable.project_id, entry.projectID))
        .get()
      if (!fence) {
        const current = promotionDatabaseSnapshotInTransaction(db, entry.projectID)
        if (!sameJson(current, entry.database) || !Project.samePath(current.project.worktree, entry.source)) {
          throw new Error(
            `Promotion journal Project/Session snapshot changed before recovery fencing: ${entry.projectID}`,
          )
        }
      }
      ensureProjectPromotionFenceInTransaction(db, { project, operationID: entry.operationID })
    } else if (project) {
      const fence = db
        .select()
        .from(ProjectMaintenanceFenceTable)
        .where(eq(ProjectMaintenanceFenceTable.project_id, entry.projectID))
        .get()
      if (
        fence?.kind !== "promotion" ||
        fence.operation_id !== entry.operationID ||
        fence.project_generation !== entry.projectGeneration
      ) {
        throw new Error(`Settled promotion ${entry.operationID} no longer owns its Project fence`)
      }
    }
    return project
  })
  if (!authority) throw new Error(`Promotion journal references a missing Project: ${entry.projectID}`)
  if (authority.generation !== entry.projectGeneration) {
    throw new Error(
      `Promotion journal Project generation mismatch for ${entry.projectID}: ` +
        `expected ${entry.projectGeneration}, received ${authority.generation}`,
    )
  }
  const mappedWorktree = Filesystem.normalizePath(authority.worktree)
  if (
    mappedWorktree !== Filesystem.normalizePath(entry.source) &&
    mappedWorktree !== Filesystem.normalizePath(entry.destination)
  ) {
    throw new Error(`Promotion journal Project mapping is outside its source/destination occurrence`)
  }
  const destinationExists = await Filesystem.exists(entry.destination)
  if (entry.terminal === "committed" && !destinationExists) {
    throw new Error(`Committed promotion destination is missing: ${entry.destination}`)
  }
  if (entry.terminal === "rolled_back" && destinationExists) {
    throw new Error(`Rolled-back promotion still has a destination: ${entry.destination}`)
  }
  const acquireUnownedPromotionPath = async (directory: string, kind: "promotion_publish" | "promotion_workspace") => {
    const ownership = await captureProjectOwningInfo(directory)
    const admission = await ProjectDirectoryAdmission.acquire({
      directory,
      operationID: entry.operationID,
      kind,
      findOwner: ownership.findOwner,
    })
    if (admission.outcome === "owned") {
      return { owner: admission.owner.project, token: undefined, revalidatePhysical: undefined }
    }
    return { owner: undefined, token: admission.token, revalidatePhysical: ownership.revalidatePhysical }
  }
  const acquiredRecoveryTokens: ProjectDirectoryAdmission.Token[] = []
  let stagingAdmission!: Awaited<ReturnType<typeof acquireUnownedPromotionPath>>
  let quarantineAdmission!: Awaited<ReturnType<typeof acquireUnownedPromotionPath>>
  let destinationAdmission!: Awaited<ReturnType<typeof acquireUnownedPromotionPath>>
  try {
    stagingAdmission = await acquireUnownedPromotionPath(entry.staging, "promotion_workspace")
    if (stagingAdmission.owner) {
      throw new Error(`Promotion staging ${entry.staging} is owned by Project ${stagingAdmission.owner.id}`)
    }
    acquiredRecoveryTokens.push(stagingAdmission.token!)
    quarantineAdmission = await acquireUnownedPromotionPath(entry.quarantine, "promotion_workspace")
    if (quarantineAdmission.owner) {
      throw new Error(`Promotion quarantine ${entry.quarantine} is owned by Project ${quarantineAdmission.owner.id}`)
    }
    acquiredRecoveryTokens.push(quarantineAdmission.token!)
    destinationAdmission = await acquireUnownedPromotionPath(entry.destination, "promotion_publish")
    if (
      destinationAdmission.owner &&
      (destinationAdmission.owner.id !== entry.projectID || !Project.samePath(authority.worktree, entry.destination))
    ) {
      throw new Error(`Promotion destination ${entry.destination} is owned by Project ${destinationAdmission.owner.id}`)
    }
    if (destinationAdmission.token) acquiredRecoveryTokens.push(destinationAdmission.token)
    for (const admission of [stagingAdmission, quarantineAdmission, destinationAdmission]) {
      await admission.revalidatePhysical?.()
    }
  } catch (error) {
    if (acquiredRecoveryTokens.length === 0) throw error
    try {
      ProjectDirectoryAdmission.settleMany(acquiredRecoveryTokens, () => undefined)
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Promotion recovery admission cleanup failed", {
        cause: error,
      })
    }
    throw error
  }
  if (destinationExists) {
    if (!entry.destinationDigest) {
      throw new Error(`Promotion journal destination has no prepared content digest: ${entry.destination}`)
    }
    const relocated = !Project.samePath(authority.worktree, entry.source)
    if (relocated) assertDatabaseProjection(entry, "destination")
    else {
      await assertDigest("Promotion prepared destination", entry.destination, entry.destinationDigest)
      assertDatabaseProjection(entry, "source")
      if (!destinationAdmission.token) {
        throw new Error(`Promotion destination ${entry.destination} has no publish admission`)
      }
      ProjectDirectoryAdmission.settle(destinationAdmission.token, (db) => {
        Project.beginPromotionCommit(
          { projectID: entry.projectID, operationID: entry.operationID, expectedGeneration: entry.projectGeneration },
          db,
        )
        Project.relocate(
          {
            projectID: entry.projectID,
            operationID: entry.operationID,
            expectedGeneration: entry.projectGeneration,
            expectedWorktree: entry.source,
            worktree: entry.destination,
            name: entry.name,
            sandboxes: entry.database.project.sandboxes.map((item) =>
              mappedDirectory(item, entry.source, entry.destination),
            ),
            directoryAdmission: destinationAdmission.token!,
          },
          db,
        )
        Session.relocateProject(
          {
            projectID: entry.projectID,
            sourceDirectory: entry.source,
            destinationDirectory: entry.destination,
          },
          db,
        )
        Project.finishPromotionCommit(
          { projectID: entry.projectID, operationID: entry.operationID, expectedGeneration: entry.projectGeneration },
          db,
        )
      })
    }
    await fs.rm(entry.staging, { recursive: true, force: true })
    if (await Filesystem.exists(entry.physicalSource)) {
      throw new Error(
        `Promotion recovery found an unknown source beside the published destination: ${entry.physicalSource}`,
      )
    }
    if (await Filesystem.exists(entry.quarantine)) {
      await assertDigest("Promotion quarantine", entry.quarantine, entry.sourceDigest)
      await fs.rm(entry.quarantine, { recursive: true, force: false })
    }
    if (!entry.terminal) {
      await PromotionJournal.settle(entry.operationID, "committed", {
        projectID: entry.projectID,
        projectGeneration: entry.projectGeneration,
        destinationDigest: entry.destinationDigest,
      })
    }
    ProjectDirectoryAdmission.settle(stagingAdmission.token!, () => undefined)
    ProjectDirectoryAdmission.settle(quarantineAdmission.token!, () => undefined)
    if (destinationAdmission.token && relocated) {
      ProjectDirectoryAdmission.settle(destinationAdmission.token, () => undefined)
    }
    Database.transaction((db) => releaseProjectMaintenanceFencesInTransaction(db, { operationID: entry.operationID }))
    const project = Project.get(entry.projectID)
    if (project) {
      GlobalBus.emit("event", {
        payload: { type: Project.Event.Updated.type, properties: project },
      })
    }
    return "forward"
  }
  return ProjectDirectoryAdmission.run(async () => {
    const admission = await ProjectDirectoryAdmission.acquire({
      directory: entry.physicalSource,
      operationID: entry.operationID,
      kind: "promotion_restore",
    })
    if (admission.outcome === "owned") {
      throw new Error(`Promotion restore ${entry.operationID} unexpectedly resolved as Project-owned admission`)
    }

    // The destination never published: the exact original source wins. Both
    // possible source locations are content-bound before any destructive step.
    // The durable directory admission remains owned across the filesystem
    // rename and the database restore, so creation recovery cannot observe
    // the transitional source as abandoned.
    await fs.rm(entry.staging, { recursive: true, force: true })
    const sourceExists = await Filesystem.exists(entry.physicalSource)
    const quarantineExists = await Filesystem.exists(entry.quarantine)
    if (sourceExists && quarantineExists) {
      throw new Error(
        `Promotion recovery found both source and quarantine; ownership is ambiguous and both were preserved`,
      )
    }
    if (!sourceExists) {
      if (!quarantineExists) {
        throw new Error(
          `Promotion recovery for ${entry.projectID} found neither source ${entry.physicalSource} nor quarantine ${entry.quarantine}`,
        )
      }
      await assertDigest("Promotion quarantine", entry.quarantine, entry.sourceDigest)
      await Filesystem.renameAfterTransientContention(entry.quarantine, entry.physicalSource)
    } else {
      await assertDigest("Promotion source", entry.physicalSource, entry.sourceDigest)
    }
    await afterPromotionSourceRestore?.()
    const relocated = Project.samePath(authority.worktree, entry.destination)
    if (relocated) assertDatabaseProjection(entry, "destination")
    else assertDatabaseProjection(entry, "source")
    ProjectDirectoryAdmission.settle(admission.token, (db) => {
      if (!relocated) return
      Project.beginPromotionCommit(
        { projectID: entry.projectID, operationID: entry.operationID, expectedGeneration: entry.projectGeneration },
        db,
      )
      Project.restoreRelocation(
        {
          projectID: entry.projectID,
          operationID: entry.operationID,
          expectedGeneration: entry.projectGeneration,
          expectedWorktree: entry.destination,
          worktree: entry.database.project.worktree,
          name: entry.database.project.name,
          sandboxes: entry.database.project.sandboxes,
          timeUpdated: entry.database.project.timeUpdated,
          directoryAdmission: admission.token,
        },
        db,
      )
      Session.restoreProjectRelocation(
        {
          projectID: entry.projectID,
          sourceDirectory: entry.source,
          destinationDirectory: entry.destination,
          snapshot: entry.database.sessions,
        },
        db,
      )
      Project.finishPromotionCommit(
        { projectID: entry.projectID, operationID: entry.operationID, expectedGeneration: entry.projectGeneration },
        db,
      )
    })
    if (!entry.terminal) {
      await PromotionJournal.settle(entry.operationID, "rolled_back", {
        projectID: entry.projectID,
        projectGeneration: entry.projectGeneration,
      })
    }
    ProjectDirectoryAdmission.settle(stagingAdmission.token!, () => undefined)
    ProjectDirectoryAdmission.settle(quarantineAdmission.token!, () => undefined)
    if (destinationAdmission.token) {
      ProjectDirectoryAdmission.settle(destinationAdmission.token, () => undefined)
    }
    Database.transaction((db) => releaseProjectMaintenanceFencesInTransaction(db, { operationID: entry.operationID }))
    return "backward" as const
  })
}

/** Converge every unsettled promotion occurrence — the startup owner. Runs
 *  before any Project directory is exposed to recovery or opening. */
export async function recoverPromotions(): Promise<{ forward: number; backward: number; failures: string[] }> {
  const entries = await PromotionJournal.all()
  const fences = Database.use((db) =>
    db.select().from(ProjectMaintenanceFenceTable).where(eq(ProjectMaintenanceFenceTable.kind, "promotion")).all(),
  )
  const fencedOperations = new Set(fences.map((fence) => fence.operation_id))
  let forward = 0
  let backward = 0
  const failures: string[] = []
  for (const entry of entries) {
    // A historical terminal with no matching fence is already published and
    // may have changed legitimately. Only the exact terminal->database crash
    // window retains its promotion fence and requires replay.
    if (entry.terminal && !fencedOperations.has(entry.operationID)) continue
    try {
      const outcome = await PromotionJournal.withProjectOwner(entry.projectID, async () => {
        const current = entry.terminal
          ? await PromotionJournal.read(entry.operationID)
          : await PromotionJournal.get(entry.projectID)
        if (!current) return "absent" as const
        return convergePromotionJournalEntry(current)
      })
      if (outcome === "absent") continue
      if (outcome === "forward") forward += 1
      else backward += 1
    } catch (error) {
      failures.push(`${entry.projectID}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const operations = new Set(entries.map((entry) => entry.operationID))
  for (const fence of fences) {
    if (!operations.has(fence.operation_id)) {
      failures.push(`${fence.project_id}: promotion fence ${fence.operation_id} has no durable journal occurrence`)
    }
  }
  return { forward, backward, failures }
}

/** The exact production snapshot builder, for tests that construct the
 *  durable state a crash leaves behind. */
export const PromotionTestHooks = {
  promotionDatabaseSnapshot,
  installAfterSourceRestore(hook: () => void | Promise<void>) {
    const previous = afterPromotionSourceRestore
    afterPromotionSourceRestore = hook
    return {
      [Symbol.dispose]() {
        if (afterPromotionSourceRestore === hook) afterPromotionSourceRestore = previous
      },
    }
  },
  installAfterAdmissions(hook: () => void | Promise<void>) {
    const previous = afterPromotionAdmissions
    afterPromotionAdmissions = hook
    return {
      [Symbol.dispose]() {
        if (afterPromotionAdmissions === hook) afterPromotionAdmissions = previous
      },
    }
  },
  installAfterPrepared(hook: () => void | Promise<void>) {
    const previous = afterPromotionPrepared
    afterPromotionPrepared = hook
    return {
      [Symbol.dispose]() {
        if (afterPromotionPrepared === hook) afterPromotionPrepared = previous
      },
    }
  },
}
