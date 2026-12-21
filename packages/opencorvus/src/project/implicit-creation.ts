import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Global } from "@/global"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { ImplicitProjectCreation } from "./implicit-project-creation"
import { Project } from "./project"
import { ProjectTable, registeredProject } from "./project.sql"
import { ProjectDirectoryAdmission } from "./directory-admission"
import type { RuntimeProcessOccurrenceObserver } from "@/runtime/process-occurrence"
import { sameJson, isAnonymousDirectory } from "./promotion-contracts"

function calendarSegment(value: number): string {
  return String(value).padStart(2, "0")
}

const log = Log.create({ service: "implicit-project" })
type CreationCompensationHook = (directory: string) => void | Promise<void>
let beforeCreationCompensationLookup: CreationCompensationHook | undefined
let beforeCreationCompensationRemoval: CreationCompensationHook | undefined
export namespace TestHooks {
  export function installCreationCompensation(input: {
    beforeLookup?: CreationCompensationHook
    beforeRemoval?: CreationCompensationHook
  }) {
    const previousLookup = beforeCreationCompensationLookup
    const previousRemoval = beforeCreationCompensationRemoval
    beforeCreationCompensationLookup = input.beforeLookup
    beforeCreationCompensationRemoval = input.beforeRemoval
    return {
      [Symbol.dispose]() {
        if (beforeCreationCompensationLookup === input.beforeLookup) {
          beforeCreationCompensationLookup = previousLookup
        }
        if (beforeCreationCompensationRemoval === input.beforeRemoval) {
          beforeCreationCompensationRemoval = previousRemoval
        }
      },
    }
  }
}

export const Anonymous = z
  .object({
    directory: z.string(),
    project: Project.Info,
  })
  .meta({ ref: "AnonymousProject" })

/**
 * Capture physical ownership outside SQLite, then revalidate the complete
 * ownership projection in the admission transaction. Registration tokens
 * cover a writer until its row commit; a committed alias/junction is found
 * through realpath keys, and any intervening row change makes deletion
 * undecidable rather than allowing a stale negative answer.
 */
export async function captureProjectOwningInfo(directory: string) {
  const rows = Database.runOutsideContext(() =>
    Database.use((db) => db.select().from(ProjectTable).where(registeredProject).all()),
  )
  const expected = Project.ownershipProjection(rows)
  const registered = rows
    .flatMap((row) => [
      { projectID: row.id, kind: "worktree" as const, directory: row.worktree },
      ...row.sandboxes.map((sandbox) => ({ projectID: row.id, kind: "sandbox" as const, directory: sandbox })),
    ])
    .sort((left, right) =>
      `${left.projectID}\0${left.kind}\0${left.directory}`.localeCompare(
        `${right.projectID}\0${right.kind}\0${right.directory}`,
      ),
    )
  const capturePhysical = async () => ({
    targetKey: await ProjectDirectoryAdmission.key(directory),
    registered: await Promise.all(
      registered.map(async (entry) => ({
        ...entry,
        directoryKey: await ProjectDirectoryAdmission.key(entry.directory),
      })),
    ),
  })
  const physical = await capturePhysical()
  const ownerIDs = [
    ...new Set(
      physical.registered
        .filter((entry) => ProjectDirectoryAdmission.overlaps(physical.targetKey, entry.directoryKey))
        .map((entry) => entry.projectID),
    ),
  ].sort()
  if (ownerIDs.length > 1) {
    throw new Project.RegisteredDirectoryConflictError({
      directory: path.resolve(directory),
      projectIDs: ownerIDs,
      message: `Physical directory ownership is ambiguous across Projects ${ownerIDs.join(", ")}`,
    })
  }
  const ownerID = ownerIDs[0]
  const exactWorktree = physical.registered.some(
    (entry) => entry.projectID === ownerID && entry.kind === "worktree" && entry.directoryKey === physical.targetKey,
  )
  return {
    findOwner(db: Database.TxOrDb): { project: Project.Info; relation: "worktree_exact" | "overlap" } | undefined {
      const currentRows = db.select().from(ProjectTable).where(registeredProject).all()
      if (!sameJson(Project.ownershipProjection(currentRows), expected)) {
        throw new Error(`Project directory ownership changed while admission was being prepared: ${directory}`)
      }
      const owner = currentRows.find((row) => row.id === ownerID)
      return owner
        ? { project: Project.fromRow(owner), relation: exactWorktree ? "worktree_exact" : "overlap" }
        : undefined
    },
    async revalidatePhysical() {
      const current = await capturePhysical()
      if (!sameJson(current, physical)) {
        throw new Error(`Physical Project directory ownership changed while admission was held: ${directory}`)
      }
    },
  }
}

/** Reclaim anonymous directories a dead process left without a Project row. */
export async function convergeCreations(observe?: RuntimeProcessOccurrenceObserver) {
  return ImplicitProjectCreation.converge({
    isAnonymousDirectory,
    prepareProjectFor: async (directory) => {
      const ownership = await captureProjectOwningInfo(directory)
      return {
        findOwner: (db) => {
          const owner = ownership.findOwner(db)
          return owner ? { projectID: owner.project.id, relation: owner.relation } : undefined
        },
        revalidatePhysical: ownership.revalidatePhysical,
      }
    },
    observe,
  })
}

