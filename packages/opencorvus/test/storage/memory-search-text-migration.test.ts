import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import { migrateSchema, schemaVersion } from "../../src/storage/schema-migration"
import { queryAllFinalized } from "../../src/storage/sqlite-statement"
import { memoryIndexTextV1 } from "../../src/memory/search-text"

test("the published v13 upgrade backs up and preserves original memory rows and index identities on cold and warm admission", () => {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Memory migration verification requires the isolated repository preload")
  const directory = fs.mkdtempSync(path.join(root, "memory-search-migration-"))
  const databasePath = path.join(directory, "history.db")
  const sqlite = new SQLite(databasePath)
  const migrations = DATABASE_MIGRATIONS.filter(({ version }) => version <= 14)
  const prior = migrations.find(({ version }) => version === 13)!
  const current = migrations.at(-1)!
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000")
    sqlite.exec(prior.ddl)
    sqlite.exec("PRAGMA user_version=13")
    sqlite.run("INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation) VALUES(?,?,?,?,?,?)", [
      "project",
      directory,
      1,
      1,
      "[]",
      "550e8400-e29b-41d4-a716-446655440000",
    ])
    sqlite.run(
      "INSERT INTO memory_file(id,project_id,title,source,kind,key,importance,confidence,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
      ["file", "project", "原交付记忆", "user", "note", "handoff", 76, 80, 2, 3],
    )
    const content = "Office交付北仓类型状态结算.xlsx；最终交付PDF与café原件。"
    sqlite.run(
      "INSERT INTO memory_chunk(id,file_id,project_id,content,token_count,time_created,time_updated) VALUES(?,?,?,?,?,?,?)",
      ["chunk", "file", "project", content, 20, 2, 3],
    )
    sqlite.run("INSERT INTO memory_fts(rowid,content,chunk_id,project_id) VALUES(?,?,?,?)", [
      7,
      content,
      "chunk",
      "project",
    ])
    const originals = ["project", "memory_file", "memory_chunk"].map((table) => ({
      table,
      rows: queryAllFinalized(sqlite, `SELECT * FROM ${table}`),
    }))
    const input = { sqlite, databasePath, migrations, currentDDL: current.ddl, validate() {} }
    const receipt = migrateSchema(input)
    expect({ from: receipt.from, to: receipt.to, version: schemaVersion(sqlite) }).toEqual({
      from: 13,
      to: 14,
      version: 14,
    })
    expect(
      ["project", "memory_file", "memory_chunk"].map((table) => ({
        table,
        rows: queryAllFinalized(sqlite, `SELECT * FROM ${table}`),
      })),
    ).toEqual(originals)
    const indexed = [{ rowid: 7, content: memoryIndexTextV1(content), chunk_id: "chunk", project_id: "project" }]
    expect(queryAllFinalized(sqlite, "SELECT rowid,* FROM memory_fts")).toEqual(indexed)
    expect(
      queryAllFinalized(
        sqlite,
        `SELECT chunk_id FROM memory_fts WHERE memory_fts MATCH '"北 仓 类 型 状 态 结 算" "最 终" "PDF"'`,
      ),
    ).toEqual([{ chunk_id: "chunk" }])
    using backup = new SQLite(receipt.backupPath!, { readonly: true })
    expect(schemaVersion(backup)).toBe(13)
    expect(queryAllFinalized(backup, "SELECT rowid,* FROM memory_fts")).toEqual([
      { rowid: 7, content, chunk_id: "chunk", project_id: "project" },
    ])
    expect(
      ["project", "memory_file", "memory_chunk"].map((table) => ({
        table,
        rows: queryAllFinalized(backup, `SELECT * FROM ${table}`),
      })),
    ).toEqual(originals)
    expect(migrateSchema(input)).toEqual({ from: 14, to: 14 })
    expect(queryAllFinalized(sqlite, "SELECT rowid,* FROM memory_fts")).toEqual(indexed)
  } finally {
    sqlite.close(true)
  }
})
