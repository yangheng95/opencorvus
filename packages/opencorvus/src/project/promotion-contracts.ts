import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Global } from "@/global"
import { Database, eq } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { Filesystem } from "@/util/filesystem"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"
import { PromotionDatabaseSnapshot, PromotionJournal } from "./promotion-journal"
import { Project } from "./project"
import { ProjectTable } from "./project.sql"

export type PromotionRollbackResidue = {
  sourceExists: boolean | null
  destinationExists: boolean | null
  stagingExists: boolean | null
  quarantineExists: boolean | null
  projectMappingChanged: boolean | null
  changedSessionIDs: string[] | null
}

export class PromotionRollbackError extends AggregateError {
  override readonly name = "AnonymousProjectPromotionRollbackError"

  constructor(
    originalCause: unknown,
    rollbackFailures: unknown[],
    public readonly residue: PromotionRollbackResidue,
    public readonly paths: {
      source: string
      destination: string
      staging: string
      quarantine: string
    },
  ) {
    super(
      [originalCause, ...rollbackFailures],
      "Anonymous project promotion failed and rollback did not restore the canonical filesystem and database mappings",
      { cause: originalCause },
    )
  }
}

export const PromotionInput = z.object({
  destinationParent: z.string().trim().min(1).refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE),
  name: z.string().trim().min(1).refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE),
})

export const PromotionResult = z
  .object({
    project: Project.Info,
    sourceDirectory: z.string(),
    directory: z.string(),
    cleanupPending: z.boolean(),
  })
  .meta({ ref: "AnonymousProjectPromotionResult" })

export const PromotionError = NamedError.create(
  "AnonymousProjectPromotionError",
  z.object({
    message: z.string(),
    sourceDirectory: z.string(),
    destination: z.string().optional(),
    reason: z.enum(["not_anonymous", "invalid_name", "invalid_destination", "destination_exists", "path_overlap"]),
  }),
)

export function isAnonymousDirectory(directory: string): boolean {
  const relative = path.relative(path.join(Global.Path.data, "projects"), path.resolve(directory))
  const segments = relative.split(path.sep)
  return (
    segments.length === 4 &&
    /^\d{4}$/.test(segments[0] ?? "") &&
    /^(0[1-9]|1[0-2])$/.test(segments[1] ?? "") &&
    /^(0[1-9]|[12]\d|3[01])$/.test(segments[2] ?? "") &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(segments[3] ?? "")
  )
}

export function mappedDirectory(value: string, source: string, destination: string): string {
  if (!Filesystem.contains(source, value)) return value
  return path.join(destination, path.relative(source, value))
}

export function promotionDatabaseSnapshotInTransaction(
  db: Database.TxOrDb,
  projectID: string,
): PromotionDatabaseSnapshot {
  const project = db
    .select({
      worktree: ProjectTable.worktree,
      name: ProjectTable.name,
      sandboxes: ProjectTable.sandboxes,
      generation: ProjectTable.generation,
      timeUpdated: ProjectTable.time_updated,
    })
    .from(ProjectTable)
    .where(eq(ProjectTable.id, projectID))
    .get()
  if (!project) throw new Error(`Project not found while preparing anonymous promotion: ${projectID}`)
  const sessions = db
    .select({
      id: SessionTable.id,
      directory: SessionTable.directory,
      metadata: SessionTable.metadata,
      timeUpdated: SessionTable.time_updated,
    })
    .from(SessionTable)
    .where(eq(SessionTable.project_id, projectID))
    .all()
  return PromotionDatabaseSnapshot.parse({ project, sessions })
}

export function promotionDatabaseSnapshot(projectID: string): PromotionDatabaseSnapshot {
  return Database.use((db) => promotionDatabaseSnapshotInTransaction(db, projectID))
}

