import { test, expect } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import path from "node:path"
import fs from "node:fs"
import { memoryDirectory } from "../fixture/memory"
import { DATABASE_MIGRATIONS } from "@/storage/migrations"
import { SCHEMA_DDL } from "@/storage/ddl"
import { DATABASE_APPLICATION_ID, migrateSchema, schemaVersion } from "@/storage/schema-migration"
import { startCheckpoint } from "@/storage/checkpoint-worker"

test("v19 upgrade keeps user history, active work and cursors while retiring old completed projections in batches", async () => {
  await using directory = await memoryDirectory()
  const file = path.join(directory.path, "retention.db")
  const db = new SQLite(file, { create: true })
  try {
    db.exec("PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN")
    for (const migration of DATABASE_MIGRATIONS.slice(0, 19)) db.exec(migration.ddl ?? migration.sql!)
    db.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}; PRAGMA user_version=19;
      INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
        VALUES ('p','/project',1,1,'[]','5e570747-cdb9-4b3a-8c07-c5ac6089bf42');
      INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
        VALUES ('s','p','chat','/project','User history','1','assistant',1,1);
      INSERT INTO message(id,session_id,time_created,time_updated,data)
        VALUES ('u','s',2,2,'{"role":"user","time":{"created":2},"author":"user","agent":"chat"}'),
               ('a','s',3,3,'{"role":"assistant","parentID":"u","time":{"created":3},"author":"chat","agent":"chat"}');
      INSERT INTO part(id,message_id,time_created,time_updated,data)
        VALUES ('text','u',3,3,'{"type":"text","text":"Original question"}');
      INSERT INTO tool_part_request(id,message_id,data,time_created)
        VALUES ('request','a','{"type":"tool-request","tool":"measure","callID":"call","time":{"start":4},"input":{}}',4);
      INSERT INTO tool_part_progress(id,request_part_id,title,time_created)
        VALUES ('progress','request','Working',5);
      INSERT INTO tool_part_outcome(id,request_part_id,data,time_created)
        VALUES ('result','request','{"outcome":"completed","title":"Done","metadata":{},"time":{"end":6},"output":"Original result"}',6);
      INSERT INTO session_event(session_id,seq,kind,ref_id,time_created,payload)
        VALUES ('s',1,'assistant_turn','answer',10,'{"completed_at":10}');`)
    const old = 1_000
    const now = Date.now()
    const names = ["pending", "active", "failed", "recent", "business", "cause", "custom", "fire", "tip"]
    const retained: string[] = []
    function source(kind: string) {
      const id = kind === "custom" ? "caller-supplied" : "bus-occurrence:" + crypto.randomUUID()
      if (kind !== "expired") retained.push(id)
      const time = kind === "recent" ? now : old
      db.run("INSERT INTO bus_publication_outbox VALUES(?, 'p', '/project', ?, ?, ?, ?)", [
        id, kind === "business" ? "question.asked" : "message.part.updated",
        JSON.stringify({ part: { sessionID: "s", text: kind === "expired" ? "x".repeat(32 * 1024) : kind } }),
        kind === "cause" ? '{"source":"channel","occurrenceID":"accepted"}' : null, time,
      ])
      db.run("INSERT INTO bus_publication_owner VALUES(?, '5e570747-cdb9-4b3a-8c07-c5ac6089bf42', ?)", [id, time])
      db.run("INSERT INTO event_occurrence(id,bus_outbox_id,time_created) VALUES(?,?,?)", [id,id,time])
      if (kind === "fire") {
        db.exec(`INSERT INTO event_job(id,definition_id,revision,project_id,session_id,name,event_type,prompt,time_created)
          VALUES('job','definition',1,'p','s','Subscription','message.*','Observe',1)`)
        db.run(`INSERT INTO event_job_fire(id,definition_id,queue_position,event_job_revision_id,event_occurrence_id,project_generation,time_created)
          VALUES('fire','definition',1,'job',?,'5e570747-cdb9-4b3a-8c07-c5ac6089bf42',2)`, [id])
      }
      for (const phase of kind === "pending" ? ["exact"] : ["exact","wildcard","global"]) {
        db.run("INSERT INTO bus_publication_phase_receipt VALUES(?,?,?,?)", [crypto.randomUUID(),id,phase,time])
      }
      db.run("INSERT INTO bus_publication_delivery VALUES(?, 'exact','runtime:alpha:1',NULL,?)", [id,time])
      db.run("INSERT INTO bus_publication_delivery_receipt VALUES(?,?,'exact','runtime:alpha:1',?,?,NULL,?)", [
        crypto.randomUUID(),id,kind === "failed" ? "failed" : "succeeded",kind === "failed" ? "attempt" : null,time,
      ])
      const end = kind === "active" ? now + 3600_000 : time + 1
      db.run("INSERT INTO engine_control_activation_lease VALUES(?,'bus_delivery',?,'bus:alpha',?,?)",
        [id, [id,"exact","runtime:alpha:1"].join("\0"), time, end])
      db.run("INSERT INTO engine_control_activation_lease_grant(lease_id,ordinal,expires_at,time_created) VALUES(?,1,?,?)",
        [id,end,time])
    }
    for (let i = 0; i < 128; i++) source("expired")
    for (const name of names) source(name)
    db.exec("COMMIT")
    const read = (connection: SQLite) => connection.query("SELECT session_id,ref_id,payload FROM session_event").all()
    const user = [{ session_id: "s", ref_id: "answer", payload: '{"completed_at":10}' }]
    const upgrade = () => migrateSchema({ sqlite: db, databasePath: file, migrations: DATABASE_MIGRATIONS,
      applicationId: DATABASE_APPLICATION_ID, currentDDL: SCHEMA_DDL, validate: () => {} })
    const receipt = upgrade()
    const currentVersion = DATABASE_MIGRATIONS.at(-1)!.version
    expect(receipt).toMatchObject({ from: 19, to: currentVersion, action: "migrated" })
    const backup = new SQLite(receipt.backupPath!, { readonly: true })
    try {
      expect(schemaVersion(backup)).toBe(19)
      expect(read(backup)).toEqual(user)
      expect(backup.query("SELECT count(*) n FROM bus_publication_outbox").get()).toEqual({ n: 137 })
    } finally { backup.close() }
    expect(upgrade()).toMatchObject({ from: currentVersion, to: currentVersion, action: "validated" })
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    const before = fs.statSync(file).size
    const beforeTip = db.query("SELECT max(rowid) AS tip FROM bus_publication_outbox").get()
    let cursor = 0
    const retired: number[] = []
    for (let run = 0; run < 18; run++) {
      const { maintenance } = await startCheckpoint(file, cursor).exited
      if (!maintenance) throw new Error("Expected real maintenance receipt")
      cursor = maintenance.after
      retired.push(maintenance.retired)
      if (cursor === 0 && maintenance.free === 0) break
    }
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    const after = fs.statSync(file).size
    console.log("retention", JSON.stringify({ before, after, retired }))
    expect(retired.slice(0, 2)).toEqual([64, 64])
    expect(after).toBeLessThan(before - 3 * 1024 * 1024)
    expect(read(db)).toEqual(user)
    expect(db.query(`SELECT json_extract(p.data,'$.text') input, r.title progress, json_extract(t.data,'$.output') output
      FROM message m JOIN part p ON m.id=p.message_id
      JOIN message a ON json_extract(a.data,'$.parentID')=m.id
      JOIN tool_part_request q ON q.message_id=a.id
      JOIN tool_part_progress r ON r.request_part_id=q.id
      JOIN tool_part_outcome t ON t.request_part_id=q.id`).all())
      .toEqual([{ input: "Original question", progress: "Working", output: "Original result" }])
    expect(db.query("SELECT id,event_occurrence_id FROM event_job_fire").get())
      .toEqual({ id: "fire", event_occurrence_id: retained[names.indexOf("fire")] })
    expect(db.query("SELECT max(rowid) AS tip FROM bus_publication_outbox").get()).toEqual(beforeTip)
    for (const [table, column] of [
      ["bus_publication_outbox","occurrence_id"], ["bus_publication_owner","occurrence_id"],
      ["bus_publication_delivery","occurrence_id"], ["bus_publication_delivery_receipt","occurrence_id"],
      ["bus_publication_phase_receipt","occurrence_id"], ["event_occurrence","id"],
      ["engine_control_activation_lease","id"], ["engine_control_activation_lease_grant","lease_id"],
    ]) {
      expect(db.query(`SELECT DISTINCT ${column} AS id FROM ${table} ORDER BY id`).all())
        .toEqual(retained.toSorted().map(id => ({ id })))
    }
    expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" })
  } finally { db.close() }
}, 90_000)
