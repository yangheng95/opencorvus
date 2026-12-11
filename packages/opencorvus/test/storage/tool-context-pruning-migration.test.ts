import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import path from "node:path"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { tmpdir } from "../fixture/fixture"

test("version 15 history automatically upgrades with original Tool facts and a readable original backup", async () => {
  await using directory = await tmpdir()
  const databasePath = path.join(directory.path, "history.db")
  const sqlite = new SQLite(databasePath)
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
    sqlite.exec(DATABASE_MIGRATIONS.find(({ version }) => version === 15)!.ddl)
    sqlite.exec("PRAGMA user_version=15")
    sqlite.run("INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation) VALUES(?,?,?,?,?,?)", [
      "project",
      directory.path,
      1,
      1,
      "[]",
      "550e8400-e29b-41d4-a716-446655440000",
    ])
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
      ["session", "project", "original", directory.path, "原始会话", "0.1.64", "assistant", 1, 1],
    )
    const user = {
      role: "user",
      author: "user",
      agent: "chat",
      model: { providerID: "test", modelID: "context" },
      time: { created: 1 },
    }
    const assistant = {
      role: "assistant",
      author: "chat",
      agent: "chat",
      parentID: "user",
      time: { created: 2 },
      modelID: "context",
      providerID: "test",
      path: { cwd: directory.path, root: directory.path },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    }
    for (const [id, data] of [
      ["user", user],
      ["assistant", assistant],
    ] as const) {
      sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
        id,
        "session",
        data.time.created,
        data.time.created,
        JSON.stringify(data),
      ])
    }
    sqlite.run("INSERT INTO tool_part_request(id,message_id,data,time_created) VALUES(?,?,?,?)", [
      "request",
      "assistant",
      JSON.stringify({
        type: "tool-request",
        callID: "original-call",
        tool: "read",
        input: { filePath: "原件.txt" },
        time: { start: 3 },
      }),
      3,
    ])
    sqlite.run("INSERT INTO tool_part_outcome(id,request_part_id,data,time_created) VALUES(?,?,?,?)", [
      "outcome",
      "request",
      JSON.stringify({
        outcome: "completed",
        output: "完整原件🙂\n".repeat(9000),
        title: "原件",
        metadata: {},
        time: { end: 4 },
      }),
      4,
    ])
    const tables = ["project", "session", "message", "tool_part_request", "tool_part_outcome"]
    const readOriginals = (db: SQLite) =>
      tables.map((table) => ({ table, rows: queryAllFinalized(db, `SELECT * FROM ${table}`) }))
    const originals = readOriginals(sqlite)
    const migrations = DATABASE_MIGRATIONS.filter(({ version }) => version <= 16)
    const input = { sqlite, databasePath, migrations, currentDDL: migrations.at(-1)!.ddl, validate() {} }
    const receipt = migrateSchema(input)
    expect({ from: receipt.from, to: receipt.to, version: schemaVersion(sqlite) }).toEqual({
      from: 15,
      to: 16,
      version: 16,
    })
    expect(readOriginals(sqlite)).toEqual(originals)
    expect(
      queryAllFinalized<{ name: string }>(sqlite, "PRAGMA table_info(tool_context_pruning)").map(({ name }) => name),
    ).toEqual(["request_part_id", "source_message_id", "prompt_generation", "data"])
    using backup = new SQLite(receipt.backupPath!, { readonly: true })
    expect(schemaVersion(backup)).toBe(15)
    expect(readOriginals(backup)).toEqual(originals)
    expect(migrateSchema(input)).toEqual({ from: 16, to: 16 })
    expect(readOriginals(sqlite)).toEqual(originals)
  } finally {
    sqlite.close(true)
  }
})
