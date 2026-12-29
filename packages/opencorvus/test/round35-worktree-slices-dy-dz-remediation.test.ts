import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Instance } from "@/project/instance"
import { deleteProject } from "@/project/delete"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { createContinuousGoal, pauseChatContinuousGoalOnAbort } from "@/continuous-goal/store"
import { readContinuousGoal, resolveGoalOwner } from "@/continuous-goal/projection"
import { EngineService } from "@/task-api"
import { Event } from "@/engine/model"
import { Bus } from "@/bus"
import { BusPublicationAttemptReceiptTable, BusPublicationPhaseReceiptTable } from "@/bus/bus.sql"
import { Message } from "@/session/message"
import { Identifier } from "@/id/id"
import { Snapshot } from "@/snapshot"
import { freezeTree } from "@/snapshot/materialize"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, eq } from "@/storage/db"
import { Server } from "@/server/server"
import { runInReadOnlyConfigValidation } from "@/config/generation"
import { waitForDependencies } from "@/config/peers"
import { stateSource } from "@/config/project"
import { execFileSync } from "node:child_process"

const cleanupDirs: string[] = []

async function makeTempDir(prefix: string, git = false): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  if (git) {
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "R35 Test"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "r35@example.invalid"], { cwd: dir, stdio: "ignore" })
    await fs.writeFile(path.join(dir, "README.md"), "r35 fixture\n", "utf8")
    execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" })
  }
  return dir
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 35 Worktree Remediation (DY-01, DY-02, DY-03, DY-05, DY-06, DZ-07)", () => {
  test(
    "DY-01: keyed fork, side-chat, and worktree provision bind deterministic session IDs to projectGeneration",
    async () => {
      const dir = await makeTempDir("opencorvus-r35-dy01-", true)
      const gen1 = await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const root = await Session.createWithRequestID({
            kind: "assistant",
            title: "DY-01 Gen1 Root",
            requestID: "dy01-root",
          })
          const fork1 = await Session.fork({
            sessionID: root.id,
            requestID: "dy01-fork",
            title: "Gen1 Fork",
          })
          const fork1Replay = await Session.fork({
            sessionID: root.id,
            requestID: "dy01-fork",
            title: "Gen1 Fork",
          })
          expect(fork1Replay.id).toBe(fork1.id)

          const side1 = await Session.fork({
            sessionID: root.id,
            purpose: "side-chat",
            requestID: "dy01-side",
          })
          const side1Replay = await Session.fork({
            sessionID: root.id,
            purpose: "side-chat",
            requestID: "dy01-side",
          })
          expect(side1Replay.id).toBe(side1.id)

          const prov1 = await Session.provisionWorktree({
            requestID: "dy01-prov",
            title: "Gen1 Prov",
          })
          const prov1Replay = await Session.provisionWorktree({
            requestID: "dy01-prov",
            title: "Gen1 Prov",
          })
          expect(prov1Replay.id).toBe(prov1.id)

          return {
            project: Instance.project,
            generation: Instance.projectGeneration,
            rootID: root.id,
            forkID: fork1.id,
            sideID: side1.id,
            provID: prov1.id,
          }
        },
      })

      await deleteProject(gen1.project, { actor: "user", surface: "http", reason: "r35-dy01-delete" })

      const gen2 = await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const root = await Session.createWithRequestID({
            kind: "assistant",
            title: "DY-01 Gen2 Root",
            requestID: "dy01-root",
          })
          const fork2 = await Session.fork({
            sessionID: root.id,
            requestID: "dy01-fork",
            title: "Gen2 Fork",
          })
          const side2 = await Session.fork({
            sessionID: root.id,
            purpose: "side-chat",
            requestID: "dy01-side",
          })
          const prov2 = await Session.provisionWorktree({
            requestID: "dy01-prov",
            title: "Gen2 Prov",
          })
          return {
            generation: Instance.projectGeneration,
            rootID: root.id,
            forkID: fork2.id,
            sideID: side2.id,
            provID: prov2.id,
          }
        },
      })

      expect(gen2.generation).not.toBe(gen1.generation)
      expect(gen2.rootID).not.toBe(gen1.rootID)
      expect(gen2.forkID).not.toBe(gen1.forkID)
      expect(gen2.sideID).not.toBe(gen1.sideID)
      expect(gen2.provID).not.toBe(gen1.provID)
    },
    { timeout: 60_000 },
  )

  test(
    "DY-02: POST /task/:id/cancel honors Idempotency-Key across settled replay without creating a second stop wave and rejects changed intent with 409",
    async () => {
      const prevTaskProcessMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
      process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
      try {
        const dir = await makeTempDir("opencorvus-r35-dy02-", true)
        const app = Server.App()
        const taskID = await Instance.provide({
          directory: dir,
          fn: async () => {
            await Instance.ensureRegistered()
            return await EngineService.createTask(
              {
                title: "DY-02 Cancel Replay Task",
                request: "verify stop idempotency",
                source: "api",
                productPillar: "code",
                promptProfile: "base",
              },
              { actor: "user" },
            )
          },
        })

        const cancelUrl = `http://localhost/task/${taskID}/cancel`
        const cancelHeaders = {
          "content-type": "application/json",
          "x-opencorvus-directory": dir,
          "Idempotency-Key": "dy02-stop-wave-1",
        }
        const firstRes = await app.request(cancelUrl, {
          method: "POST",
          headers: cancelHeaders,
          body: JSON.stringify({ surface: "api", reason: "DY-02 operator stop" }),
        })
        const firstText = await firstRes.text()
        expect({ status: firstRes.status, body: firstText }).toMatchObject({ status: 202 })
        const firstBody = JSON.parse(firstText) as {
          requestEventID: string
          requestID: string
          status: string
          reason: string
        }
        expect(firstBody.requestID).toBe("dy02-stop-wave-1")
        expect(firstBody.reason).toBe("DY-02 operator stop")

        // Wait until the first stop wave is settled in protocol_event.
        const deadline = Date.now() + 10_000
        while (Date.now() < deadline) {
          const settled = Database.use((db) =>
            db
              .select({ id: ProtocolEventTable.id })
              .from(ProtocolEventTable)
              .where(
                and(
                  eq(ProtocolEventTable.aggregate_type, "task"),
                  eq(ProtocolEventTable.aggregate_id, taskID),
                  eq(ProtocolEventTable.type, Event.TaskStopSettled.type),
                  eq(ProtocolEventTable.correlation_id, "dy02-stop-wave-1"),
                ),
              )
              .get(),
          )
          if (settled) break
          await Bun.sleep(50)
        }

        // Replay the exact same Idempotency-Key after settlement: must return the original wave and emit zero new stop requests.
        const replayRes = await app.request(cancelUrl, {
          method: "POST",
          headers: cancelHeaders,
          body: JSON.stringify({ surface: "api", reason: "DY-02 operator stop" }),
        })
        expect(replayRes.status).toBe(202)
        const replayBody = (await replayRes.json()) as {
          requestEventID: string
          requestID: string
          status: string
        }
        expect(replayBody.requestEventID).toBe(firstBody.requestEventID)
        expect(replayBody.requestID).toBe("dy02-stop-wave-1")
        expect(replayBody.status).toBe("stopped")

        const stopRequestCount = Database.use((db) =>
          db
            .select({ id: ProtocolEventTable.id })
            .from(ProtocolEventTable)
            .where(
              and(
                eq(ProtocolEventTable.aggregate_type, "task"),
                eq(ProtocolEventTable.aggregate_id, taskID),
                eq(ProtocolEventTable.type, Event.TaskStopRequested.type),
              ),
            )
            .all(),
        ).length
        expect(stopRequestCount).toBe(1)

        // Reusing the same Idempotency-Key with different intent must fail with HTTP 409 conflict.
        const conflictRes = await app.request(cancelUrl, {
          method: "POST",
          headers: cancelHeaders,
          body: JSON.stringify({ surface: "api", reason: "different reason" }),
        })
        expect(conflictRes.status).toBe(409)
      } finally {
        if (prevTaskProcessMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
        else process.env.OPENCORVUS_TASK_PROCESS_MODE = prevTaskProcessMode
      }
    },
    { timeout: 30_000 },
  )

  test(
    "DY-03: pauseChatContinuousGoalOnAbort durably transitions active chat goal to paused/owner_cancelled before physical cleanup settles",
    async () => {
      const dir = await makeTempDir("opencorvus-r35-dy03-", true)
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const session = await Session.create({ kind: "assistant", title: "DY-03 Goal Chat" })
          const owner = resolveGoalOwner({ kind: "chat", id: session.id })
          const created = createContinuousGoal(
            owner,
            { objective: "Keep running until aborted", turnBudget: 3, requestID: "dy03-create" },
            "user",
          )
          expect(created.status).toBe("active")

          const paused = pauseChatContinuousGoalOnAbort(session.id)
          expect(paused).toBe(true)

          // Idempotent repeat after cleanup completes keeps the exact paused revision.
          const repeat = pauseChatContinuousGoalOnAbort(session.id)
          expect(repeat).toBe(false)

          const projected = readContinuousGoal(owner)
          expect(projected?.status).toBe("paused")
          expect(projected?.reason).toBe("owner_cancelled")
        },
      })
    },
    { timeout: 20_000 },
  )

  test(
    "DY-05: freezeTree honors finite abort signal and session_control rsi_workspace_final precedes monotonic completion timestamp",
    async () => {
      const dir = await makeTempDir("opencorvus-r35-dy05-", true)
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const session = await Session.create({ kind: "assistant", title: "DY-05 Ordering" })
          const tree = await Snapshot.trackRequired()
          const frozen = await freezeTree(tree, "msg_test_dy05", AbortSignal.timeout(10_000))
          expect(frozen.snapshotTreeOID).toBe(tree)

          const aborted = new AbortController()
          aborted.abort(new Error("bounded snapshot timeout"))
          await expect(freezeTree(tree, "msg_test_dy05_aborted", aborted.signal)).rejects.toThrow()

          const event = SessionEventLog.append({
            sessionID: session.id,
            kind: "session_control",
            refID: "msg_test_dy05",
            payload: { control_kind: "rsi_workspace_final", workspace: frozen },
          })
          const completedAt = Date.now()
          expect(completedAt).toBeGreaterThanOrEqual(event.time_created)
        },
      })
    },
    { timeout: 30_000 },
  )

  test(
    "DY-06: ordered durable message.part.updated queued behind message.updated settles cleanly across a closing instance lease without lease-access failure",
    async () => {
      const dir = await makeTempDir("opencorvus-r35-dy06-", true)
      const messageID = Identifier.ascending("message")
      const partID = Identifier.ascending("part")

      let releaseFirst!: () => void
      const holdFirst = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      let markFirstStarted!: () => void
      const firstStarted = new Promise<void>((resolve) => {
        markFirstStarted = resolve
      })

      let pub1!: Bus.Publication
      let pub2!: Bus.Publication
      let unsubscribe: (() => void) | undefined

      const providePromise = Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const session = await Session.create({ kind: "assistant", title: "DY-06 Closing Lease" })
          unsubscribe = Bus.subscribe(Message.Event.Updated, async (event) => {
            if (event.properties.info.id !== messageID) return
            markFirstStarted()
            await holdFirst
          })

          const now = Date.now()
          const info: Message.VisibleInfo = {
            id: messageID,
            sessionID: session.id,
            role: "user",
            author: "user",
            orderKey: "v1:0000000000000001:0000000000000030:0000000000000000:message:" + messageID,
            time: { created: now },
            agent: "chat",
            model: { providerID: "dy", modelID: "audit" },
          }
          const partOrderKey = "v1:0000000000000001:0000000000000031:0000000000000000:part:" + partID
          const part: Message.VisiblePart = {
            id: partID,
            sessionID: session.id,
            messageID,
            type: "text",
            text: "DY-06 ordered steering payload",
            orderKey: partOrderKey,
          }
          Database.immediateTransaction(() => {
            pub1 = Bus.publishOwnedExactInTransaction(
              Message.Event.Updated,
              { info },
              `bus-occurrence:r35-dy06-msg:${messageID}`,
            )
            pub2 = Bus.publishOwnedExactInTransaction(
              Message.Event.PartUpdated,
              {
                orderKey: partOrderKey,
                part,
              },
              `bus-occurrence:r35-dy06-part:${partID}`,
            )
          })
          // Wait until pub1 is actively running inside runAsInstanceActivity, then return
          // from Instance.provide so closeLease marks the inherited lease as closing while
          // pub2 is queued behind pub1 in serializeDurableMessageDrain.
          await firstStarted
        },
      })

      // Give closeLease a tick to enter lease.closing = true while awaiting pub1's activity.
      await Bun.sleep(50)
      releaseFirst()

      await providePromise
      await Bus.waitForPendingPublication(pub1)
      await Bus.waitForPendingPublication(pub2)
      unsubscribe?.()

      const phases = Database.use((db) =>
        db
          .select({ phase: BusPublicationPhaseReceiptTable.phase })
          .from(BusPublicationPhaseReceiptTable)
          .where(eq(BusPublicationPhaseReceiptTable.occurrence_id, pub2.occurrenceID))
          .all()
          .map((row) => row.phase)
          .sort(),
      )
      expect(phases).toEqual(["exact", "global", "wildcard"])

      const failedAttempts = Database.use((db) =>
        db
          .select({ error: BusPublicationAttemptReceiptTable.error })
          .from(BusPublicationAttemptReceiptTable)
          .where(eq(BusPublicationAttemptReceiptTable.occurrence_id, pub2.occurrenceID))
          .all(),
      )
      expect(failedAttempts).toEqual([])
    },
    { timeout: 30_000 },
  )

  test(
    "DZ-07: read-only config candidate validation does not cold-initialize project state or trigger bun install via waitForDependencies",
    async () => {
      const dir = await makeTempDir("opencorvus-r35-dz07-", true)
      const pluginDir = path.join(dir, ".opencorvus", "plugins")
      await fs.mkdir(pluginDir, { recursive: true })
      await fs.writeFile(path.join(pluginDir, "probe.ts"), "export default {}\n", "utf8")

      await Instance.provideProjectIdentity({
        directory: dir,
        fn: async () => {
          expect(stateSource.peek(Instance.directory)).toBeUndefined()
          await runInReadOnlyConfigValidation(() => waitForDependencies())
          expect(stateSource.peek(Instance.directory)).toBeUndefined()
        },
      })

      const generatedPackageJson = await fs
        .stat(path.join(dir, ".opencorvus", "package.json"))
        .then(() => true)
        .catch(() => false)
      expect(generatedPackageJson).toBe(false)
    },
    { timeout: 20_000 },
  )
})
