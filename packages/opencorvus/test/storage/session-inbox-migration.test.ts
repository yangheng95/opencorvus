import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { queryAllFinalized } from "@/storage/sqlite-statement"

test("version 18 upgrades to version 19 with append-only session inbox tables, immutable guards, deleted-session fence, and warm reopen", () => {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Migration verification requires the isolated repository preload")
  const directory = fs.mkdtempSync(path.join(root, "session-inbox-v19-migration-"))
  const databasePath = path.join(directory, "inbox.db")
  const sqlite = new SQLite(databasePath)
  const migrations = DATABASE_MIGRATIONS.filter(({ version }) => version <= 19)
  const v18 = migrations.find(({ version }) => version === 18)!
  const v19 = migrations.at(-1)!
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000")
    sqlite.exec(v18.ddl)
    sqlite.exec("PRAGMA user_version=18")

    sqlite.run("INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation) VALUES(?,?,?,?,?,?)", [
      "proj-inbox",
      directory,
      1,
      1,
      "[]",
      "550e8400-e29b-41d4-a716-446655440019",
    ])
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
      ["ses-active", "proj-inbox", "ses-active", directory, "Active Session", "0.1.64", "assistant", 1, 1],
    )
    sqlite.run(
      "INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated) VALUES(?,?,?,?,?,?,?,?,?)",
      ["ses-deleted", "proj-inbox", "ses-deleted", directory, "Deleted Session", "0.1.64", "assistant", 2, 2],
    )
    sqlite.run(
      `INSERT INTO protocol_event(id,aggregate_type,aggregate_id,project_id,seq,kind,type,source,emitted_at,payload)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["pev-del-1", "session", "ses-deleted", "proj-inbox", 1, "lifecycle", "session.deleted", "test", 5, "{}"],
    )

    const input = {
      sqlite,
      databasePath,
      migrations,
      currentDDL: v19.ddl,
      validate() {},
    }
    const receipt = migrateSchema(input)
    expect({ from: receipt.from, to: receipt.to, version: schemaVersion(sqlite) }).toEqual({
      from: 18,
      to: 19,
      version: 19,
    })

    // Verify both inbox tables and their columns exist.
    expect(
      queryAllFinalized<{ name: string }>(sqlite, "PRAGMA table_info(session_inbox_item)").map((col) => col.name),
    ).toEqual([
      "id",
      "session_id",
      "request_id",
      "source_kind",
      "author",
      "agent",
      "model",
      "parts",
      "metadata",
      "time_created",
    ])
    expect(
      queryAllFinalized<{ name: string }>(sqlite, "PRAGMA table_info(session_inbox_event)").map((col) => col.name),
    ).toEqual(["id", "session_id", "seq", "kind", "payload", "time_created"])

    // Verify append-only inserts succeed on active session and enforce unique request_id + seq + immutability.
    sqlite.run(
      `INSERT INTO session_inbox_item(id,session_id,request_id,source_kind,author,agent,model,parts,metadata,time_created)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ["inb-1", "ses-active", "req-1", "user", "user", "chat", null, JSON.stringify([{ type: "text", text: "first" }]), null, 10],
    )
    sqlite.run(
      `INSERT INTO session_inbox_event(id,session_id,seq,kind,payload,time_created)
       VALUES(?,?,?,?,?,?)`,
      ["ibe-1", "ses-active", 1, "enqueued", JSON.stringify({ itemID: "inb-1", lane: "next_turn" }), 10],
    )

    expect(() =>
      sqlite.run("UPDATE session_inbox_item SET author = 'other' WHERE id = 'inb-1'"),
    ).toThrow(/session_inbox_item: immutable submitted item/)

    expect(() =>
      sqlite.run("UPDATE session_inbox_event SET kind = 'removed' WHERE id = 'ibe-1'"),
    ).toThrow(/session_inbox_event: immutable inbox event/)

    expect(() =>
      sqlite.run(
        `INSERT INTO session_inbox_item(id,session_id,request_id,source_kind,author,agent,model,parts,metadata,time_created)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        ["inb-dup", "ses-active", "req-1", "user", "user", "chat", null, JSON.stringify([{ type: "text", text: "dup" }]), null, 11],
      ),
    ).toThrow(/UNIQUE constraint failed/)

    expect(() =>
      sqlite.run(
        `INSERT INTO session_inbox_event(id,session_id,seq,kind,payload,time_created)
         VALUES(?,?,?,?,?,?)`,
        ["ibe-dup-seq", "ses-active", 1, "removed", JSON.stringify({ itemID: "inb-1" }), 11],
      ),
    ).toThrow(/UNIQUE constraint failed/)

    expect(() =>
      sqlite.run(
        `INSERT INTO session_inbox_item(id,session_id,request_id,source_kind,author,agent,model,parts,metadata,time_created)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        ["inb-del", "ses-deleted", null, "user", "user", "chat", null, JSON.stringify([{ type: "text", text: "blocked" }]), null, 12],
      ),
    ).toThrow(/session_inbox_item: deleted Session rejects new items/)

    expect(() =>
      sqlite.run(
        `INSERT INTO session_inbox_event(id,session_id,seq,kind,payload,time_created)
         VALUES(?,?,?,?,?,?)`,
        ["ibe-del", "ses-deleted", 1, "enqueued", JSON.stringify({ itemID: "inb-del", lane: "next_turn" }), 12],
      ),
    ).toThrow(/session_inbox_event: deleted Session rejects new events/)

    // Pre-upgrade v18 backup is intact and warm reopen is idempotent.
    using backup = new SQLite(receipt.backupPath!, { readonly: true })
    expect(schemaVersion(backup)).toBe(18)
    expect(migrateSchema(input)).toEqual({ from: 19, to: 19 })
  } finally {
    sqlite.close(true)
  }
})
