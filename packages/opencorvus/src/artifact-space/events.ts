import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Database, asc, gt, sql } from "@/storage/db"
import { busRuntimeID } from "@/bus/peer-change"
import { ArtifactSpaceChangeTable as Change } from "./artifact-space.sql"

export const ArtifactSpaceChanged = BusEvent.define(
  "artifact-space.changed",
  z.object({
    projectID: z.string().min(1),
    directory: z.string().min(1),
    entryID: z.string().min(1).optional(),
    action: z.enum(["upserted", "removed", "pinned"]),
    sequence: z.number(),
  }),
)

export function emitArtifactSpaceChangedAfterCommit(input: {
  projectID: string
  directory: string
  entryID?: string
  action: "upserted" | "removed" | "pinned"
}): void {
  const record = (db: Database.TxOrDb) => {
    const row = db.insert(Change).values({
      project_id: input.projectID, directory: input.directory, entry_id: input.entryID,
      action: input.action, writer: busRuntimeID,
    }).returning({ revision: Change.revision }).get()!
    Database.effect(() => {
      GlobalBus.emit("event", {
        directory: input.directory,
        payload: { type: ArtifactSpaceChanged.type, properties: { ...input, sequence: row.revision } },
      })
    })
  }
  if (Database.hasActiveTransaction()) Database.use(record)
  else Database.immediateTransaction(record)
}

// Both the local bus and peer database wake drain the same ordered cursor.
// A delayed local effect cannot duplicate or overtake a committed peer change.
export function createSpaceChangeReader() {
  const epoch = Database.physicalConnectionEpoch()
  let revision = Database.use(db =>
    db.get<{ tip: number }>(sql`SELECT coalesce(max(revision),0) tip FROM artifact_space_change`)!.tip)
  return function* read() {
    if (Database.physicalConnectionEpoch() !== epoch) throw new Error("Artifact Space stream database changed")
    for (;;) {
      const changes = Database.use(db => db.select().from(Change).where(gt(Change.revision, revision))
        .orderBy(asc(Change.revision)).limit(128).all())
      for (const row of changes) {
        revision = row.revision
        yield {
          projectID: row.project_id, directory: row.directory, sequence: row.revision, action: row.action,
          ...(row.entry_id ? { entryID: row.entry_id } : {}),
        }
      }
      if (changes.length < 128) return
    }
  }
}
