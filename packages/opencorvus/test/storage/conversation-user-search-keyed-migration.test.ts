import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"
import { memoryExcerptMarkers, memoryIndexTextV1, memorySourceExcerpt } from "@/memory/search-text"
import { sanitizeConversationSearchText } from "@/memory/sanitize-text"

test("version 17 upgrades to version 18 via paged backfill with part.rowid keys, NUL safety, live Project scoping, and keyed deletes", () => {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Migration verification requires the isolated repository preload")
  const directory = fs.mkdtempSync(path.join(root, "conversation-search-v18-migration-"))
  const databasePath = path.join(directory, "history.db")
  const sqlite = new SQLite(databasePath)
  const migrations = DATABASE_MIGRATIONS.filter(({ version }) => version <= 18)
  const v17 = migrations.find(({ version }) => version === 17)!
  const v18 = migrations.at(-1)!
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
    sqlite.exec(v17.ddl)
    sqlite.exec("PRAGMA user_version=17")

    sqlite.run("INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation) VALUES(?,?,?,?,?,?)", [
      "proj-canonical",
      directory,
      1,
      1,
      "[]",
      "550e8400-e29b-41d4-a716-446655440001",
    ])
    for (const [id, kind, title] of [
      ["ses-converged", "assistant", "已收敛会话"],
      ["ses-batch", "assistant", "批量流式回填会话"],
      ["ses-survivor", "assistant", "幸存会话"],
      ["ses-system", "system", "System helper"],
    ] as const) {
      sqlite.run(
        "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
        [id, "proj-canonical", id, directory, title, "0.1.64", kind, 1, 1],
      )
    }

    const baseUser = {
      role: "user",
      author: "user",
      agent: "chat",
      model: { providerID: "test", modelID: "mock" },
      time: { created: 10 },
    }
    const nulText = "嵌入式空字节前缀\u0000nul_migration_token_suffix"
    const convergedText = "收敛项目保留证据 converged_v18_anchor"
    const survivorText = "独立幸存证据 survivor_v18_anchor"

    sqlite.exec("BEGIN")
    sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "msg-converged",
      "ses-converged",
      10,
      10,
      JSON.stringify(baseUser),
    ])
    sqlite.run("INSERT INTO part(id,message_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "prt-converged",
      "msg-converged",
      10,
      10,
      JSON.stringify({ type: "text", text: convergedText }),
    ])
    // Seed a stale v17 FTS5 row referencing an old duplicate Project ID to mirror ProjectIdentityConvergence.
    sqlite.run("INSERT INTO conversation_user_fts(content,part_id,message_id,project_id) VALUES(?,?,?,?)", [
      memoryIndexTextV1(convergedText),
      "prt-converged",
      "msg-converged",
      "proj-duplicate-old",
    ])

    sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "msg-nul",
      "ses-converged",
      11,
      11,
      JSON.stringify({ ...baseUser, time: { created: 11 } }),
    ])
    sqlite.run("INSERT INTO part(id,message_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "prt-nul",
      "msg-nul",
      11,
      11,
      JSON.stringify({ type: "text", text: nulText }),
    ])

    sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "msg-survivor",
      "ses-survivor",
      12,
      12,
      JSON.stringify({ ...baseUser, time: { created: 12 } }),
    ])
    sqlite.run("INSERT INTO part(id,message_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "prt-survivor",
      "msg-survivor",
      12,
      12,
      JSON.stringify({ type: "text", text: survivorText }),
    ])

    sqlite.run("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "msg-sys",
      "ses-system",
      13,
      13,
      JSON.stringify({ ...baseUser, time: { created: 13 } }),
    ])
    sqlite.run("INSERT INTO part(id,message_id,time_created,time_updated,data) VALUES(?,?,?,?,?)", [
      "prt-sys",
      "msg-sys",
      13,
      13,
      JSON.stringify({ type: "text", text: "system_should_stay_unindexed" }),
    ])

    // Insert 520 eligible Parts (> 500 batch boundary) to prove multi-batch keyset pagination.
    const insMsg = sqlite.query("INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)")
    const insPart = sqlite.query("INSERT INTO part(id,message_id,time_created,time_updated,data) VALUES(?,?,?,?,?)")
    const batchCount = 520
    try {
      for (let i = 1; i <= batchCount; i++) {
        const ts = 100 + i
        const mid = `msg-batch-${String(i).padStart(4, "0")}`
        const pid = `prt-batch-${String(i).padStart(4, "0")}`
        insMsg.run(mid, "ses-batch", ts, ts, JSON.stringify({ ...baseUser, time: { created: ts } }))
        insPart.run(pid, mid, ts, ts, JSON.stringify({ type: "text", text: `批量流式回填第 ${i} 条 paged_item_${i}` }))
      }
    } finally {
      insMsg.finalize()
      insPart.finalize()
    }
    sqlite.exec("COMMIT")

    const canonicalTables = ["project", "session", "message", "part"]
    const snapshot = (db: SQLite) =>
      canonicalTables.map((table) => ({ table, rows: queryAllFinalized(db, `SELECT * FROM ${table}`) }))
    const originals = snapshot(sqlite)

    const input = { sqlite, databasePath, migrations, currentDDL: v18.ddl, validate() {} }
    const receipt = migrateSchema(input)
    expect({ from: receipt.from, to: receipt.to, version: schemaVersion(sqlite) }).toEqual({
      from: 17,
      to: 18,
      version: 18,
    })
    expect(snapshot(sqlite)).toEqual(originals)

    // Verify new schema drops stale project_id column.
    expect(
      queryAllFinalized<{ name: string }>(sqlite, "PRAGMA table_info(conversation_user_fts)").map((col) => col.name),
    ).toEqual(["content", "part_id", "message_id"])

    // Total indexed rows = prt-converged + prt-nul + prt-survivor + 520 batch rows = 523 (prt-sys excluded).
    expect(queryAllFinalized<{ count: number }>(sqlite, "SELECT count(*) AS count FROM conversation_user_fts")).toEqual(
      [{ count: batchCount + 3 }],
    )

    // Every FTS rowid matches its canonical part.rowid exactly.
    expect(
      queryAllFinalized<{ mismatches: number }>(
        sqlite,
        `SELECT count(*) AS mismatches
         FROM conversation_user_fts f
         LEFT JOIN part p ON p.rowid = f.rowid AND p.id = f.part_id
         WHERE p.id IS NULL`,
      ),
    ).toEqual([{ mismatches: 0 }])

    // Verify last item past the 500-row batch boundary is indexed and searchable.
    expect(
      queryAllFinalized<{ part_id: string }>(
        sqlite,
        `SELECT part_id FROM conversation_user_fts WHERE conversation_user_fts MATCH '"paged_item_520"'`,
      ),
    ).toEqual([{ part_id: "prt-batch-0520" }])

    // Verify embedded NUL text highlights cleanly and maps back via memorySourceExcerpt without error.
    const markers = memoryExcerptMarkers()
    const nulStmt = sqlite.query<{ part_id: string; highlighted: string }, [string, string]>(
      `SELECT part_id, highlight(conversation_user_fts, 0, ?, ?) AS highlighted
       FROM conversation_user_fts
       WHERE conversation_user_fts MATCH '"nul_migration_token_suffix"'`,
    )
    let nulHit: Array<{ part_id: string; highlighted: string }>
    try {
      nulHit = nulStmt.all(markers.start, markers.end)
    } finally {
      nulStmt.finalize()
    }
    expect(nulHit.map((row) => row.part_id)).toEqual(["prt-nul"])
    const excerpt = memorySourceExcerpt(sanitizeConversationSearchText(nulText), nulHit[0]!.highlighted, markers)
    expect(excerpt).toContain("nul_migration_token_suffix")

    // Verify readable pre-upgrade v17 backup and warm idempotent reopen.
    using backup = new SQLite(receipt.backupPath!, { readonly: true })
    expect(schemaVersion(backup)).toBe(17)
    expect(snapshot(backup)).toEqual(originals)
    expect(migrateSchema(input)).toEqual({ from: 18, to: 18 })

    // Deleting ses-converged and ses-batch removes only their rows via OLD.rowid trigger, preserving ses-survivor.
    sqlite.run("DELETE FROM session WHERE id IN (?, ?)", ["ses-converged", "ses-batch"])
    expect(
      queryAllFinalized<{ part_id: string; message_id: string }>(
        sqlite,
        "SELECT part_id, message_id FROM conversation_user_fts ORDER BY rowid",
      ),
    ).toEqual([{ part_id: "prt-survivor", message_id: "msg-survivor" }])
  } finally {
    sqlite.close(true)
  }
})
