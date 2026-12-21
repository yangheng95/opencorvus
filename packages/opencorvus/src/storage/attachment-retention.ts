import { Database, eq, sql } from "@/storage/db"
import { recordedAttachmentWrites } from "@/session/tool-attachment-facts"
import {
  InteractiveArtifactTable,
  MessageTable,
  PartTable,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
} from "@/session/session.sql"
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
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { REFERENCE_RE } from "./attachment-names"

function harvestReferences(payload: unknown, byProject: Map<string, Set<string>>) {
  if (payload === null || payload === undefined) return
  const json = typeof payload === "string" ? payload : JSON.stringify(payload)
  for (const match of json.matchAll(REFERENCE_RE)) {
    const located = attachmentNameFromUrl(match[0])
    if (!located) continue
    const set = byProject.get(located.projectID) ?? new Set<string>()
    set.add(match[1].toLowerCase())
    byProject.set(located.projectID, set)
  }
}

/**
 * Return the deduplicated set of shas that are still live, grouped by
 * project. A sha is live iff at least one legitimate durable retain
 * surfaces still references it:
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
export function collectReferencedShas(projectID?: string): Map<string, Set<string>> {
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
  })
  return byProject
}
