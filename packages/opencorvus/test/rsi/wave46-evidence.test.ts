import { test, expect, afterEach } from "bun:test"
import { taskOwner, missionOwner } from "../fixture/continuous-goal-owner"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionEventLog } from "../../src/session/event-log"
import { Database, sql } from "../../src/storage/db"
import { EvalBank } from "../../src/rsi/eval-bank"
import { RsiConversation } from "../../src/rsi/conversation"
import { settledReplayTask, taskReplayInterruption } from "../../src/rsi/replay-coordination"
import { insertEngineArtifact } from "../../src/engine/artifact"
import { recordTaskRootIngressDispositionInTransaction } from "../../src/engine/task-root-ingress-disposition"
import { acceptTaskRootIngressInTransaction } from "../../src/engine/task-root-fact-store"
import { taskRootIngressID } from "../../src/engine/task-root-ingress-identity"
import { EngineTaskRootIngressTable } from "../../src/engine/engine.sql"
import { EngineProtocol } from "../../src/engine/protocol"
import { Event } from "../../src/engine/model"
import { settleEstablishedTaskIdle } from "../fixture/engine-task"
import { settleIdleTaskInTransaction } from "../../src/engine/task-idle-settlement"

afterEach(resetMemoryDatabase)

test("qualification binds original user parts and isolates historical measurements for every root kind", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const key = "project:" + projectID
      const task = await taskOwner()
      const mission = await missionOwner()
      const qualified: string[] = []
      for (const [kind, session] of [
        ["session", await Session.create({ kind: "assistant" })],
        ["task", task.root],
        ["mission", mission.session],
      ] as const) {
        const sessionID = session.id
        const input = "msg_" + kind
        const occurrence = "occ_" + kind
        const text = "  请保留原文 🌙\n" + kind + "  "
        const workspace = {
          projectID,
          snapshotTreeOID: "prior",
          sourceOccurrenceID: occurrence,
          runtimeProfileID: "runtime",
          capturedAt: 1,
          dependencyLockRefs: [],
          artifactRefs: [],
        }
        const start = SessionEventLog.append({ sessionID, kind: "user_input", refID: input, payload: {} }).seq
        SessionEventLog.append({
          sessionID,
          kind: "session_control",
          refID: input,
          payload: { control_kind: "genome_pin", model_family: "m" },
        })
        const end = SessionEventLog.append({
          sessionID,
          kind: "session_control",
          refID: input,
          payload: { control_kind: "rsi_workspace", workspace },
        }).seq
        Database.immediateTransaction((db) => {
          if (kind === "task")
            insertEngineArtifact(db, {
              taskID: task.owner.id,
              kind: "task_package_revision_binding",
              label: "package",
              payload: { package_revision: { id: "profile", package_digest: "digest" } },
            })
          db.run(sql`INSERT INTO message(id,session_id,time_created,time_updated,data)
          VALUES(${input},${sessionID},1,1,'{"role":"user","author":"user","agent":"assistant"}')`)
          const parts = [
            { kind: "user_content", source: "user", text },
            ...["calendar", "continued-input", "skill-catalog", "project-memory"].map((text) => ({
              kind: "context",
              source: "system",
              text,
            })),
          ]
          for (const [i, part] of parts.entries())
            db.run(sql`INSERT INTO part(id,message_id,time_created,time_updated,data)
          VALUES(${input + i},${input},1,1,${JSON.stringify({ ...part, type: "text" })})`)
          db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,result,state,phase,due_ms,created_ms,updated_ms)
          VALUES(${occurrence},${key},${occurrence},${occurrence},'observe',
            ${JSON.stringify({ kind, sessionID, projectID, userMessageID: input, taskID: task.owner.id })},
            ${JSON.stringify({ from_seq: start, through_seq: end, terminal: "completed" })},'done','done',1,1,1)`)
          const request = {
            familyID: occurrence,
            sourceOccurrenceIDs: [occurrence],
            authorized: true as const,
            bucket: "hot" as const,
            verifier: {
              kind: "workspace" as const,
              proof: "snapshot_transition" as const,
              checkerID: "artifact-content" as const,
              checkerRevision: "1" as const,
              expectedArtifactRefs: [JSON.stringify({ path: kind + ".json", format: "json", content: { count: 1 } })],
              failureRef: "prior",
              successRef: "next",
            },
          }
          const transition = {
            before: "prior",
            after: workspace,
            failure: {
              pass: false,
              checker: "artifact-content" as const,
              checks: [{ path: kind + ".json", pass: false }],
            },
            success: {
              pass: true,
              checker: "artifact-content" as const,
              checks: [{ path: kind + ".json", pass: true }],
            },
          }
          const old = EvalBank.fromOccurrence(db, key, request, transition)
          db.run(
            sql`UPDATE rsi_capsule_revision SET state='eligible',spec_ref=json_remove(spec_ref,'$.evidenceProjection') WHERE id=${old}`,
          )
          const current = EvalBank.fromOccurrence(db, key, request, transition)
          expect(EvalBank.read(db, current)).toMatchObject({
            revision: 2,
            state: "draft",
            turns: [{ text }],
            sourceEvidenceRefs: [input + "0", "prior", "next"],
          })
          expect(() => EvalBank.read(db, old)).toThrow("workspace_unreproducible")
          expect(
            EvalBank.eligible(db, key, "m")
              .map((item) => item.id)
              .sort(),
          ).toEqual(qualified.toSorted())
          EvalBank.retire(db, old)
          db.run(sql`UPDATE rsi_capsule_revision SET state='eligible' WHERE id=${current}`)
          qualified.push(current)
          expect(
            EvalBank.eligible(db, key, "m")
              .filter((item) => item.familyID === occurrence)
              .map((item) => item.id),
          ).toEqual([current])
        })
      }
    },
  })
}, 60000)

test("settled replay follows the latest epoch through non-assistant settlement and administrative closure", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { root, owner } = await taskOwner()
      const taskID = owner.id
      Database.immediateTransaction((db) => {
        const now = Date.now()
        const first = acceptTaskRootIngressInTransaction(db, {
          taskID,
          executionEpoch: 1,
          source: "inline",
          sourceID: "first",
          inlinePayload: { note: "first" },
          semanticTurnLimit: 2,
          activationLimit: 2,
          now,
        })
        const [settled] = settleEstablishedTaskIdle(taskID, now)
        settleIdleTaskInTransaction(db, { taskID, ...settled!, now: now + 2 })
        const event = db.get<{ id: string }>(sql`SELECT id FROM protocol_event WHERE type='task.settled'
        AND json_extract(payload,'$.ingressID')=${first.id}`)!
        expect(settledReplayTask(db, taskID)).toMatchObject({
          receiptID: event.id,
          sessionID: root.id,
          accepted: false,
          taskSettlement: {
            executionEpoch: 1,
            ingressID: first.id,
            disposition: "exhausted",
            dispositionID: settled!.dispositionID,
          },
        })
        const ingressID = taskRootIngressID({ taskID, source: "inline", sourceID: "later" })
        db.insert(EngineTaskRootIngressTable)
          .values({
            ...first,
            id: ingressID,
            execution_epoch: 2,
            sequence: 1,
            source_id: "later",
            inline_payload: { note: "later" },
          })
          .run()
        const stop = {
          taskID,
          stopped_through_epoch: 2,
          stopped_through_sequence: 1,
          reason: "operator stopped",
          summary: "Stopped",
        }
        const requested = EngineProtocol.emitInTransaction(
          Event.TaskStopRequested,
          { ...stop, actor: "user", surface: "api" },
          { source: "task.cancel", correlationID: "second-stop" },
        )
        const stopped = EngineProtocol.emitInTransaction(Event.TaskStopSettled, stop, {
          source: "task.cancel",
          causationID: requested.id,
          correlationID: "second-stop",
        })
        const proof = recordTaskRootIngressDispositionInTransaction(db, {
          taskID,
          ingressID,
          executionEpoch: 2,
          disposition: "terminal_inapplicable",
          evidenceIDs: [stopped.id],
          now: Date.now(),
        })
        expect(settledReplayTask(db, taskID)).toMatchObject({
          receiptID: proof.id,
          sessionID: root.id,
          taskSettlement: {
            executionEpoch: 2,
            ingressID,
            disposition: "terminal_inapplicable",
            dispositionID: proof.id,
          },
        })
      })
    },
  })
}, 60000)

test("operation-owned meta research reconstructs complete sanitized turns after reopen", async () => {
  const operationID = crypto.randomUUID()
  const answer = "实际内容".repeat(9000) + " complete"
  for (const generation of [1, 2])
    for (const arm of ["base", "candidate"] as const) {
      await RsiConversation.observeDecision(
        {
          correlationID: operationID,
          operationID,
          scopeKey: "global",
          research: { arm, generation, purpose: "successor" },
        },
        "proposer",
        { providerID: "p", id: "m" },
        async (observer) => {
          await observer.onTextDelta!(answer.slice(0, 32000))
          await observer.onTextDelta!(answer.slice(32000))
          return { action: "propose" }
        },
      )
    }
  await Database.awaitEffectIdle(10_000)
  Database.close()
  const rows = Database.use((db) =>
    db.all<{ content: string; arm: string; generation: number; status: string }>(sql`
    SELECT content,status,json_extract(metadata,'$.arm') arm,json_extract(metadata,'$.generation') generation
    FROM rsi_conversation_message WHERE operation_id=${operationID} ORDER BY seq`),
  )
  expect(rows.map((row) => [row.arm, row.generation, row.status, row.content === answer])).toEqual([
    ["base", 1, "completed", true],
    ["candidate", 1, "completed", true],
    ["base", 2, "completed", true],
    ["candidate", 2, "completed", true],
  ])
})

test("non-delivery Task settlements preserve infrastructure and cancellation reasons", () => {
  expect(taskReplayInterruption("budget_suppressed")).toEqual({ result: "infra", reason: "budget_suppressed" })
  expect(taskReplayInterruption("input_rejected")).toEqual({ result: "infra", reason: "input_rejected" })
  expect(taskReplayInterruption("exhausted")).toEqual({ result: "infra", reason: "exhausted" })
  expect(taskReplayInterruption("terminal_inapplicable")).toEqual({
    result: "cancelled",
    reason: "terminal_inapplicable",
  })
  expect(taskReplayInterruption("operator_abandoned")).toEqual({ result: "cancelled", reason: "operator_abandoned" })
})
