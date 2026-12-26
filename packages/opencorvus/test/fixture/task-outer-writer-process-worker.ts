import "../../src/application/composition"
import fs from "node:fs"
import path from "node:path"
import z from "zod"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { BusPublicationDeliveryReceiptTable } from "@/bus/bus.sql"
import { Database, and, asc, eq } from "@/storage/db"
import {
  recordMailboxMessage,
  acknowledgeMailboxItem,
  acknowledgeAllMailboxItemsRead,
  deleteMailboxItems,
} from "@/engine/mailbox"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import {
  EngineTaskTable,
  EngineArtifactTable,
  EngineBrowserPreviewTargetIdentityTable,
  EngineTaskRootIngressTable,
  EngineInteractionOutcomeTable,
} from "@/engine/engine.sql"
import { insertEngineInteractionRequest, resolveEngineInteractionRequest } from "@/engine/interaction-request"
import { findInteractionByExternal, requireTask, requireTaskOwnerBinding } from "@/engine/store"
import { type DispatchTaskLoopAcceptedWake, dispatchTaskLoop, persistProcessShutdownRecoveryHandoffs, persistTaskRootIngressInTransaction, shutdownFrontierInTransaction } from "@/engine/task-root-ingress-delivery"
import { persistBrowserPreviewTarget, promoteBrowserPreviewTarget } from "@/browser-preview/persist"
import { recordEngineArtifact, updateEngineArtifact } from "@/engine/artifact"
import { rewindTask, clearRewindCursor, taskRewindCursor } from "@/engine/rewind"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { updateTask } from "@/engine/state"
import { AttachmentStore } from "@/storage/attachment-store"
import {
  appendTaskAttachment,
  appendTaskSystemArtifact,
  replaceTaskSystemArtifactByIntent,
  type TaskFileRef,
} from "@/engine/task-file-reference"
import { mailboxWriterModes, writerReadyMs } from "./task-writer-readiness"

const [mode, directory, label] = process.argv.slice(2)
if (!mode || !directory) throw new Error("Task writer worker requires mode and directory")
const project = path.join(directory, "project")
const inputPath = path.join(directory, "input.json")
const mailboxMode = mailboxWriterModes.find((candidate) => candidate === mode)
fs.mkdirSync(project, { recursive: true })

async function waitForStart(mode: string, label: string) {
  fs.writeFileSync(path.join(directory, `${mode}-${label}.ready`), "ready")
  const deadline = Date.now() + writerReadyMs
  while (!fs.existsSync(path.join(directory, `${mode}.start`))) {
    if (Date.now() > deadline) throw new Error(`Task ${mode} writer ${label} start barrier timed out`)
    await Bun.sleep(10)
  }
}

async function runMailboxWriter(mode: (typeof mailboxWriterModes)[number], label: string) {
  // The init process registered the project. Peers open their own connections
  // and check the committed owner before racing the mailbox transactions.
  const { taskID, sessionID } = JSON.parse(fs.readFileSync(inputPath, "utf8"))
  const task = requireTaskOwnerBinding(taskID)
  const owner = Project.get(task.project_id)
  if (!owner || !Project.samePath(owner.worktree, project) || task.session_id !== sessionID) {
    throw new Error("Mailbox writer requires the seeded project and root session")
  }
  await waitForStart(mode, label)
  if (mode === "mailbox-record") {
    const messages = Array.from({ length: 25 }, (_, index) =>
      recordMailboxMessage({
        taskID,
        sessionID,
        agentID: "solution-architect",
        expertSquadID: "advanced",
        category: "notification",
        subject: `Status ${index}`,
        body: `Body ${index}`,
        attention: true,
        evidenceLocators: [],
        summary: `Status ${index}`,
        correlationID: `concurrent-mailbox-${index}`,
      }),
    )
    console.log(JSON.stringify({ messages }))
  } else {
    const sources = Database.use((db) =>
      db
        .select({ id: ProtocolEventTable.id })
        .from(ProtocolEventTable)
        .where(and(eq(ProtocolEventTable.aggregate_id, taskID), eq(ProtocolEventTable.type, "mailbox.message")))
        .orderBy(asc(ProtocolEventTable.seq))
        .all(),
    )
    let changedCount = 0
    if (mode === "mailbox-readall") changedCount = acknowledgeAllMailboxItemsRead().changedCount
    else if (mode === "mailbox-delete")
      changedCount = deleteMailboxItems({ messageIDs: sources.map((row) => row.id) }).changedCount
    else {
      const action = mode === "mailbox-read" ? "read" : mode === "mailbox-archive" ? "archive" : "restore"
      for (const row of mode === "mailbox-read" ? sources.slice(0, 1) : sources) {
        if (acknowledgeMailboxItem({ messageID: row.id, action }).changed) changedCount++
      }
    }
    console.log(JSON.stringify({ changedCount }))
  }
}

