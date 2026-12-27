import z from "zod"
import { BrowserPreviewViewportList, type BrowserPreviewViewport, normalizeBrowserPreviewViewports } from "./viewport"
import { EngineArtifactTable, EngineBrowserPreviewTargetIdentityTable } from "@/engine/engine.sql"
import {
  BrowserPreviewTargetCorruptionError,
  PersistedBrowserPreviewTarget,
  BROWSER_PREVIEW_TARGET_KIND,
} from "./persist.schema"
import { canonicalBrowserPreviewUrl } from "./url-identity"
import { Database } from "@/storage/db"
import { eq, and, desc } from "drizzle-orm"
import { patchEngineArtifact, insertEngineArtifact } from "@/engine/artifact"
import { EngineProtocol } from "@/engine/protocol"
import { Event } from "@/engine/model"
import { Identifier } from "@/id/id"
import { Log } from "@/util/log"

const log = Log.create({ service: "browser-preview.targets" })

const PersistedBrowserPreviewTargetPayload = z
  .object({
    url: z.string(),
    source: z.literal("engine-artifact"),
    viewports: BrowserPreviewViewportList,
  })
  .strict()

function parseBrowserPreviewTargetPayload(row: typeof EngineArtifactTable.$inferSelect) {
  const parsed = PersistedBrowserPreviewTargetPayload.safeParse(row.payload)
  if (parsed.success) return parsed.data
  const reason = parsed.error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ")
  throw new BrowserPreviewTargetCorruptionError({
    taskID: row.task_id,
    targetID: row.id,
    reason,
    message: `Browser preview target corrupt: ${row.id} (${reason})`,
  })
}

// Selection is ordered across the task. Allocate under the same immediate
// transaction that creates, replaces or promotes the selected artifact.
function nextTargetTime(db: Database.TxOrDb, taskID: string, clock = Date.now()) {
  const latest = db
    .select({ time: EngineArtifactTable.time_updated })
    .from(EngineArtifactTable)
    .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, BROWSER_PREVIEW_TARGET_KIND)))
    .orderBy(desc(EngineArtifactTable.time_updated))
    .limit(1)
    .get()
  return Math.max(clock, latest ? latest.time + 1 : 0)
}

export function persistBrowserPreviewTarget(input: {
  taskID: string
  url: string
  viewports: readonly BrowserPreviewViewport[]
  now?: number
  signal?: AbortSignal
}): Promise<PersistedBrowserPreviewTarget> {
  const canonicalUrl = canonicalBrowserPreviewUrl(input.url)
  if (!canonicalUrl) throw new Error(`Invalid Browser Preview URL: ${input.url}`)
  const viewports = normalizeBrowserPreviewViewports(input.viewports)
  const persisted = Database.immediateTransaction((db) => {
    const existing = db
      .select({ artifact: EngineArtifactTable })
      .from(EngineBrowserPreviewTargetIdentityTable)
      .innerJoin(EngineArtifactTable, eq(EngineBrowserPreviewTargetIdentityTable.artifact_id, EngineArtifactTable.id))
      .where(
        and(
          eq(EngineBrowserPreviewTargetIdentityTable.task_id, input.taskID),
          eq(EngineBrowserPreviewTargetIdentityTable.canonical_url, canonicalUrl),
        ),
      )
      .get()?.artifact
    input.signal?.throwIfAborted()
    const now = nextTargetTime(db, input.taskID, input.now)
    const payload = { url: canonicalUrl, source: "engine-artifact" as const, viewports }
    if (existing) {
      patchEngineArtifact(db, { id: existing.id, label: "BrowserPreviewTarget", payload, timeUpdated: now })
      EngineProtocol.emitInTransaction(
        Event.TaskUpdated,
        { taskID: input.taskID, summary: "Browser preview target updated" },
        { source: "browser-preview.target" },
      )
      return writtenTarget(db, existing.id)
    }
    const id = Identifier.ascending("artifact")
    insertEngineArtifact(db, {
      id,
      taskID: input.taskID,
      kind: BROWSER_PREVIEW_TARGET_KIND,
      label: "BrowserPreviewTarget",
      payload,
      timeCreated: now,
    })
    db.insert(EngineBrowserPreviewTargetIdentityTable)
      .values({ task_id: input.taskID, canonical_url: canonicalUrl, artifact_id: id })
      .run()
    EngineProtocol.emitInTransaction(
      Event.TaskUpdated,
      { taskID: input.taskID, summary: "Browser preview target updated" },
      { source: "browser-preview.target" },
    )
    return writtenTarget(db, id)
  })
  return Promise.resolve(persisted)
}

