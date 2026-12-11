import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"

test("version 20 upgrades losslessly to version 21 with append-only session_event backfill, immutability guards, deleted-session fence, and warm reopen", () => {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Migration verification requires the isolated repository preload")
  const directory = fs.mkdtempSync(path.join(root, "session-event-log-v21-migration-"))
  const databasePath = path.join(directory, "events.db")
  const sqlite = new SQLite(databasePath)
  const migrations = DATABASE_MIGRATIONS.filter(({ version }) => version <= 21)
  const v20 = migrations.find(({ version }) => version === 20)!
  const v21 = migrations.at(-1)!
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
    sqlite.exec(v20.ddl)
    sqlite.exec("PRAGMA user_version=20")

    sqlite.run("INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation) VALUES(?,?,?,?,?,?)", [
      "proj-ev",
      directory,
      1,
      1,
      "[]",
      "550e8400-e29b-41d4-a716-446655440021",
    ])
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
      ["ses-live", "proj-ev", "ses-live", directory, "Live Session", "0.2.0", "assistant", 1, 1],
    )
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
      ["ses-deleted", "proj-ev", "ses-deleted", directory, "Deleted Session", "0.2.0", "assistant", 2, 2],
    )
    sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "msg-del-1",
      "ses-deleted",
      15,
      15,
      JSON.stringify({ role: "user", author: "user", agent: "coding", time: { created: 15 } }),
    ])
    sqlite.run(
      `INSERT INTO protocol_event(id,aggregate_type,aggregate_id,project_id,seq,kind,type,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["pev-del-21", "session", "ses-deleted", "proj-ev", 1, "lifecycle", "session.deleted", "test", 25, "{}"],
    )

    // Seed historical v20 records on ses-live and ses-deleted
    sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "msg-u1",
      "ses-live",
      10,
      10,
      JSON.stringify({ role: "user", author: "user", agent: "coding", time: { created: 10 } }),
    ])
    sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "msg-a1",
      "ses-live",
      20,
      20,
      JSON.stringify({
        role: "assistant",
        author: "coding",
        parentID: "msg-u1",
        agent: "coding",
        time: { created: 20 },
      }),
    ])
    sqlite.run("INSERT INTO tool_part_request(id,message_id,time_created,data) VALUES(?,?,?,?)", [
      "prt-tool-1",
      "msg-a1",
      30,
      JSON.stringify({ type: "tool-request", callID: "call-1", tool: "read", input: { filePath: "a.ts" }, time: { start: 30 } }),
    ])
    sqlite.run("INSERT INTO tool_part_outcome(id,request_part_id,time_created,data) VALUES(?,?,?,?)", [
      "prt-tool-1:outcome",
      "prt-tool-1",
      40,
      JSON.stringify({ outcome: "completed", title: "read", output: "ok", metadata: {}, time: { end: 40 } }),
    ])
    sqlite.run("INSERT INTO part(id,message_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "prt-compact-1",
      "msg-a1",
      45,
      45,
      JSON.stringify({ type: "compaction", auto: true }),
    ])
    sqlite.run("UPDATE message SET time_updated = ?, data = ? WHERE id = ?", [
      50,
      JSON.stringify({
        role: "assistant",
        author: "coding",
        parentID: "msg-u1",
        agent: "coding",
        finish: "stop",
        time: { created: 20, completed: 50 },
      }),
      "msg-a1",
    ])
    sqlite.run("INSERT INTO session_control_record(id,session_id,kind,payload,time_created) VALUES(?,?,?,?,?)", [
      "ctrl-1",
      "ses-live",
      "compaction_request",
      JSON.stringify({ source_user_message_id: "msg-u1" }),
      48,
    ])

    const input = {
      sqlite,
      databasePath,
      migrations,
      currentDDL: v21.ddl,
      validate() {},
    }
    const receipt = migrateSchema(input)
    expect({ from: receipt.from, to: receipt.to, version: schemaVersion(sqlite) }).toEqual({
      from: 20,
      to: 21,
      version: 21,
    })

    // Verify lossless chronological backfill on ses-live with strictly monotonic seq 1..6
    const liveEvents = queryAllFinalized<{
      session_id: string
      seq: number
      kind: string
      ref_id: string
      time_created: number
    }>(sqlite, "SELECT session_id, seq, kind, ref_id, time_created FROM session_event WHERE session_id = 'ses-live' ORDER BY seq")
    expect(liveEvents).toEqual([
      { session_id: "ses-live", seq: 1, kind: "user_input", ref_id: "msg-u1", time_created: 10 },
      { session_id: "ses-live", seq: 2, kind: "assistant_turn", ref_id: "msg-a1", time_created: 20 },
      { session_id: "ses-live", seq: 3, kind: "tool_call", ref_id: "prt-tool-1", time_created: 30 },
      { session_id: "ses-live", seq: 4, kind: "tool_result", ref_id: "prt-tool-1", time_created: 40 },
      { session_id: "ses-live", seq: 5, kind: "compaction_checkpoint", ref_id: "prt-compact-1", time_created: 45 },
      { session_id: "ses-live", seq: 6, kind: "session_control", ref_id: "ctrl-1", time_created: 48 },
    ])

    // Verify existing messages/parts/controls were preserved untouched
    expect(queryAllFinalized<{ count: number }>(sqlite, "SELECT COUNT(*) AS count FROM message")[0]?.count).toBe(3)
    expect(queryAllFinalized<{ count: number }>(sqlite, "SELECT COUNT(*) AS count FROM session_event WHERE session_id = 'ses-deleted'")[0]?.count).toBe(0)

    // Verify immutability guards and deleted-session fence
    expect(() =>
      sqlite.run("UPDATE session_event SET kind = 'user_input' WHERE session_id = 'ses-live' AND seq = 2"),
    ).toThrow(/session_event: immutable event log/)

    expect(() =>
      sqlite.run("DELETE FROM session_event WHERE session_id = 'ses-live' AND seq = 1"),
    ).toThrow(/session_event: immutable event log/)

    expect(() =>
      sqlite.run(
        "INSERT INTO session_event(session_id,seq,kind,ref_id,payload,time_created) VALUES(?,?,?,?,?,?)",
        ["ses-deleted", 1, "user_input", "msg-x", "{}", 60],
      ),
    ).toThrow(/session_event: deleted Session rejects new events/)

    // Warm reopen is a no-op at version 21
    const reopen = migrateSchema(input)
    expect({ from: reopen.from, to: reopen.to, version: schemaVersion(sqlite) }).toEqual({
      from: 21,
      to: 21,
      version: 21,
    })
  } finally {
    sqlite.close(true)
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