try {
  if (mailboxMode) {
    if (!label) throw new Error("Mailbox writer requires a label")
    await runMailboxWriter(mailboxMode, label)
  } else await Instance.provide({
    directory: project,
    fn: async () => {
      if (mode === "init") {
        const session = await Session.create({ kind: "root", title: "Concurrent outer writers" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: session.id,
              source: "test",
              product_pillar: "code",
              title: "Concurrent outer writers",
              request: "Verify atomic receipts",
              time_created: now,
            })
            .run()
        })
        const artifacts = Array.from({ length: 4 }, (_, index) =>
          recordEngineArtifact({
            taskID,
            kind: "expert_output",
            label: `worker-${index}`,
            payload: { index },
          }),
        )
        fs.writeFileSync(inputPath, JSON.stringify({ taskID, sessionID: session.id, artifacts }))
        return
      }
      const { taskID, sessionID, artifacts, files, runtimeTasks } = JSON.parse(
        fs.readFileSync(inputPath, "utf8"),
      ) as {
        taskID: string
        sessionID: string
        artifacts: string[]
        files?: TaskFileRef[]
        runtimeTasks?: Array<{ taskID: string; sessionID: string }>
      }
      if (mode === "interaction-seed") {
        const interactions = Array.from({ length: 100 }, (_, index) =>
          Database.immediateTransaction((db) =>
            insertEngineInteractionRequest(db, {
              taskID,
              sessionID,
              externalID: `writer-interaction-${index}`,
              requestType: "question",
              title: "Writer question",
              body: "Confirm",
              payload: {},
              eventSource: "test.interaction-writer",
              eventSummary: "Writer question",
            }),
          ),
        )
        console.log(JSON.stringify(interactions))
        return
      }
      if (mode === "runtime-seed") {
        const runtimeTasks: Array<{ taskID: string; sessionID: string }> = []
        for (let index = 0; index < 4; index++) {
          const root = await Session.create({ kind: "root", title: `Completion writer ${index}` })
          const id = Identifier.ascending("task")
          const now = Date.now()
          Database.immediateTransaction((db) => {
            db.insert(EngineTaskTable)
              .values({
                id,
                project_id: Instance.project.id,
                session_id: root.id,
                source: "test",
                product_pillar: "code",
                title: "Completion writer",
                request: "Verify closure writer",
                time_created: now,
              })
              .run()
            persistTaskRootIngressInTransaction(db, { id, session_id: root.id },
              { taskCreation: { taskID: id } }, { taskCreationID: id }, now)
          })
          runtimeTasks.push({ taskID: id, sessionID: root.id })
        }
        fs.writeFileSync(inputPath, JSON.stringify({ taskID, sessionID, artifacts, files, runtimeTasks }))
        return
      }
      if (mode === "file-seed") {
        const sourceSession = await Session.create({ kind: "root", title: "File source owner" })
        const sourceTaskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: sourceTaskID,
              project_id: Instance.project.id,
              session_id: sourceSession.id,
              source: "test",
              product_pillar: "code",
              title: "File source owner",
              request: "Retain source files while concurrent target writers run",
              time_created: now,
            })
            .run()
        })
        const files: TaskFileRef[] = []
        for (let index = 0; index < 100; index++) {
          const file = await AttachmentStore.write(
            Instance.project.id,
            Buffer.from(`Task file ${index}`),
            "text/plain",
            `file-${index}.txt`,
          )
          await appendTaskAttachment(sourceTaskID, { ...file, intent: "task_input", source: "user-upload" })
          files.push(file)
        }
        fs.writeFileSync(inputPath, JSON.stringify({ taskID, sessionID, artifacts, files }))
        console.log(JSON.stringify(files))
        return
      }
      if (mode === "file-retain") {
        if (!files) throw new Error("File retention requires seeded files")
        const names = files.map((file) => file.url.split("/").at(-1)!)
        for (const name of names) {
          const absolute = AttachmentStore.resolveAbsolute(Instance.project.id, name)
          if (!absolute) throw new Error(`Seeded file ${name} has no project path`)
          fs.utimesSync(absolute, new Date(0), new Date(0))
        }
        const sweep = await AttachmentStore.sweep(Instance.project.id)
        const contents = await Promise.all(
          names.map(async (name) => (await AttachmentStore.read(Instance.project.id, name)).toString()),
        )
        console.log(JSON.stringify({ kept: sweep.kept, contents }))
        return
      }
      if (mode === "inspect") {
        const events = Database.use((db) =>
          db
            .select({ id: ProtocolEventTable.id, type: ProtocolEventTable.type, payload: ProtocolEventTable.payload })
            .from(ProtocolEventTable)
            .where(eq(ProtocolEventTable.aggregate_id, taskID))
            .orderBy(asc(ProtocolEventTable.seq))
            .all(),
        )
        const rows = Database.use((db) =>
          db
            .select({
              id: EngineArtifactTable.id,
              label: EngineArtifactTable.label,
              revision: EngineArtifactTable.catalog_revision,
              payload: EngineArtifactTable.payload,
              updated: EngineArtifactTable.time_updated,
            })
            .from(EngineArtifactTable)
            .where(eq(EngineArtifactTable.task_id, taskID))
            .all(),
        )
        const targets = Database.use((db) =>
          db
            .select()
            .from(EngineBrowserPreviewTargetIdentityTable)
            .where(eq(EngineBrowserPreviewTargetIdentityTable.task_id, taskID))
            .all(),
        )
        console.log(
          JSON.stringify({
            events,
            artifacts: rows,
            targets,
            title: requireTask(taskID).title,
            attachments: requireTask(taskID).attachments,
            systemArtifacts: requireTask(taskID).system_artifacts,
            cursor: taskRewindCursor(taskID),
          }),
        )
        return
      }
      const fileModes = ["file-append", "file-replay", "file-artifact", "file-replace"]
      if (
        !label ||
        ![
          "rewind",
          "artifact",
          "clear",
          "preview",
          "promote",
          "state",
          "shutdown",
          "ingress",
          "interaction-answer",
          "interaction-replay",
          "bus-publish",
          "bus-replay",
          ...fileModes,
        ].includes(mode)
      )
        throw new Error("Invalid Task writer mode")
      const targetID =
        mode === "promote"
          ? Database.use(
              (db) =>
                db
                  .select()
                  .from(EngineBrowserPreviewTargetIdentityTable)
                  .where(eq(EngineBrowserPreviewTargetIdentityTable.task_id, taskID))
                  .get()!.artifact_id,
            )
          : undefined
      await waitForStart(mode, label)
      const receipts: Array<{ reason: string; count: number }> = []
      if (mode === "bus-publish" || mode === "bus-replay") {
        const event = BusEvent.define("test.bus-writer", z.object({ value: z.string() }))
        const received: string[] = []
        const stop = Bus.subscribe(
          event,
          ({ properties }) => {
            received.push(properties.value)
          },
          { durableID: "test.bus-writer", effect: "idempotent_by_occurrence" },
        )
        const ids: string[] = []
        try {
          for (let index = 0; index < 25; index++) {
            const value = `bus-${label}-${index}`
            const publication = Bus.publishOwnedExact(event, { value }, Identifier.deterministic("call", value))
            await publication.retry()
            ids.push(publication.occurrenceID)
          }
          const deliveries = Database.use((db) =>
            ids.flatMap((id) =>
              db
                .select({
                  occurrenceID: BusPublicationDeliveryReceiptTable.occurrence_id,
                  phase: BusPublicationDeliveryReceiptTable.phase,
                  subscriberID: BusPublicationDeliveryReceiptTable.subscriber_id,
                  outcome: BusPublicationDeliveryReceiptTable.outcome,
                })
                .from(BusPublicationDeliveryReceiptTable)
                .where(
                  and(
                    eq(BusPublicationDeliveryReceiptTable.occurrence_id, id),
                    eq(BusPublicationDeliveryReceiptTable.subscriber_id, "test.bus-writer"),
                  ),
                )
                .all(),
            ),
          )
          console.log(JSON.stringify({ ids, received, deliveries }))
        } finally {
          stop()
        }
        return
      }
      if (mode === "interaction-answer" || mode === "interaction-replay") {
        type Outcome = typeof EngineInteractionOutcomeTable.$inferSelect
        const outcomes: Array<(Pick<Outcome, "id" | "outcome" | "response"> & { interactionID: string }) | undefined> = []
        for (let index = 0; index < 25; index++) {
          const slot = Number(label) * 25 + index
          const row = findInteractionByExternal(`writer-interaction-${slot}`)
          if (!row) throw new Error("Interaction writer requires its seeded request")
          Database.immediateTransaction((db) =>
            resolveEngineInteractionRequest(db, {
              row,
              status: "answered",
              response: { answers: [[String(slot)]] },
              eventSource: "test.interaction-writer",
            }),
          )
          outcomes.push(
            Database.use((db) =>
              db
                .select({
                  id: EngineInteractionOutcomeTable.id,
                  interactionID: EngineInteractionOutcomeTable.interaction_id,
                  outcome: EngineInteractionOutcomeTable.outcome,
                  response: EngineInteractionOutcomeTable.response,
                })
                .from(EngineInteractionOutcomeTable)
                .where(eq(EngineInteractionOutcomeTable.interaction_id, row.id))
                .get(),
            ),
          )
        }
        console.log(JSON.stringify(outcomes))
        return
      }
      if (mode === "ingress") {
        const task = runtimeTasks?.[Number(label)]
        if (!task) throw new Error("Ingress writer requires its seeded Task")
        const accepted: DispatchTaskLoopAcceptedWake[] = []
        for (let replay = 0; replay < 2; replay++) {
          for (let index = 0; index < 25; index++) {
            const boundary = new Error("Accepted ingress boundary")
            try {
              await dispatchTaskLoop({
                taskID: task.taskID,
                event: { note: `ingress-${label}-${index}` },
                beforeAcceptedWake(wake) {
                  accepted.push(wake)
                  throw boundary
                },
              })
              throw new Error("Expected the accepted boundary")
            } catch (error) {
              if (error !== boundary) throw error
            }
          }
        }
        const persisted = Database.use((db) =>
          db
            .select({
              taskID: EngineTaskRootIngressTable.task_id,
              epoch: EngineTaskRootIngressTable.execution_epoch,
              payload: EngineTaskRootIngressTable.inline_payload,
            })
            .from(EngineTaskRootIngressTable)
            .where(
              and(eq(EngineTaskRootIngressTable.task_id, task.taskID), eq(EngineTaskRootIngressTable.source, "inline")),
            )
            .all(),
        )
        console.log(JSON.stringify({ taskID: task.taskID, accepted, persisted, previews: [] }))
        return
      }
      if (mode === "shutdown") {
        const task = runtimeTasks?.[Number(label)]
        if (!task) throw new Error("Shutdown writer requires its seeded Task")
        const handoffs = Array.from({ length: 25 }, (_, index) => {
          const reason = `shutdown-${label}-${index}`
          const result = persistProcessShutdownRecoveryHandoffs({
            tasks: [{ taskID: task.taskID, ownedSessionIDs: [task.sessionID],
              frontierID: Database.use(db => shutdownFrontierInTransaction(db, task.taskID)) }],
            reason,
          })
          if (result.length !== 1) throw new Error("Expected one active Task handoff")
          return { ...result[0], reason }
        })
        const persisted = Database.use((db) =>
          handoffs.map((handoff) => {
            const fact = db
              .select()
              .from(EngineArtifactTable)
              .where(eq(EngineArtifactTable.id, handoff.recoveryFactID))
              .get()
            const wake = db
              .select()
              .from(EngineTaskRootIngressTable)
              .where(eq(EngineTaskRootIngressTable.id, handoff.wakeID))
              .get()
            return {
              taskID: fact?.task_id,
              recoveryFactID: fact?.id,
              wakeID: wake?.id,
              wakeTaskID: wake?.task_id,
              source: wake?.source,
              sourceID: wake?.source_id,
              epoch: wake?.execution_epoch,
              reason: (fact?.payload as { reason?: string } | undefined)?.reason,
            }
          }),
        )
        console.log(JSON.stringify({ handoffs, persisted, previews: [] }))
        return
      }
      if (fileModes.includes(mode)) {
        if (!files || files.length !== 100) throw new Error("File writers require seeded canonical files")
        const references: (TaskFileRef | undefined)[] = []
        for (let index = 0; index < 25; index++) {
          const slot = Number(label) * 25 + index
          const file = files[mode === "file-replace" ? (slot + 1) % files.length : slot]
          if (mode === "file-append" || mode === "file-replay") {
            const updated = await appendTaskAttachment(taskID, { ...file, intent: "task_input", source: "user-upload" })
            references.push(updated.find((item) => item.sha === file.sha))
          } else {
            const artifact = { ...file, intent: `slot-${slot}`, source: "material" }
            const updated =
              mode === "file-replace"
                ? await replaceTaskSystemArtifactByIntent(taskID, artifact.intent, artifact)
                : await appendTaskSystemArtifact(taskID, artifact)
            references.push(updated.find((item) => item.intent === artifact.intent))
          }
        }
        console.log(JSON.stringify({ references, previews: [] }))
        return
      }
      const previews: Array<{ id: string; updated: number }> = []
      const titles: string[] = []
      if (mode === "clear") await clearRewindCursor(taskID)
      else
        for (let index = 0; index < 25; index++) {
          if (mode === "rewind") {
            const reason = `${label}:${index}`
            const result = await rewindTask({
              taskID,
              anchor: { kind: "cursorTime", cursorTime: 1000 + index },
              reason,
            })
            receipts.push({ reason, count: result.rewindCount })
          } else if (mode === "state") {
            const updated = await updateTask(
              requireTask(taskID),
              { title: `state-${label}-${index}` },
              "Concurrent title update",
            )
            titles.push(updated.title)
          } else if (mode === "preview") {
            const target = await persistBrowserPreviewTarget({
              taskID,
              url: "http://localhost:49999/Preview",
              now: 1000,
              viewports: [{ id: "desktop", labelKey: "desktop", width: 1280 + index, height: 800 }],
            })
            previews.push({ id: target.id, updated: target.timeUpdated })
          } else if (mode === "promote") {
            const target = await promoteBrowserPreviewTarget({ taskID, targetID: targetID!, now: 1000 })
            if (!target) throw new Error("Persisted target was not found during promotion")
            previews.push({ id: target.id, updated: target.timeUpdated })
          } else updateEngineArtifact({ id: artifacts[Number(label)]!, label: `worker-${label}-${index}` })
        }
      console.log(JSON.stringify({ label, receipts, previews, titles }))
    },
  })
} finally {
  await Instance.disposeAll()
  await Database.awaitEffectIdle(5_000)
  Database.close()
}
