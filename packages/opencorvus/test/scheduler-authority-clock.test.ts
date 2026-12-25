import { afterEach, expect, test } from "bun:test"
import { acquireControlLease } from "@/engine/control-lease"
import { Instance } from "@/project/instance"
import { EventService } from "@/scheduler/event-service"
import { acceptOccurrence } from "@/scheduler/event-acceptance"
import { claimFire, EventWakeOwnershipConflictError } from "@/scheduler/event-claims"
import { createEventSettlement } from "@/scheduler/event-settlement"
import { EventJobFireReceiptTable } from "@/scheduler/event.sql"
import { Database, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("a writer admitted after expiry fences the old owner and a successor settles the original occurrence", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const type = "test.scheduler.clock"
      await EventService.create({ name: "clock", projectId: Instance.project.id, eventType: type, prompt: "inspect" })
      const [fire] = acceptOccurrence({ type, occurrenceID: "clock:1", properties: {} }, () => {}).fires
      const { lease } = acquireControlLease({
        target: "event_fire",
        targetID: fire.id,
        ownerOccurrenceID: "before",
        now: Date.now(),
        leaseMilliseconds: 1500,
      })
      const settle = createEventSettlement(
        Log.create({ service: "clock" }),
        () => {},
        () => {},
      )
      const blocker = Bun.spawn(
        [
          process.execPath,
          "-e",
          `
      import { Database } from "bun:sqlite"
      const db = new Database(process.env.CLOCK_DB)
      db.exec("BEGIN IMMEDIATE")
      console.log("locked")
      await Bun.sleep(Math.max(0, Number(process.env.RELEASE_AT) - Date.now()))
      db.exec("COMMIT")
      db.close()
    `,
        ],
        {
          env: { ...process.env, CLOCK_DB: Database.Path(), RELEASE_AT: String(lease.expires_at + 200) },
          stdout: "pipe",
        },
      )
      const ready = await blocker.stdout.getReader().read()
      expect(new TextDecoder().decode(ready.value).trim()).toBe("locked")
      expect(Date.now()).toBeLessThan(lease.expires_at)
      expect(() => settle.settleSuccess(fire, undefined, "before", fire.target_session_id, "old")).toThrow(
        EventWakeOwnershipConflictError,
      )
      expect(await blocker.exited).toBe(0)
      settle.scheduleRetry(fire, "before", new Error("stale"))
      settle.settleDisposition(fire, "before", "target_deleted", null)
      const successor = claimFire(fire.id, "after")!
      expect(successor).toMatchObject({ id: fire.id, attempt: 2 })
      settle.settleSuccess(successor, undefined, "after", fire.target_session_id, "new")
      const rows = Database.use((db) =>
        db.select().from(EventJobFireReceiptTable).where(eq(EventJobFireReceiptTable.fire_id, fire.id)).all(),
      )
      expect(rows.map((row) => [row.outcome, row.message_id])).toEqual([["succeeded", "new"]])
      expect(rows[0].time_created).toBeGreaterThan(lease.expires_at)
    },
  })
}, 30_000)
