import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"

test("version 19 upgrades to version 20 preserving historical Tasks, converting lifecycle/scheduler events, settling historical ingresses, and supporting idempotent reopen", () => {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Migration verification requires the isolated repository preload")
  const directory = fs.mkdtempSync(path.join(root, "stateless-squad-v20-migration-"))
  const databasePath = path.join(directory, "stateless.db")
  const sqlite = new SQLite(databasePath)
  const migrations = DATABASE_MIGRATIONS.filter(({ version }) => version <= 20)
  const v19 = migrations.find(({ version }) => version === 19)!
  const v20 = migrations.at(-1)!
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
    sqlite.exec(v19.ddl)
    sqlite.exec("PRAGMA user_version=19")

    // Seed project, Mission session, and two legacy Tasks (one completed, one cancelled across reopened epoch).
    sqlite.run(
      "INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation) VALUES(?,?,?,?,?,?)",
      ["proj-v20", directory, 1, 1, "[]", "550e8400-e29b-41d4-a716-446655440020"],
    )
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,metadata,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
      [
        "ses_mission_1",
        "proj-v20",
        "ses-mission-1",
        directory,
        "Parent Mission",
        "0.1.64",
        "mission",
        JSON.stringify({
          mission: {
            id: "mis-1",
            channelKey: "mission:mis-1",
            cwd: directory,
            productPillar: "work",
            visibleExpertSquadIDs: ["base"],
          },
        }),
        10,
        10,
      ],
    )
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
      ["ses_task_completed", "proj-v20", "ses-task-completed", directory, "Completed Task Root", "0.1.64", "root", 20, 20],
    )
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
      ["ses_task_cancelled", "proj-v20", "ses-task-cancelled", directory, "Cancelled Task Root", "0.1.64", "root", 30, 30],
    )
    sqlite.run(
      "INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)",
      [
        "msg_hist_1",
        "ses_task_completed",
        25,
        25,
        JSON.stringify({ role: "user", author: "user", agent: "orchestrator", time: { created: 25 } }),
      ],
    )
    sqlite.run(
      "INSERT INTO engine_task(id,project_id,session_id,source,product_pillar,title,request,metadata,time_created) VALUES(?,?,?,?,?,?,?,?,?)",
      [
        "tsk_completed",
        "proj-v20",
        "ses_task_completed",
        "mission",
        "work",
        "Legacy completed Task",
        "Original completed request",
        JSON.stringify({ actor: "mission", mission: { id: "mis-1", session_id: "ses_mission_1" }, preserved: "yes" }),
        20,
      ],
    )
    sqlite.run(
      "INSERT INTO engine_task(id,project_id,session_id,source,product_pillar,title,request,metadata,time_created) VALUES(?,?,?,?,?,?,?,?,?)",
      [
        "tsk_cancelled",
        "proj-v20",
        "ses_task_cancelled",
        "user",
        "code",
        "Legacy cancelled Task",
        "Original cancelled request",
        JSON.stringify({ actor: "user", cancelled: true, keepMe: 42 }),
        30,
      ],
    )
    sqlite.run(
      "INSERT INTO engine_task_root_ingress_policy(id,semantic_turn_limit,activation_limit,absolute_deadline,time_created) VALUES(?,?,?,?,?)",
      ["pol_v19", 4, 8, null, 20],
    )
    // Legacy unsettled ingresses from completed epoch 1 and superseded/cancelled epochs 1 & 2.
    sqlite.run(
      `INSERT INTO engine_task_root_ingress(id,task_id,project_id,execution_epoch,sequence,source,source_id,inline_payload,policy_id,time_accepted)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["art_ing_comp_1", "tsk_completed", "proj-v20", 1, 1, "task", "tsk_completed", null, "pol_v19", 21],
    )
    sqlite.run(
      `INSERT INTO engine_task_root_ingress(id,task_id,project_id,execution_epoch,sequence,source,source_id,inline_payload,policy_id,time_accepted)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["art_ing_canc_1", "tsk_cancelled", "proj-v20", 1, 1, "task", "tsk_cancelled", null, "pol_v19", 31],
    )
    sqlite.run(
      `INSERT INTO engine_task_root_ingress(id,task_id,project_id,execution_epoch,sequence,source,source_id,inline_payload,policy_id,time_accepted)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["art_ing_canc_2", "tsk_cancelled", "proj-v20", 2, 1, "inline", "followup-2", "{}", "pol_v19", 41],
    )

    // Legacy v19 lifecycle protocol events.
    const completedPayload = JSON.stringify({ execution_epoch: 1, summary: "Finished legacy work" })
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,seq,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["pev_comp_open", "lifecycle", "task.execution.opened", "task", "tsk_completed", "proj-v20", 1, "test", 20, JSON.stringify({ execution_epoch: 1 })],
    )
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,seq,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["pev_comp_done", "lifecycle", "task.completed", "task", "tsk_completed", "proj-v20", 2, "test", 29, completedPayload],
    )

    // Legacy v19 scheduler-message-v3 referencing `pev_comp_done` via `source_terminal_event_id`.
    const v3SchedulerPayload = {
      protocol: "scheduler-message-v3",
      message_kind: "notification",
      subject: "Task tsk_completed completed",
      thread_id: "thread-1",
      source_terminal_event_id: "pev_comp_done",
      source_task_execution_epoch: 1,
      target_task_execution_epoch: 1,
      source_body_sha256: createHash("sha256").update(completedPayload).digest("hex"),
    }
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,seq,source,target,causation_id,correlation_id,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        "pev_sched_1",
        "event",
        "scheduler.message",
        "session",
        "ses_mission_1",
        "proj-v20",
        1,
        "task_scheduler:proj-v20:tsk_completed:ses_task_completed",
        "mission_scheduler:proj-v20:mis-1:ses_mission_1",
        "pev_comp_done",
        "task-terminal:pev_comp_done",
        30,
        JSON.stringify(v3SchedulerPayload),
      ],
    )

    // Legacy v19 failed -> reopened -> cancellation.requested -> cancelled events.
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,seq,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["pev_canc_open", "lifecycle", "task.execution.opened", "task", "tsk_cancelled", "proj-v20", 1, "test", 30, JSON.stringify({ execution_epoch: 1 })],
    )
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,seq,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["pev_canc_fail", "lifecycle", "task.failed", "task", "tsk_cancelled", "proj-v20", 2, "test", 35, JSON.stringify({ execution_epoch: 1, error: "old error" })],
    )
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,seq,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["pev_canc_reopen", "lifecycle", "task.execution.reopened", "task", "tsk_cancelled", "proj-v20", 3, "test", 40, JSON.stringify({ execution_epoch: 2 })],
    )
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,seq,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [
        "pev_canc_req",
        "lifecycle",
        "task.cancellation.requested",
        "task",
        "tsk_cancelled",
        "proj-v20",
        4,
        "task.cancel",
        45,
        JSON.stringify({
          execution_epoch: 2,
          reason: "operator stopped",
          origin: { actor: "user", source: "orchestrator.cancel_task", reason: "operator stopped" },
        }),
      ],
    )
    sqlite.run(
      `INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,project_id,causation_id,seq,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [
        "pev_canc_done",
        "lifecycle",
        "task.cancelled",
        "task",
        "tsk_cancelled",
        "proj-v20",
        "pev_canc_req",
        5,
        "task.cancel",
        46,
        JSON.stringify({ execution_epoch: 2, error: "task cancelled" }),
      ],
    )

    const input = {
      sqlite,
      databasePath,
      migrations,
      currentDDL: v20.ddl,
      validate() {},
    }
    const receipt = migrateSchema(input)
    expect({ from: receipt.from, to: receipt.to, version: schemaVersion(sqlite) }).toEqual({
      from: 19,
      to: 20,
      version: 20,
    })

    // 1. Legacy lifecycle events upgraded cleanly while preserving IDs.
    const migratedEvents = queryAllFinalized<{ id: string; type: string; payload: string }>(
      sqlite,
      `SELECT id, type, payload FROM protocol_event WHERE id IN ('pev_comp_done','pev_canc_fail','pev_canc_req','pev_canc_done') ORDER BY id`,
    )
    expect(migratedEvents.map((row) => ({ id: row.id, type: row.type }))).toEqual([
      { id: "pev_canc_done", type: "task.stop.settled" },
      { id: "pev_canc_fail", type: "task.settled" },
      { id: "pev_canc_req", type: "task.stop.requested" },
      { id: "pev_comp_done", type: "task.settled" },
    ])
    const stopReqPayload = JSON.parse(migratedEvents.find((row) => row.id === "pev_canc_req")!.payload)
    expect(stopReqPayload).toMatchObject({
      stopped_through_epoch: 2,
      stopped_through_sequence: 1,
      origin: { actor: "system", source: "task.stop" },
    })
    const stopSettledPayload = JSON.parse(migratedEvents.find((row) => row.id === "pev_canc_done")!.payload)
    expect(stopSettledPayload).toMatchObject({
      stopped_through_epoch: 2,
      stopped_through_sequence: 1,
    })

    // 2. Legacy scheduler-message-v3 upgraded in place to scheduler-message-v4 with recomputed body digest.
    const schedRow = sqlite
      .query<{ payload: string }, [string]>(`SELECT payload FROM protocol_event WHERE id = ?`)
      .get("pev_sched_1")!
    const schedPayload = JSON.parse(schedRow.payload)
    expect(schedPayload).toEqual({
      protocol: "scheduler-message-v4",
      message_kind: "notification",
      subject: "Task tsk_completed completed",
      thread_id: "thread-1",
      source_settlement_event_id: "pev_comp_done",
      source_body_sha256: createHash("sha256")
        .update(migratedEvents.find((row) => row.id === "pev_comp_done")!.payload)
        .digest("hex"),
    })

    // 3. All historical pre-terminal / superseded ingresses received immutable terminal_inapplicable dispositions.
    const dispositions = queryAllFinalized<{ task_id: string; payload: string }>(
      sqlite,
      `SELECT task_id, payload FROM engine_artifact WHERE kind = 'task_root_ingress_disposition' ORDER BY task_id, json_extract(payload, '$.ingress_id')`,
    ).map((row) => ({ taskID: row.task_id, payload: JSON.parse(row.payload) }))
    expect(dispositions.map((item) => ({ taskID: item.taskID, ingressID: item.payload.ingress_id, disposition: item.payload.disposition }))).toEqual([
      { taskID: "tsk_cancelled", ingressID: "art_ing_canc_1", disposition: "terminal_inapplicable" },
      { taskID: "tsk_cancelled", ingressID: "art_ing_canc_2", disposition: "terminal_inapplicable" },
      { taskID: "tsk_completed", ingressID: "art_ing_comp_1", disposition: "terminal_inapplicable" },
    ])

    // 4. Historical Tasks, messages, and non-cancelled metadata remain intact while metadata.cancelled is stripped.
    const tasks = queryAllFinalized<{ id: string; title: string; metadata: string }>(
      sqlite,
      `SELECT id, title, metadata FROM engine_task ORDER BY id`,
    )
    expect(tasks.map((row) => ({ id: row.id, title: row.title, metadata: JSON.parse(row.metadata) }))).toEqual([
      { id: "tsk_cancelled", title: "Legacy cancelled Task", metadata: { actor: "user", keepMe: 42 } },
      {
        id: "tsk_completed",
        title: "Legacy completed Task",
        metadata: { actor: "mission", mission: { id: "mis-1", session_id: "ses_mission_1" }, preserved: "yes" },
      },
    ])
    expect(sqlite.query<{ id: string }, []>(`SELECT id FROM message`).all()).toEqual([{ id: "msg_hist_1" }])

    // 5. Warm reopen at version 20 is an idempotent no-op.
    expect(migrateSchema(input)).toEqual({ from: 20, to: 20 })
  } finally {
    sqlite.close()
  }
})
