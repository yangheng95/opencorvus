import { timelineOrderKey } from "../../src/timeline/order"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Database, sql } from "../../src/storage/db"
import { MessageTable, PartTable } from "../../src/session/session.sql"
import { ProtocolEventTable } from "../../src/protocol/protocol.sql"
import { createEngineGitCheckpointTask } from "./engine-git"
import { settleEstablishedTaskIdle } from "./engine-task"
import { requireTask } from "../../src/engine/store"
import { ProtocolStore } from "../../src/protocol/store"
import { insertEngineArtifact } from "../../src/engine/artifact"

export async function longConversation() {
  const title = "Track A · 609 execution rounds"
  const taskID = await createEngineGitCheckpointTask({ projectPath: Instance.directory, title })
  settleEstablishedTaskIdle(taskID)
  const member = await Session.create({ kind: "orchestrator", parentID: requireTask(taskID).session_id!, title })
  const base = Date.now() - 100_000
  const session_id = member.id
  const turns = Array.from({ length: 609 }, (_, i) => ({
    input: Identifier.ascending("message"),
    reply: Identifier.ascending("message"),
    created: base + i * 100,
  }))
  const last = turns.at(-1)!
  const payload = { command: "report", code: 0, output: "report data ".repeat(1024) }
  Database.immediateTransaction((db) => {
    const prior = ProtocolStore.latestTaskSequence(taskID)
    const agents = turns.map(({ input, created }) => ({
      id: input,
      session_id,
      time_created: created,
      time_updated: created,
      data: {
        orderKey: timelineOrderKey({ domain: "message", time: created, id: input }),
        role: "user" as const,
        author: "user",
        time: { created },
        agent: "orchestrator",
        model: { providerID: "test", modelID: "projection" },
      },
    }))
    db.insert(MessageTable).values(agents).run()
    db.insert(MessageTable)
      .values(
        turns.map(({ input, reply, created }) => ({
          id: reply,
          session_id,
          time_created: created + 1,
          time_updated: created + 2,
          data: {
            orderKey: timelineOrderKey({ domain: "message", time: created + 1, id: reply }),
            role: "assistant" as const,
            author: "orchestrator",
            agent: "orchestrator",
            parentID: input,
            time: { created: created + 1 },
            modelID: "projection",
            providerID: "test",
            path: { cwd: Instance.directory, root: Instance.directory },
            cost: 0,
            finish: "stop",
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          },
        })),
      )
      .run()
    db.insert(PartTable)
      .values(
        turns.flatMap(({ input, reply, created }, i) =>
          [input, reply].map((message_id, j) => ({
            id: Identifier.ascending("part"),
            message_id,
            time_created: created + j,
            time_updated: created + j,
            data: {
              type: "text" as const,
              text: j ? `Round ${i + 1} complete. The observations are ready for review.` : `Review round ${i + 1}`,
            },
          })),
        ),
      )
      .run()
    db.run(sql`UPDATE message SET data=json_set(data,'$.time.completed',time_updated)
      WHERE session_id=${session_id} AND json_extract(data,'$.role')='assistant'`)
    db.insert(ProtocolEventTable)
      .values(
        turns.map(({ input, created }, i) => ({
          id: Identifier.ascending("protocol_event"),
          aggregate_type: "task" as const,
          aggregate_id: taskID,
          project_id: Instance.project.id,
          session_id,
          type: "agent.execution.lifecycle",
          kind: "event" as const,
          seq: prior + i + 1,
          source: "test.history",
          emitted_at: created + 2,
          payload: { inputMessageID: input, status: { type: "terminal", reason: "completed" } },
        })),
      )
      .run()
    insertEngineArtifact(db, {
      taskID,
      kind: "expert_output",
      label: "Track A report",
      timeCreated: base,
      payload: {
        artifact_type: "base/development-report",
        schema_version: 1,
        producer: { owner_kind: "core", component_id: "study", operation_id: "report" },
        payload: { result: "Track A observations" },
        resources: [],
        observed_artifact_locators: [],
        source_artifact_locators: [],
      },
    })
    for (let i = 0; i < 1561; i++) {
      insertEngineArtifact(db, { taskID, kind: "log", label: `Log ${i}`, payload, timeCreated: Date.now() + i })
    }
    db.insert(ProtocolEventTable)
      .values({
        id: Identifier.ascending("protocol_event"),
        aggregate_type: "task",
        aggregate_id: taskID,
        project_id: Instance.project.id,
        type: "task.settled",
        kind: "event",
        seq: ProtocolStore.latestTaskSequence(taskID) + 1,
        source: "test.history",
        emitted_at: last.created + 10,
        payload: { assistantMessageID: last.reply },
      })
      .run()
  })
  return { taskID, turns, last, payload }
}