export function promoteBrowserPreviewTarget(input: {
  taskID: string
  targetID: string
  now?: number
  signal?: AbortSignal
}): Promise<PersistedBrowserPreviewTarget | undefined> {
  return Promise.resolve(
    Database.immediateTransaction((db) => {
      const row = db
        .select()
        .from(EngineArtifactTable)
        .where(
          and(
            eq(EngineArtifactTable.task_id, input.taskID),
            eq(EngineArtifactTable.id, input.targetID),
            eq(EngineArtifactTable.kind, BROWSER_PREVIEW_TARGET_KIND),
          ),
        )
        .limit(1)
        .get()
      if (!row) return undefined
      input.signal?.throwIfAborted()
      const now = nextTargetTime(db, input.taskID, input.now)
      patchEngineArtifact(db, { id: row.id, label: "BrowserPreviewTarget", timeUpdated: now })
      EngineProtocol.emitInTransaction(
        Event.TaskUpdated,
        { taskID: input.taskID, summary: "Browser preview target updated" },
        { source: "browser-preview.target" },
      )
      return writtenTarget(db, row.id)
    }),
  )
}

export function findRecentBrowserPreviewTargets(taskID: string, limit = 12, selectedID?: string): PersistedBrowserPreviewTarget[] {
  const rows = Database.use((db) =>
    db
      .select({ artifact: EngineArtifactTable })
      .from(EngineBrowserPreviewTargetIdentityTable)
      .innerJoin(EngineArtifactTable, eq(EngineBrowserPreviewTargetIdentityTable.artifact_id, EngineArtifactTable.id))
      .where(eq(EngineBrowserPreviewTargetIdentityTable.task_id, taskID))
      .orderBy(
        desc(EngineArtifactTable.time_updated),
        desc(EngineArtifactTable.time_created),
        desc(EngineArtifactTable.id),
      )
      .limit(limit)
      .all(),
  )
  const projected: PersistedBrowserPreviewTarget[] = []
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!.artifact
    if (selectedID === undefined ? index === 0 : row.id === selectedID) {
      projected.push(projectTarget(row))
      continue
    }
    try {
      projected.push(projectTarget(row))
    } catch (error) {
      if (!BrowserPreviewTargetCorruptionError.isInstance(error)) throw error
      log.warn("skipping corrupt historical browser preview target candidate", {
        taskID,
        targetID: row.id,
        reason: error.data.reason,
      })
    }
  }
  return projected
}

function writtenTarget(db: Database.TxOrDb, id: string) {
  const row = db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, id)).get()
  if (!row) throw new Error("Browser preview target write was not visible in its transaction")
  return projectTarget(row)
}

export function findBrowserPreviewTargetByID(input: {
  taskID: string
  targetID: string
}): PersistedBrowserPreviewTarget | undefined {
  const row = Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.targetID),
          eq(EngineArtifactTable.kind, BROWSER_PREVIEW_TARGET_KIND),
        ),
      )
      .limit(1)
      .get(),
  )
  return row && projectTarget(row)
}

// Read the immutable locator and the viewport facts from the same row.
function projectTarget(row: typeof EngineArtifactTable.$inferSelect): PersistedBrowserPreviewTarget {
  const payload = parseBrowserPreviewTargetPayload(row)
  return {
    locator: {
      source: "engine_artifact",
      artifact_id: row.id,
      catalog_revision: row.catalog_revision,
      expected_sha256: row.payload_sha256,
    },
    id: row.id,
    taskID: row.task_id,
    url: payload.url,
    source: payload.source,
    viewports: payload.viewports,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}
