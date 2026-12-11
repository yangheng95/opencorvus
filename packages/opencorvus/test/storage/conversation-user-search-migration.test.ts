import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { SCHEMA_DDL } from "@/storage/ddl"
import { migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { memoryIndexTextV1 } from "@/memory/search-text"

test("version 16 upgrades cleanly to version 17 with backup, eligible user backfill, secret redaction, and cascade delete", () => {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Migration verification requires the isolated repository preload")
  const directory = fs.mkdtempSync(path.join(root, "conversation-search-migration-"))
  const databasePath = path.join(directory, "history.db")
  const sqlite = new SQLite(databasePath)
  const migrations = DATABASE_MIGRATIONS.filter(({ version }) => version <= 17)
  const v16 = migrations.find(({ version }) => version === 16)!
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
    sqlite.exec(v16.ddl)
    sqlite.exec("PRAGMA user_version=16")

    sqlite.run("INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation) VALUES(?,?,?,?,?,?)", [
      "proj-1",
      directory,
      1,
      1,
      "[]",
      "550e8400-e29b-41d4-a716-446655440000",
    ])
    for (const [id, kind, title] of [
      ["ses-real", "assistant", "北仓结算复核"],
      ["ses-survivor", "assistant", "独立保留会话"],
      ["ses-system", "system", "Internal helper"],
      ["ses-deleted", "assistant", "已删除会话"],
    ] as const) {
      sqlite.run(
        "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
        [id, "proj-1", id, directory, title, "0.1.64", kind, 1, 1],
      )
    }

    const baseUser = {
      role: "user",
      author: "user",
      agent: "chat",
      model: { providerID: "test", modelID: "mock" },
      time: { created: 10 },
    }
    const messages: Array<[string, string, number, Record<string, unknown>]> = [
      ["msg-real", "ses-real", 10, baseUser],
      [
        "msg-copied",
        "ses-real",
        11,
        {
          ...baseUser,
          time: { created: 11 },
          copySources: [{ sourceMessageID: "msg-real", sourceSessionID: "ses-real", digest: "abc" }],
        },
      ],
      ["msg-orch", "ses-real", 12, { ...baseUser, author: "orchestrator", time: { created: 12 } }],
      ["msg-sys", "ses-system", 13, { ...baseUser, time: { created: 13 } }],
      ["msg-del", "ses-deleted", 14, { ...baseUser, time: { created: 14 } }],
      ["msg-survivor", "ses-survivor", 15, { ...baseUser, time: { created: 15 } }],
    ]
    for (const [id, sid, ts, data] of messages) {
      sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
        id,
        sid,
        ts,
        ts,
        JSON.stringify(data),
      ])
    }

    const fakeApiKey = ["sk", "1234567890abcdef1234567890"].join("-")
    const rawUserText = `请保留北仓结算单号与PDF原件，注意 api_key=${fakeApiKey} 绝不能泄露`
    const parts: Array<[string, string, number, Record<string, unknown>]> = [
      ["prt-real-user", "msg-real", 10, { type: "text", text: rawUserText }],
      [
        "prt-host-context",
        "msg-real",
        10,
        { type: "text", kind: "context", source: "system", text: "Host-provided file context 北仓结算单号" },
      ],
      ["prt-copied", "msg-copied", 11, { type: "text", text: "复制的北仓结算单号" }],
      ["prt-orch", "msg-orch", 12, { type: "text", text: "调度器北仓结算单号" }],
      ["prt-sys", "msg-sys", 13, { type: "text", text: "系统北仓结算单号" }],
      ["prt-del", "msg-del", 14, { type: "text", text: "软删北仓结算单号" }],
      ["prt-survivor", "msg-survivor", 15, { type: "text", text: "保留合同 survivor_marker" }],
    ]
    for (const [id, mid, ts, data] of parts) {
      sqlite.run("INSERT INTO part(id,message_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
        id,
        mid,
        ts,
        ts,
        JSON.stringify(data),
      ])
    }
    sqlite.run(
      "INSERT INTO protocol_event(id,kind,type,aggregate_type,aggregate_id,source,seq,emitted_at,payload) VALUES(?,?,?,?,?,?,?,?,?)",
      ["evt-del", "event", "session.deleted", "session", "ses-deleted", "session", 1, 20, "{}"],
    )

    const canonicalTables = ["project", "session", "message", "part", "protocol_event"]
    const snapshot = (db: SQLite) =>
      canonicalTables.map((table) => ({ table, rows: queryAllFinalized(db, `SELECT * FROM ${table}`) }))
    const originals = snapshot(sqlite)

    const input = { sqlite, databasePath, migrations, currentDDL: SCHEMA_DDL, validate() {} }
    const receipt = migrateSchema(input)
    expect({ from: receipt.from, to: receipt.to, version: schemaVersion(sqlite) }).toEqual({
      from: 16,
      to: 17,
      version: 17,
    })
    expect(snapshot(sqlite)).toEqual(originals)

    const expectedSanitized = "请保留北仓结算单号与PDF原件，注意 api_key=<redacted> 绝不能泄露"
    const survivor = {
      content: memoryIndexTextV1("保留合同 survivor_marker"),
      part_id: "prt-survivor",
      message_id: "msg-survivor",
      project_id: "proj-1",
    }
    const indexed = queryAllFinalized<{ content: string; part_id: string; message_id: string; project_id: string }>(
      sqlite,
      "SELECT content, part_id, message_id, project_id FROM conversation_user_fts ORDER BY part_id",
    )
    expect(indexed).toEqual([
      {
        content: memoryIndexTextV1(expectedSanitized),
        part_id: "prt-real-user",
        message_id: "msg-real",
        project_id: "proj-1",
      },
      survivor,
    ])

    expect(
      queryAllFinalized<{ part_id: string }>(
        sqlite,
        `SELECT part_id FROM conversation_user_fts WHERE conversation_user_fts MATCH '"北 仓 结 算" "PDF"'`,
      ),
    ).toEqual([{ part_id: "prt-real-user" }])

    using backup = new SQLite(receipt.backupPath!, { readonly: true })
    expect(schemaVersion(backup)).toBe(16)
    expect(snapshot(backup)).toEqual(originals)

    expect(migrateSchema(input)).toEqual({ from: 17, to: 17 })

    // Cascade deletion preserves the exact indexed source in the independent live Session.
    sqlite.run("DELETE FROM session WHERE id = ?", ["ses-real"])
    expect(queryAllFinalized(sqlite, "SELECT content, part_id, message_id, project_id FROM conversation_user_fts ORDER BY part_id")).toEqual([survivor])
  } finally {
    sqlite.close(true)
  }
})