async function compensateCreation(input: {
  directory: string
  occurrenceID: string
  cause: unknown
}): Promise<{ outcome: "committed"; project: Project.Info } | { outcome: "rolled_back" }> {
  return ProjectDirectoryAdmission.run(async () => {
    await beforeCreationCompensationLookup?.(input.directory)
    const ownership = await captureProjectOwningInfo(input.directory)
    const decision = await ProjectDirectoryAdmission.acquire({
      directory: input.directory,
      operationID: input.occurrenceID,
      kind: "reclamation",
      findOwner: ownership.findOwner,
    })
    if (decision.outcome === "owned") {
      try {
        await ownership.revalidatePhysical()
      } catch {
        throw input.cause
      }
      if (decision.owner.relation !== "worktree_exact") throw input.cause
      const project = decision.owner.project
      // Project.initGit may throw from work performed after fromDirectory has
      // committed. The durable row is business success; publish the missing
      // receipt when possible and return the canonical Project rather than
      // reporting failure or deleting its worktree.
      await ImplicitProjectCreation.commit(input.occurrenceID, project.id).catch((error) => {
        log.error("anonymous project creation receipt was not published during compensation", {
          directory: input.directory,
          projectID: project.id,
          error,
        })
      })
      return { outcome: "committed", project }
    }

    try {
      await ownership.revalidatePhysical()
    } catch (cause) {
      try {
        ProjectDirectoryAdmission.settle(decision.token, () => undefined)
      } catch (cleanupError) {
        throw new AggregateError([cause, cleanupError], "Project compensation admission cleanup failed", {
          cause,
        })
      }
      throw cause
    }
    await beforeCreationCompensationRemoval?.(input.directory)
    ProjectDirectoryAdmission.assertOwnedNow(decision.token)
    await fs.rm(input.directory, { recursive: true, force: true })
    ProjectDirectoryAdmission.assertOwnedNow(decision.token)
    ProjectDirectoryAdmission.settle(decision.token, () => undefined)
    // A rolled-back receipt is true only after the physical effect succeeds.
    // If removal or this write fails, the occurrence stays open for a later
    // backend to converge instead of losing its only recovery owner.
    await ImplicitProjectCreation.rollback(
      input.occurrenceID,
      input.cause instanceof Error ? input.cause.message : String(input.cause),
    )
    return { outcome: "rolled_back" }
  })
}

export async function create(input?: {
  directory?: string
  commitInTransaction?: (
    db: Database.TxOrDb,
    project: { id: string; generation: string; worktree: string; timeCreated: number },
  ) => void
}) {
  // A creation killed before its Project row committed leaves a directory
  // nothing refers to. Sweep those first — but reclamation must never veto
  // creation. A journal directory this sweep cannot read (a corrupt intent,
  // a foreign entry, a directory Windows will not let it remove) would
  // otherwise make every later anonymous Project creation fail permanently.
  await convergeCreations().catch((error) => {
    log.error("anonymous project creation sweep failed", { error })
  })
  const now = new Date()
  const generatedParent = path.join(
    Global.Path.data,
    "projects",
    String(now.getFullYear()),
    calendarSegment(now.getMonth() + 1),
    calendarSegment(now.getDate()),
  )
  const directory = input?.directory ? path.resolve(input.directory) : path.join(generatedParent, randomUUID())
  if (!isAnonymousDirectory(directory)) {
    throw new Error(`Implicit Project directory is outside the managed anonymous namespace: ${directory}`)
  }
  const parent = path.dirname(directory)
  // The intent is durable before the directory exists: physical existence is
  // never the record that a creation started.
  const occurrenceID = await ImplicitProjectCreation.begin(directory)
  // Compensation may only undo a directory no Project row claims. Bounding
  // it by position is not enough: `Project.initGit` keeps working after
  // `fromDirectory` commits the row — it parses the result — so a throw from
  // that tail would delete the worktree of a Project that is already
  // durable. The row itself is the condition, checked when the compensation
  // actually runs, so no statement added later can quietly widen it.
  let initialized: Awaited<ReturnType<typeof Project.initGit>>
  try {
    await fs.mkdir(parent, { recursive: true })
    await fs.mkdir(directory)
    // Phases are diagnostic: `converge` decides from the payload, the owner
    // observation and the Project row, never from them. A journal hiccup
    // here must not send a healthy creation into the compensation path and
    // fail the user's request, exactly as it must not for `git_initialized`.
    await ImplicitProjectCreation.markDirectoryCreated(occurrenceID).catch((error) => {
      log.error("anonymous project creation phase was not recorded", { directory, error })
    })
    initialized = await Project.initGit(directory, { commitInTransaction: input?.commitInTransaction })
  } catch (error) {
    try {
      const compensation = await compensateCreation({ directory, occurrenceID, cause: error })
      if (compensation.outcome === "committed") {
        return { directory: compensation.project.worktree, project: compensation.project }
      }
    } catch (compensationError) {
      // A failed lookup or removal is undecidable, so retain both directory
      // and open occurrence. The original creation error remains the caller
      // contract; the compensation failure is durable through that journal
      // and visible in logs for the next convergence attempt.
      log.error("anonymous project creation compensation deferred", {
        directory,
        error: compensationError,
        cause: error,
      })
    }
    throw error
  }
  // The row is durable; the receipt only records that fact. A failure here
  // leaves an open occurrence whose directory a later sweep resolves through
  // its Project row, so it must not fail the creation either.
  await ImplicitProjectCreation.markGitInitialized(occurrenceID).catch((error) => {
    log.error("anonymous project creation phase was not recorded", { directory, error })
  })
  await ImplicitProjectCreation.commit(occurrenceID, initialized.project.id).catch((error) => {
    log.error("anonymous project creation receipt was not published", { directory, error })
  })
  return {
    directory: initialized.project.worktree,
    project: initialized.project,
  }
}
