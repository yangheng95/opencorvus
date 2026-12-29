import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import yargs from "yargs"
import { Database, and, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Config } from "@/config/config"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { PermissionAuthority } from "@/permission/authority"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import {
  beginOrganizerAttemptInTransaction,
  reclaimDeadOrganizerLeases,
} from "@/memory/project/lease"
import { MemoryChunkTable, MemoryFileTable } from "@/memory/memory.sql"
import { ensureMissionSession } from "@/mission/session"
import { closeMissionExecutionOperation } from "@/mission/execution-closure"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { Shell } from "@/shell/shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { ChannelIngress } from "@/channel/ingress"
import { ChannelIngressInput } from "@/channel/ingress/schema"
import { ChannelIngressAcceptedTable } from "@/channel/channel.sql"
import { InvalidNetworkOptionError, resolveNetworkOptions, withNetworkOptions } from "@/cli/network"
import { tmpdir } from "./fixture/fixture"

describe("Round 21 Slices EK-EL positive behavioral remediation contracts", () => {
  test("EK-02: reclaimDeadOrganizerLeases reclaims expired project organizer leases when plain-text memory chunks coexist", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const projectID = Instance.project.id
        const now = Date.now()
        const plainFileID = Identifier.ascending("memory")
        const plainChunkID = Identifier.ascending("memchunk")

        Database.immediateTransaction((db) => {
          db.insert(MemoryFileTable)
            .values({
              id: plainFileID,
              project_id: projectID,
              title: "EK-02 Plain Note",
              source: "manual",
              kind: "note",
              key: "ek02-plain",
              importance: 50,
              confidence: 100,
              time_created: now,
              time_updated: now,
            })
            .run()
          db.insert(MemoryChunkTable)
            .values({
              id: plainChunkID,
              file_id: plainFileID,
              project_id: projectID,
              content: "Plain markdown note that is intentionally not JSON: # Heading\n- item",
              token_count: 12,
              time_created: now,
              time_updated: now,
            })
            .run()
          const lease = beginOrganizerAttemptInTransaction(db, {
            projectID,
            leaseID: "lease_ek02_dead",
            expectedRevision: 0,
            leaseTtlMs: 1,
            timeUpdated: now - 10_000,
            ownerOccurrenceID: "occ_dead_ek02",
          })
          expect(lease?.id).toBe("lease_ek02_dead")
        })

        const result = reclaimDeadOrganizerLeases(() => "dead_or_reused")
        expect(result.reclaimed).toContain(projectID)

        const second = reclaimDeadOrganizerLeases(() => "dead_or_reused")
        expect(second.reclaimed).toEqual([])
      },
    })
  }, 30_000)

  test("EK-03: closeMissionExecution disposes Mission background processes and persistent shells on abort", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r21-ek03-"))
    execFileSync("git", ["init", "-q"], { cwd: dir })
    try {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const missionID = `ek03-abort-${Identifier.ascending("session").slice(-8).toLowerCase()}`
          const missionSession = await ensureMissionSession({
            missionID,
            defaultCwd: dir,
            productPillar: "code",
            heldExpertSquadIDs: ["base"],
            initialTitle: "EK-03 Mission Cleanup",
          })

          let stoppedCount = 0
          BackgroundProcessRegistry.register({
            sessionID: missionSession.id,
            id: "bg_ek03_worker",
            command: "sleep 60",
            description: "EK-03 background worker",
            pid: null,
            cwd: dir,
            stop: async () => {
              stoppedCount += 1
              return 0
            },
          })
          const shellExec = await PersistentShellRegistry.execute({
            sessionID: missionSession.id,
            shellID: "ek03-shell",
            command: "echo ek03-ready",
            timeoutMs: 15_000,
            abort: new AbortController().signal,
            spawnInput: {
              shell: Shell.preferred(),
              cwd: dir,
              env: process.env,
              spawn: ProcessSupervisor.spawnHostShell,
            },
          })
          expect(shellExec.exitCode).toBe(0)
          expect(BackgroundProcessRegistry.list(missionSession.id)).toHaveLength(1)
          expect(PersistentShellRegistry.list(missionSession.id)).toHaveLength(1)

          const closed = await closeMissionExecutionOperation({
            missionID,
            sessionID: missionSession.id,
            source: "mission.abort",
            requestID: "req_ek03_abort",
            provenance: {
              kind: "request",
              surface: "api",
              reason: "Operator aborted EK-03 mission",
            },
            signal: new AbortController().signal,
          })

          expect(closed.state).toBe("closed")
          expect(stoppedCount).toBe(1)
          expect(BackgroundProcessRegistry.list(missionSession.id)).toEqual([])
          expect(PersistentShellRegistry.list(missionSession.id)).toEqual([])
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 }).catch(() => undefined)
    }
  }, 30_000)

  test("EK-01: cross-worktree permission reply resolves and executes in the owning session directory", async () => {
    await using primary = await tmpdir({ git: true })
    const worktreeDir = path.join(path.dirname(primary.path), `${path.basename(primary.path)}-wt`)
    execFileSync("git", ["worktree", "add", "-b", "ek01-wt", worktreeDir], {
      cwd: primary.path,
      stdio: "ignore",
    })
    try {
      let pendingRequestID = ""
      let targetSessionID = ""
      let targetFile = ""
      let replyWaiter: Promise<string> | undefined

      await Instance.provide({
        directory: primary.path,
        fn: async () => {
          const session = await Session.create({ title: "EK-01 Primary Session", kind: "assistant" })
          targetSessionID = session.id
          targetFile = path.join(primary.path, "ek01-approved.txt")
          const userMsg = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: "openai", modelID: "gpt-4o" },
          })
          const assistantMsg = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "build",
            parentID: userMsg.id,
            time: { created: Date.now() },
            modelID: "gpt-4o",
            providerID: "openai",
            mode: "build",
            agent: "build",
            path: { cwd: primary.path, root: primary.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          })

          await Config.update({ permission_mode: "ask" })
          replyWaiter = PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: assistantMsg.id,
              toolCallID: "call_ek01_write",
              providerKind: "builtin",
              providerID: "builtin",
              providerDigest: "builtin",
              toolName: "write",
              args: { filePath: targetFile, content: "ek01-cross-worktree-ok" },
            },
            async () => {
              await fs.writeFile(targetFile, "ek01-cross-worktree-ok", "utf8")
              return Instance.directory
            },
          )

          for (let i = 0; i < 60; i++) {
            const pending = await PermissionAuthority.list()
            const match = pending.find((item) => item.sessionID === session.id && item.toolCallID === "call_ek01_write")
            if (match) {
              pendingRequestID = match.id
              break
            }
            await Bun.sleep(25)
          }
          expect(pendingRequestID).toStartWith("per_")

          // Reply from the sibling linked git worktree (same projectID, different directory).
          const resolution = await Instance.provide({
            directory: worktreeDir,
            fn: () =>
              PermissionAuthority.replyUser({
                requestID: pendingRequestID,
                decision: "allow_once",
                actorID: "local-operator",
                userInput: {
                  surface: "http.permission",
                  text: "Permission decision: allow_once",
                  structured: { decision: "allow_once" },
                },
              }),
          })
          expect(resolution.decision).toBe("allow_once")
          expect(resolution.outcomeStatus).toBe("resolved")

          const executedDir = await replyWaiter
          expect(path.resolve(executedDir)).toBe(path.resolve(primary.path))
          expect(await fs.readFile(targetFile, "utf8")).toBe("ek01-cross-worktree-ok")

          const facts = Database.use((db) => readPermissionRequestFacts(db, pendingRequestID))
          expect(facts?.authority?.event_type).toBe("allowed_once")
          const ledgerTypes = Database.use((db) =>
            db
              .select({ eventType: PermissionLedgerTable.event_type })
              .from(PermissionLedgerTable)
              .where(eq(PermissionLedgerTable.request_id, pendingRequestID))
              .all()
              .map((row) => row.eventType),
          )
          expect(ledgerTypes).toContain("execution_succeeded")
          expect(targetSessionID).toStartWith("ses_")
        },
      })
      await Instance.disposeAll()
    } finally {
      execFileSync("git", ["worktree", "remove", "--force", worktreeDir], {
        cwd: primary.path,
        stdio: "ignore",
      })
      await fs.rm(worktreeDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }, 30_000)

  test("EL-02 & EL-03: ChannelIngress trims request_id canonically and validates control input before durable acceptance", async () => {
    const parsed = ChannelIngressInput.parse({
      platform: "slack",
      channel: "C-norm",
      thread: "T-norm",
      text: "hello",
      request_id: "  EL-normal  ",
    })
    expect(parsed.request_id).toBe("EL-normal")

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const oversizedID = "L".repeat(201)
        let caught: unknown
        try {
          await ChannelIngress.message({
            platform: "slack",
            channel: "C-over",
            thread: "T-over",
            user_id: "u1",
            text: "Oversized request ID should fail preflight",
            request_id: oversizedID,
          })
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(ChannelIngress.ChannelIngressValidationError)
        const validation = caught as InstanceType<typeof ChannelIngress.ChannelIngressValidationError>
        expect(validation.data.path).toBe("request_id")

        const acceptedRows = Database.use((db) =>
          db
            .select({ id: ChannelIngressAcceptedTable.id })
            .from(ChannelIngressAcceptedTable)
            .where(
              and(
                eq(ChannelIngressAcceptedTable.project_id, Instance.project.id),
                eq(ChannelIngressAcceptedTable.request_id, oversizedID),
              ),
            )
            .all(),
        )
        expect(acceptedRows).toEqual([])

        // EL-02: whitespace-equivalent request_id values resolve to one canonical accepted row & conflict cleanly on changed payload.
        const firstDirect = await ChannelIngress.message({
          platform: "slack",
          channel: "C-norm-el02",
          thread: "T-norm-el02",
          user_id: "u1",
          text: "EL-02 canonical key",
          request_id: "EL-normal-key",
          allow_create: false,
        })
        const paddedReplay = await ChannelIngress.message({
          platform: "slack",
          channel: "C-norm-el02",
          thread: "T-norm-el02",
          user_id: "u1",
          text: "EL-02 canonical key",
          request_id: "  EL-normal-key  ",
          allow_create: false,
        })
        expect(paddedReplay).toEqual(firstDirect)

        const inspectedTrimmed = ChannelIngress.inspect({
          platform: "slack",
          requestID: "  EL-normal-key  ",
        })
        expect(inspectedTrimmed.requestID).toBe("EL-normal-key")
        expect(inspectedTrimmed.outcomeRecorded).toBe(true)

        const canonicalRows = Database.use((db) =>
          db
            .select({ id: ChannelIngressAcceptedTable.id, requestID: ChannelIngressAcceptedTable.request_id })
            .from(ChannelIngressAcceptedTable)
            .where(
              and(
                eq(ChannelIngressAcceptedTable.project_id, Instance.project.id),
                eq(ChannelIngressAcceptedTable.platform, "slack"),
              ),
            )
            .all(),
        )
        expect(canonicalRows).toEqual([{ id: inspectedTrimmed.acceptedID, requestID: "EL-normal-key" }])

        let conflictError: unknown
        try {
          await ChannelIngress.message({
            platform: "slack",
            channel: "C-norm-el02",
            thread: "T-norm-el02",
            user_id: "u1",
            text: "EL-02 changed payload",
            request_id: " EL-normal-key",
            allow_create: false,
          })
        } catch (error) {
          conflictError = error
        }
        expect((conflictError as { name?: string })?.name).toBe("ChannelIngressPayloadConflictError")
      },
    })
  }, 30_000)

  test("EL-04: CLI network options require a value for --port while preserving omitted default and --port 0", async () => {
    let missingArgFailure = ""
    const missingParser = withNetworkOptions(
      yargs(["--port"])
        .exitProcess(false)
        .fail((msg) => {
          missingArgFailure = msg
        }),
    )
    missingParser.parseSync()
    expect(missingArgFailure.toLowerCase()).toContain("port")

    const zeroArgs = withNetworkOptions(yargs(["--port", "0"]).exitProcess(false)).parseSync()
    const zeroResolved = await resolveNetworkOptions(zeroArgs)
    expect(zeroResolved.port).toBe(0)

    const defaultArgs = withNetworkOptions(yargs([]).exitProcess(false)).parseSync()
    const defaultResolved = await resolveNetworkOptions(defaultArgs)
    expect(defaultResolved.port).toBeGreaterThanOrEqual(0)

    await expect(
      resolveNetworkOptions({
        port: Number.NaN,
        hostname: undefined,
        mdns: undefined,
        "mdns-domain": undefined,
        cors: [],
      }),
    ).rejects.toBeInstanceOf(InvalidNetworkOptionError)
  })
})
