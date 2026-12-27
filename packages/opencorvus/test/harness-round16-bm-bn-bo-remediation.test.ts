import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "@/project/instance"
import { enqueueTaskRetention } from "@/task-api/retention-lane"
import { Memory } from "@/memory"
import { SupervisedStdioClientTransport } from "@/mcp/stdio-transport"
import { Vcs } from "@/project/vcs"
import { WorkLedgerRoutes } from "@/server/routes/work-ledger"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { importSessionFromFile, ImportProjectDirectoryMismatchError } from "@/cli/cmd/import"
import { canonicalForkSearchPattern } from "@/session/fork-search"
import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"
import { ArtifactSpace } from "@/artifact-space"
import { Database } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { SESSION_SNAPSHOT_SCHEMA_VERSION } from "@/session/snapshot-transfer"
import { MessageTable } from "@/session/session.sql"
import { ProtocolStore } from "@/protocol/store"
import {
  acceptTaskRootIngressInTransaction,
  acquireTaskRootIngressLease,
  isTaskRootActivationConsumedByOwnReplyInTransaction,
} from "@/engine/task-root-fact-store"

describe("Round 16 Phase A — Slices BM/BN/BO positive remediation contracts", () => {
  test("BM-01: rejected Task retention operation propagates typed error without unhandled rejection and allows follow-up", async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", onUnhandled)
    try {
      await expect(
        enqueueTaskRetention("prj_r16_bm01", "tsk_r16_bm01", async () => {
          throw new Error("ArchiveTargetChangedError: expected 100, actual 101")
        }),
      ).rejects.toThrow("ArchiveTargetChangedError")
      await new Promise((r) => setTimeout(r, 40))
      const followup = await enqueueTaskRetention("prj_r16_bm01", "tsk_r16_bm01", async () => "deleted")
      expect(followup).toBe("deleted")
      expect(unhandled.length).toBe(0)
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("BM-02: Memory.search handles punctuated terms against indexed project memory cleanly", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const projectId = Instance.project.id
        Memory.writeFile({
          projectId,
          key: "bm02-note",
          kind: "note",
          source: "user",
          title: "DISPATCH-BM notes.txt 修复。",
          content: "Verified DISPATCH-BM with notes.txt and Chinese punctuation 修复。",
        })
        const hyphenHits = Memory.search({ projectId, query: "DISPATCH-BM" })
        expect(hyphenHits.length).toBeGreaterThanOrEqual(1)
        const dotHits = Memory.search({ projectId, query: "notes.txt" })
        expect(dotHits.length).toBeGreaterThanOrEqual(1)
        const cjkHits = Memory.search({ projectId, query: "修复。" })
        expect(cjkHits.length).toBeGreaterThanOrEqual(1)
      },
    })
  })

  test("BM-03: isTaskRootActivationConsumedByOwnReplyInTransaction detects own settled reply vs active/released lease", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const now = Date.now()
        const session = await Session.create({ kind: "root", title: "BM-03 root" })
        const taskID = Identifier.ascending("task")
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        Database.transaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: session.id,
              source: "test",
              product_pillar: "code",
              title: "BM-03 test",
              request: "BM-03",
              time_created: now,
            })
            .run()
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "task.execution.opened",
            aggregate: "task",
            aggregate_id: taskID,
            task_id: taskID,
            session_id: session.id,
            source: "test",
            emitted_at: now,
            payload: { execution_epoch: 1 },
          })
        })
        const ingress = Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "r16-bm03-source",
            inlinePayload: { command: "continue" },
            semanticTurnLimit: 3,
            activationLimit: 2,
            now: now + 1,
          }),
        )
        const lease = acquireTaskRootIngressLease({
          ingressID: ingress.id,
          ownerOccurrenceID: "occ_r16_bm03",
          now: now + 2,
          leaseMilliseconds: 60_000,
          assertControlOwnerInTransaction: () => undefined,
        })
        expect(lease.acquired).toBe(true)
        if (!lease.acquired) throw new Error("Expected task-root lease")
        const ingressID = ingress.id
        const activationID = lease.activationID
        Database.transaction((db) => {
          db.insert(MessageTable)
            .values([
              {
                id: userID,
                session_id: session.id,
                time_created: now + 3,
                time_updated: now + 3,
                data: {
                  id: userID,
                  sessionID: session.id,
                  role: "user",
                  author: "user",
                  agent: "orchestrator",
                  model: { providerID: "test", modelID: "test" },
                  time: { created: now + 3 },
                } as any,
              },
              {
                id: assistantID,
                session_id: session.id,
                time_created: now + 4,
                time_updated: now + 4,
                data: {
                  id: assistantID,
                  sessionID: session.id,
                  role: "assistant",
                  parentID: userID,
                  activationID,
                  finish: "stop",
                  modelID: "test",
                  providerID: "test",
                  mode: "orchestrator",
                  agent: "orchestrator",
                  path: { cwd: tmp.path, root: tmp.path },
                  cost: 0,
                  tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
                  time: { created: now + 4, completed: now + 5 },
                } as any,
              },
            ])
            .run()
        })

        const consumed = Database.use((db) =>
          isTaskRootActivationConsumedByOwnReplyInTransaction(db, { ingressID, activationID }),
        )
        expect(consumed).toBe(true)

        Database.immediateTransaction((db) => {
          releaseControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID: ingressID,
            leaseID: activationID,
            ownerOccurrenceID: "occ_r16_bm03",
            now: now + 6,
          })
        })
        const afterRelease = Database.use((db) =>
          isTaskRootActivationConsumedByOwnReplyInTransaction(db, { ingressID, activationID }),
        )
        expect(afterRelease).toBe(false)
      },
    })
  })

  test("BM-04: GET /work-ledger/selection/:kind/:id rejects malformed IDs with HTTP 400", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const app = WorkLedgerRoutes()
        const badTask = await app.request("http://localhost/selection/task/bad")
        expect(badTask.status).toBe(400)
        const badSession = await app.request("http://localhost/selection/session/bad")
        expect(badSession.status).toBe(400)
        const blankTask = await app.request("http://localhost/selection/task/%20")
        expect(blankTask.status).toBe(400)
      },
    })
  })

  test("BN-01: StdioClientTransport owns stdin EPIPE errors cleanly without uncaught exception on fast-exiting child", async () => {
    await using tmp = await tmpdir({ git: true })
    const transport = new SupervisedStdioClientTransport(
      {
        command: process.execPath,
        args: ["-e", "process.exit(7)"],
        cwd: tmp.path,
        stderr: "pipe",
      },
      { kind: "host", cwd: tmp.path },
    )
    const transportErrors: Error[] = []
    let closedCount = 0
    transport.onerror = (err) => transportErrors.push(err)
    transport.onclose = () => { closedCount += 1 }
    await transport.start()
    try {
      for (let i = 0; i < 40; i++) {
        await transport
          .send({
            jsonrpc: "2.0",
            id: i + 1,
            method: "initialize",
            params: { payload: "x".repeat(4096) },
          })
          .catch((err) => {
            if (err instanceof Error) transportErrors.push(err)
          })
        if (transportErrors.length > 0 || closedCount > 0) break
        await new Promise((r) => setTimeout(r, 25))
      }
      await new Promise((r) => setTimeout(r, 80))
    } finally {
      await transport.close()
    }
    expect(transportErrors.length + closedCount).toBeGreaterThanOrEqual(1)
  })

  test("BN-03: Vcs.stashPush reports structured local_changes_conflict with blockingPaths on merge conflict", async () => {
    await using tmp = await tmpdir({ git: true })
    const file = path.join(tmp.path, "conflict.txt")
    await fs.writeFile(file, "original\n", "utf8")
    execFileSync("git", ["add", "conflict.txt"], { cwd: tmp.path, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "base"], { cwd: tmp.path, stdio: "ignore" })
    const baseBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: tmp.path, encoding: "utf8" }).trim()
    execFileSync("git", ["switch", "-c", "side"], { cwd: tmp.path, stdio: "ignore" })
    await fs.writeFile(file, "side\n", "utf8")
    execFileSync("git", ["add", "conflict.txt"], { cwd: tmp.path, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "side"], { cwd: tmp.path, stdio: "ignore" })
    execFileSync("git", ["switch", baseBranch], { cwd: tmp.path, stdio: "ignore" })
    await fs.writeFile(file, "main\n", "utf8")
    execFileSync("git", ["add", "conflict.txt"], { cwd: tmp.path, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "main"], { cwd: tmp.path, stdio: "ignore" })
    try {
      execFileSync("git", ["merge", "side"], { cwd: tmp.path, stdio: "ignore" })
    } catch {
      // Expected merge conflict
    }

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        let caught: unknown
        try {
          await Vcs.stashPush({})
        } catch (err) {
          caught = err
        }
        expect(Vcs.PrerequisiteError.isInstance(caught)).toBe(true)
        if (Vcs.PrerequisiteError.isInstance(caught)) {
          expect(caught.data.reason).toBe("local_changes_conflict")
          expect(caught.data.blockingPaths).toContain("conflict.txt")
        }
      },
    })
  })

  test("BN-04: importSessionFromFile accepts explicit dir and reports ImportProjectDirectoryMismatchError on wrong dir", async () => {
    await using projA = await tmpdir({ git: true })
    await using projB = await tmpdir({ git: true })
    const snapFile = path.join(os.tmpdir(), `r16-bn04-snap-${Date.now()}.json`)
    try {
      let exportedID = ""
      await Instance.provide({
        directory: projA.path,
        fn: async () => {
          const created = await Session.create({ kind: "assistant", title: "BN-04 Snapshot" })
          exportedID = created.id
          const snapshot = {
            schemaVersion: SESSION_SNAPSHOT_SCHEMA_VERSION,
            info: created,
            messages: [],
          }
          await fs.writeFile(snapFile, JSON.stringify(snapshot), "utf8")
        },
      })

      let mismatch: unknown
      try {
        await importSessionFromFile(snapFile, projB.path)
      } catch (err) {
        mismatch = err
      }
      expect(ImportProjectDirectoryMismatchError.isInstance(mismatch)).toBe(true)
      if (ImportProjectDirectoryMismatchError.isInstance(mismatch)) {
        expect(mismatch.data.sessionID).toBe(exportedID)
        expect(mismatch.data.message).toContain("--dir")
      }

      const importedID = await importSessionFromFile(snapFile, projA.path)
      expect(importedID).toBe(exportedID)
    } finally {
      await fs.rm(snapFile, { force: true }).catch(() => undefined)
    }
  })

  test("BO-03: canonicalForkSearchPattern and ArtifactSpace.list match displayed zh-CN fork titles", async () => {
    expect(canonicalForkSearchPattern("分支")).toBe(unicodeCaseInsensitiveGlob("fork #"))
    expect(canonicalForkSearchPattern("BO-HAR Publish a Harbor dispatch document.（分支 #1）")).toBe(
      unicodeCaseInsensitiveGlob("BO-HAR Publish a Harbor dispatch document. (fork #1)"),
    )

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "BO-HAR Publish a Harbor dispatch document." })
        const fork = await Session.fork({ sessionID: parent.id })
        const msg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: fork.id,
          role: "assistant",
          author: "assistant",
          parentID: Identifier.ascending("message"),
          modelID: "m1",
          providerID: "p1",
          mode: "chat",
          agent: "chat",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now(), completed: Date.now() },
        })
        const now = Date.now()
        const artifactID = `art_r16_${now}`
        Database.transaction((db) => {
          ArtifactSpace.syncInteractiveArtifactInTransaction(db, {
            record: {
              id: artifactID,
              sessionID: fork.id,
              messageID: msg.id,
              payload: {
                renderer: "document@1",
                title: "Harbor dispatch",
                markdown: "# Harbor dispatch\nReady for port.",
              },
              timeCreated: now,
              timeUpdated: now,
            },
          })
        })
        const byKeyword = ArtifactSpace.list({
          directory: tmp.path,
          includeForkCopies: true,
          search: "分支",
        })
        expect(byKeyword.items.some((item) => item.ownerID === fork.id)).toBe(true)

        const byFullZhTitle = ArtifactSpace.list({
          directory: tmp.path,
          includeForkCopies: true,
          search: "BO-HAR Publish a Harbor dispatch document.（分支 #1）",
        })
        expect(byFullZhTitle.items.some((item) => item.ownerID === fork.id)).toBe(true)
      },
    })
  })
})