function mappedMetadata(
  metadata: Record<string, unknown> | null,
  source: string,
  destination: string,
): Record<string, unknown> | null {
  if (!metadata) return metadata
  const mission = metadata.mission
  if (!mission || typeof mission !== "object" || Array.isArray(mission)) return metadata
  const cwd = (mission as Record<string, unknown>).cwd
  if (typeof cwd !== "string" || !Filesystem.contains(source, cwd)) return metadata
  return {
    ...metadata,
    mission: { ...(mission as Record<string, unknown>), cwd: mappedDirectory(cwd, source, destination) },
  }
}

export function assertJournalPaths(entry: PromotionJournal.Entry): void {
  const paths = [entry.source, entry.physicalSource, entry.quarantine, entry.staging, entry.destination]
  if (paths.some((candidate) => !path.isAbsolute(candidate))) {
    throw new Error(`Promotion journal ${entry.operationID} contains a non-absolute path`)
  }
  const expectedQuarantine = path.join(
    path.dirname(entry.physicalSource),
    `.${path.basename(entry.physicalSource)}.promoting-${entry.operationID}`,
  )
  const expectedStaging = path.join(path.dirname(entry.destination), `.opencorvus-promoting-${entry.operationID}`)
  if (!Project.samePath(entry.quarantine, expectedQuarantine) || !Project.samePath(entry.staging, expectedStaging)) {
    throw new Error(`Promotion journal ${entry.operationID} path ownership does not match its operation identity`)
  }
  if (!Project.samePath(entry.destination, path.join(path.dirname(entry.destination), entry.name))) {
    throw new Error(`Promotion journal ${entry.operationID} destination does not match its exact name`)
  }
  const owned = [entry.physicalSource, entry.quarantine, entry.staging, entry.destination]
  for (let left = 0; left < owned.length; left++) {
    for (let right = left + 1; right < owned.length; right++) {
      if (Filesystem.overlaps(owned[left]!, owned[right]!)) {
        throw new Error(`Promotion journal ${entry.operationID} contains overlapping owned paths`)
      }
    }
  }
}

export async function assertDigest(label: string, directory: string, expected: string): Promise<void> {
  const actual = await PromotionJournal.digestDirectory(directory)
  if (actual !== expected) throw new Error(`${label} digest mismatch: expected ${expected}, received ${actual}`)
}

export function assertDatabaseProjection(entry: PromotionJournal.Entry, side: "source" | "destination"): void {
  const current = promotionDatabaseSnapshot(entry.projectID)
  const before = entry.database
  const expectedProject =
    side === "source"
      ? before.project
      : {
          ...before.project,
          worktree: entry.destination,
          name: entry.name,
          sandboxes: before.project.sandboxes.map((item) => mappedDirectory(item, entry.source, entry.destination)),
        }
  if (
    current.project.generation !== expectedProject.generation ||
    !Project.samePath(current.project.worktree, expectedProject.worktree) ||
    current.project.name !== expectedProject.name ||
    !sameJson(current.project.sandboxes, expectedProject.sandboxes)
  ) {
    throw new Error(`Promotion journal Project ${side} database projection changed`)
  }
  const currentByID = new Map(current.sessions.map((session) => [session.id, session]))
  if (currentByID.size !== before.sessions.length) {
    throw new Error(`Promotion journal Project ${side} session set changed`)
  }
  for (const session of before.sessions) {
    const actual = currentByID.get(session.id)
    const expectedDirectory =
      side === "source" ? session.directory : mappedDirectory(session.directory, entry.source, entry.destination)
    const expectedMetadata =
      side === "source" ? session.metadata : mappedMetadata(session.metadata, entry.source, entry.destination)
    if (
      !actual ||
      !Project.samePath(actual.directory, expectedDirectory) ||
      !sameJson(actual.metadata, expectedMetadata)
    ) {
      throw new Error(`Promotion journal Project ${side} session ${session.id} changed`)
    }
  }
}

export function sameJson(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(left, right)
}
