import { Database, eq, sql } from "@/storage/db"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { leaseContext } from "@/project/instance-leases"
import { Context } from "@/util/context"
import { acquireProcessLock } from "@/util/process-lock"
import { Log } from "@/util/log"
import { recordedAttachmentWrites } from "@/session/tool-attachment-facts"
import {
  InteractiveArtifactTable,
  MessageTable,
  PartTable,
  SessionInboxEventTable,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
} from "@/session/session.sql"
import { readEvents as readInboxEvents, readOriginals as readInboxOriginals, readPositions as readInboxPositions } from "@/session/inbox-replay"
import { sessionNotDeletedSql } from "@/session/retention-read"
import {
  EngineArtifactTable,
  EngineArtifactVersionTable,
  EngineChannelBindingTable,
  EngineInteractionRequestTable,
  EngineProgressSnapshotTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import { DecisionLogTable } from "@/decision-log/schema"
import { interactionRowsInTransaction, projectInteractionRowInTransaction } from "@/engine/interaction-reader"
import { attachmentNameFromUrl, parseAttachmentName } from "@opencorvus-ai/transport-protocol"
import { REFERENCE_RE } from "./attachment-names"

// Verification and the eventual database writer can be separated by several
// awaits (including verification of other files). Keep a shared admission for
// that interval, without retaining the exclusive pair lock across files.
class Admissions {
  private readonly locks = new Map<string, ReturnType<typeof acquireProcessLock>>()
  private readonly serving = new Set<Promise<void>>()
  closed = false

  async admit(abs: string) {
    const existing = this.locks.get(abs)
    if (existing) {
      await existing
      return
    }
    const lock = acquireProcessLock(`${abs}.binding-${randomUUID()}`, { realpath: false })
    this.locks.set(abs, lock)
    try {
      await lock
    } catch (error) {
      this.locks.delete(abs)
      throw error
    }
  }

  retainUntil(settled: Promise<void>) {
    if (this.serving.has(settled)) return
    this.serving.add(settled)
    void settled.then(() => this.serving.delete(settled))
  }

  private async release() {
    const releases = Array.from(this.locks.values(), lock => lock.then(release => release()))
    this.locks.clear()
    await Promise.all(releases)
  }

  async close() {
    this.closed = true
    if (!this.serving.size) return this.release()
    // A response may finish before the serving activity that admitted the
    // reference. Do not block the response on its own enclosing instance.
    void Promise.all(this.serving).then(() => this.release())
      .catch(error => Log.Default.error("Attachment admission release failed", { error }))
  }
}

const requestAdmissions = Context.create<Admissions>("attachment admissions")
const instanceAdmissions = new WeakMap<Promise<void>, Admissions>()

export async function withAttachmentAdmissions<T>(run: () => Promise<T>) {
  const admissions = new Admissions()
  try {
    return await requestAdmissions.provide(admissions, run)
  } finally {
    await admissions.close()
  }
}

// Called under the pair lock. A live process lock is only a writer interlock,
// never a retention fact. Each concurrent owner can finish independently.
export async function admitAttachmentBinding(abs: string) {
  const request = requestAdmissions.tryUse()
  const lease = leaseContext.tryUse()
  if (request && !request.closed) {
    if (lease && !lease.closed) request.retainUntil(lease.closedSignal)
    return request.admit(abs)
  }
  if (!lease || lease.closed) return
  const existing = instanceAdmissions.get(lease.closedSignal)
  if (existing) return existing.admit(abs)
  const admissions = new Admissions()
  instanceAdmissions.set(lease.closedSignal, admissions)
  void lease.closedSignal.then(() => admissions.close())
    .catch(error => Log.Default.error("Attachment admission release failed", { error }))
  return admissions.admit(abs)
}

/** Probe only this pair while new admissions are excluded. Reacquiring a
 * stale process lock also retires it after an interrupted writer. */
export async function hasAttachmentBinding(abs: string) {
  const prefix = path.basename(abs) + ".binding-"
  const directory = path.dirname(abs)
  for (const name of await fs.readdir(directory)) {
    if (!name.startsWith(prefix) || !/^[0-9a-f-]{36}\.lock$/.test(name.slice(prefix.length))) continue
    try {
      const release = await acquireProcessLock(path.join(directory, name.slice(0, -5)), { realpath: false })
      await release()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ELOCKED") return true
      throw error
    }
  }
  return false
}

function harvestReferences(payload: unknown, byProject: Map<string, Set<string>>) {
  if (payload === null || payload === undefined) return
  const json = typeof payload === "string" ? payload : JSON.stringify(payload)
  for (const match of json.matchAll(REFERENCE_RE)) {
    const located = attachmentNameFromUrl(match[0])
    if (!located) continue
    const set = byProject.get(located.projectID) ?? new Set<string>()
    set.add(located.name.toLowerCase())
    byProject.set(located.projectID, set)
  }
}

/**
 * Return the deduplicated set of canonical blob filenames (`<sha>.<ext>`) that
 * are still live, grouped by project. Retaining the full filename prevents a
 * reference to `<sha>.txt` from blocking deletion of a distinct `<sha>.csv`
 * sharing identical bytes.
 *
 * A blob filename is live iff at least one legitimate durable retain surface
 * still references it:
 *
 *   • Tool outcomes and committed attachment writes in failed script progress
 *   • `part.data` and
 *     `interactive_artifact.payload`      (session conversation content)
 *   • `engine_task.attachments`           (USER-CONTRACT files)
 *   • `engine_task.system_artifacts`      (SYSTEM-GENERATED evidence)
 *   • `decision_log.value/reason`         (Visual QA annotated evidence refs)
 *   • `engine_artifact.payload`           (design manifests, browser-preview
 *                                          evidence, acceptance evidence,
 *                                          Session attachment bindings)
 *   • `engine_interaction_request`,
 *     `engine_progress_snapshot`, and
 *     `engine_channel_binding` payloads    (durable task-scoped runtime facts)
 *
 * Walking only `part.data` (the pre-fix behaviour) violated rule 8: shas
 * registered through `appendTaskAttachment` / `appendTaskSystemArtifact`
 * looked orphan to sweep() between registration and the first session-part
 * that referenced them, so any visual reference older than `GC_MIN_AGE_MS`
 * got unlinked and the build agent ENOENTed on stageToWorktree() copy.
 *
 * These database surfaces share the canonical URL shape. The same serialized
 * reference reader covers them without per-row parsing; publication metadata
 * separately retains complete canonical originals outside database rows.
 */
export function collectReferencedNames(projectID?: string): Map<string, Set<string>> {
  const byProject = new Map<string, Set<string>>()
  Database.readSnapshot((db) => {
    const partRows = projectID
      ? db
          .select({ data: PartTable.data })
          .from(PartTable)
          .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
          .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
          .where(eq(SessionTable.project_id, projectID))
          .all()
      : db.select({ data: PartTable.data }).from(PartTable).all()
    for (const row of partRows) {
      harvestReferences(row.data, byProject)
    }
    const outcomes = db
      .select({
        data: ToolPartOutcomeTable.data,
        writes: sql<string | null>`CASE WHEN json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'failed'
        THEN ${recordedAttachmentWrites()} END`,
      })
      .from(ToolPartOutcomeTable)
      .innerJoin(ToolPartRequestTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
    const toolOutcomeRows = projectID
      ? outcomes
          .innerJoin(MessageTable, eq(MessageTable.id, ToolPartRequestTable.message_id))
          .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
          .where(eq(SessionTable.project_id, projectID))
          .all()
      : outcomes.all()
    for (const row of toolOutcomeRows) {
      harvestReferences(row.data, byProject)
      harvestReferences(row.writes, byProject)
    }
    const interactiveArtifactRows = projectID
      ? db
          .select({ payload: InteractiveArtifactTable.payload })
          .from(InteractiveArtifactTable)
          .innerJoin(MessageTable, eq(InteractiveArtifactTable.message_id, MessageTable.id))
          .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
          .where(eq(SessionTable.project_id, projectID))
          .all()
      : db.select({ payload: InteractiveArtifactTable.payload }).from(InteractiveArtifactTable).all()
    for (const row of interactiveArtifactRows) {
      harvestReferences(row.payload, byProject)
    }
    const taskQuery = db
      .select({
        attachments: EngineTaskTable.attachments,
        system_artifacts: EngineTaskTable.system_artifacts,
      })
      .from(EngineTaskTable)
    const taskRows = projectID ? taskQuery.where(eq(EngineTaskTable.project_id, projectID)).all() : taskQuery.all()
    for (const row of taskRows) {
      harvestReferences(row.attachments, byProject)
      harvestReferences(row.system_artifacts, byProject)
    }

    const decisionRows = projectID
      ? db
          .select({ value: DecisionLogTable.value, reason: DecisionLogTable.reason })
          .from(DecisionLogTable)
          .innerJoin(EngineTaskTable, eq(DecisionLogTable.task_id, EngineTaskTable.id))
          .where(eq(EngineTaskTable.project_id, projectID))
          .all()
      : db.select({ value: DecisionLogTable.value, reason: DecisionLogTable.reason }).from(DecisionLogTable).all()
    for (const row of decisionRows) {
      harvestReferences(row.value, byProject)
      harvestReferences(row.reason, byProject)
    }

    const artifactRows = projectID
      ? [
          ...db
            .select({ payload: EngineArtifactTable.payload })
            .from(EngineArtifactTable)
            .innerJoin(EngineTaskTable, eq(EngineArtifactTable.task_id, EngineTaskTable.id))
            .where(eq(EngineTaskTable.project_id, projectID))
            .all(),
          ...db
            .select({ payload: EngineArtifactVersionTable.payload })
            .from(EngineArtifactVersionTable)
            .innerJoin(EngineTaskTable, eq(EngineArtifactVersionTable.task_id, EngineTaskTable.id))
            .where(eq(EngineTaskTable.project_id, projectID))
            .all(),
        ]
      : [
          ...db.select({ payload: EngineArtifactTable.payload }).from(EngineArtifactTable).all(),
          ...db.select({ payload: EngineArtifactVersionTable.payload }).from(EngineArtifactVersionTable).all(),
        ]
    for (const row of artifactRows) harvestReferences(row.payload, byProject)

    const interactionRows = projectID
      ? interactionRowsInTransaction(db, { projectID })
      : db.select().from(EngineInteractionRequestTable).all()
    for (const entry of interactionRows) {
      const row = projectInteractionRowInTransaction(db, entry)
      harvestReferences(row.title, byProject)
      harvestReferences(row.body, byProject)
      harvestReferences(row.payload, byProject)
      harvestReferences(row.response, byProject)
    }

    const progressRows = projectID
      ? db
          .select({
            summary: EngineProgressSnapshotTable.summary,
            payload: EngineProgressSnapshotTable.payload,
          })
          .from(EngineProgressSnapshotTable)
          .innerJoin(EngineTaskTable, eq(EngineProgressSnapshotTable.task_id, EngineTaskTable.id))
          .where(eq(EngineTaskTable.project_id, projectID))
          .all()
      : db
          .select({
            summary: EngineProgressSnapshotTable.summary,
            payload: EngineProgressSnapshotTable.payload,
          })
          .from(EngineProgressSnapshotTable)
          .all()
    for (const row of progressRows) {
      harvestReferences(row.summary, byProject)
      harvestReferences(row.payload, byProject)
    }

    const channelRows = projectID
      ? db
          .select({ payload: EngineChannelBindingTable.payload })
          .from(EngineChannelBindingTable)
          .innerJoin(EngineTaskTable, eq(EngineChannelBindingTable.task_id, EngineTaskTable.id))
          .where(eq(EngineTaskTable.project_id, projectID))
          .all()
      : db.select({ payload: EngineChannelBindingTable.payload }).from(EngineChannelBindingTable).all()
    for (const row of channelRows) harvestReferences(row.payload, byProject)

    // Retain attachments referenced by live (pending, claimed, or parked) session inbox entries
    // until admission atomically transfers ownership to persisted Message/Part rows or the entry is removed.
    const inboxSessionsQuery = db
      .selectDistinct({ sessionID: SessionInboxEventTable.session_id })
      .from(SessionInboxEventTable)
      .innerJoin(SessionTable, eq(SessionTable.id, SessionInboxEventTable.session_id))
    const inboxSessionIDs = (
      projectID
        ? inboxSessionsQuery
            .where(sql`${SessionTable.project_id} = ${projectID} AND ${sessionNotDeletedSql(SessionTable.id)}`)
            .all()
        : inboxSessionsQuery.where(sessionNotDeletedSql(SessionTable.id)).all()
    ).map((row) => row.sessionID)
    if (inboxSessionIDs.length > 0) {
      const eventsBySession = new Map<string, ReturnType<typeof readInboxEvents>>()
      for (const event of readInboxEvents(db, inboxSessionIDs)) {
        const list = eventsBySession.get(event.sessionID)
        if (list) list.push(event)
        else eventsBySession.set(event.sessionID, [event])
      }
      for (const [sessionID, events] of eventsBySession) {
        const queue = readInboxPositions(db, sessionID, events)
        const livePositions = [...queue.nextTurn, ...queue.nextStep, ...(queue.activeClaim?.items ?? [])]
        if (livePositions.length === 0) continue
        const originals = readInboxOriginals(db, queue)
        for (const position of livePositions) {
          harvestReferences(position.edit ?? originals.get(position.id)?.parts, byProject)
        }
      }
    }
  })
  return byProject
}

/**
 * Derive deduplicated referenced SHA-256 digests from the single canonical
 * filename collector so SHA-level inventory readers never run a second scan.
 */
export function collectReferencedShas(projectID?: string): Map<string, Set<string>> {
  const byProject = new Map<string, Set<string>>()
  for (const [project, names] of collectReferencedNames(projectID)) {
    const shas = new Set<string>()
    for (const name of names) {
      const parsed = parseAttachmentName(name)
      if (parsed) shas.add(parsed.sha)
    }
    if (shas.size > 0) byProject.set(project, shas)
  }
  return byProject
}
