import { describe, expect, test } from "bun:test"
import * as fs from "node:fs/promises"
import path from "node:path"
import { tmpdir, runFixtureGit } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionInbox } from "../src/session/inbox"
import { Database, eq } from "../src/storage/db"
import { reduceTaskRootIngressFacts, type TaskRootIngressFacts } from "../src/engine/task-root-ingress-reducer"
import { EventJobValidationError, validateMatchPaths } from "../src/scheduler/event-definitions"
import { NetworkProxy } from "../src/config/environment-schema"
import { authenticatedProxyUrl } from "../src/util/network-proxy"
import { SystemProxy } from "../src/runtime/system-proxy"
import { gitSourcePaths } from "../src/util/git-source-paths"
import { DeclarativeHooks } from "../src/hooks"
import { EventJobFireReceiptTable, EventJobFireTable, EventJobTable, EventOccurrenceTable } from "../src/scheduler/event.sql"
import { projectEventJobInTransaction } from "../src/scheduler/event-projection"
import { Identifier } from "../src/id/id"

describe("Round 11 Wave 128 Astra backend remediation positive contracts", () => {
  test("AK-02: archived assistant rejects new inbox enqueue, resume, and send_now while preserving exact requestID replay", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "AK-02 Archive Guard" })
        const first = SessionInbox.enqueue(
          {
            sessionID: session.id,
            requestID: "req-before-archive",
            sourceKind: "user",
            author: "user",
            agent: "build",
            lane: "next_turn",
            parts: [{ type: "text", text: "queued before archive" }],
          },
          { wakeup: false },
        )
        expect(first.deduplicated).toBe(false)

        await Session.setArchived({ sessionID: session.id, time: Date.now() })

        // Capabilities reflect archived execution lock
        const archivedView = SessionInbox.view(session.id, { activeExecution: false })
        expect(archivedView.capabilities.enqueue).toBe(false)
        expect(archivedView.capabilities.resume).toBe(false)
        expect(archivedView.capabilities.steer).toBe(false)

        // Exact requestID replay remains accepted and deduplicated
        const replay = SessionInbox.enqueue(
          {
            sessionID: session.id,
            requestID: "req-before-archive",
            sourceKind: "user",
            author: "user",
            agent: "build",
            lane: "next_turn",
            parts: [{ type: "text", text: "queued before archive" }],
          },
          { wakeup: false },
        )
        expect(replay.deduplicated).toBe(true)
        expect(replay.item.id).toBe(first.item.id)

        // New enqueue, resume, and send_now throw SessionInboxEditUnsupportedError
        let enqueueErr: unknown
        try {
          SessionInbox.enqueue(
            {
              sessionID: session.id,
              requestID: "req-after-archive",
              sourceKind: "user",
              author: "user",
              agent: "build",
              lane: "next_turn",
              parts: [{ type: "text", text: "blocked while archived" }],
            },
            { wakeup: false },
          )
        } catch (err) {
          enqueueErr = err
        }
        expect(SessionInbox.EditUnsupportedError.isInstance(enqueueErr)).toBe(true)

        let resumeErr: unknown
        try {
          SessionInbox.requestResume(session.id)
        } catch (err) {
          resumeErr = err
        }
        expect(SessionInbox.EditUnsupportedError.isInstance(resumeErr)).toBe(true)

        let sendNowErr: unknown
        try {
          SessionInbox.move({ sessionID: session.id, itemID: first.item.id, kind: "send_now" })
        } catch (err) {
          sendNowErr = err
        }
        expect(SessionInbox.EditUnsupportedError.isInstance(sendNowErr)).toBe(true)
      },
    })
  }, 15_000)

  test("AK-05: reduceTaskRootIngressFacts preserves committed exhausted disposition before and after lease expiry", () => {
    const base: TaskRootIngressFacts = {
      ingress: {
        id: "art_ingress_1",
        taskID: "tsk_1",
        executionEpoch: 1,
        sequence: 2,
        policyID: "pol_1",
        timeAccepted: 1000,
      },
      policy: {
        id: "pol_1",
        semanticTurnLimit: 4,
        activationLimit: 4,
      },
      lifecycle: [],
      leases: [
        {
          id: "act_1",
          targetID: "art_ingress_1",
          ownerOccurrenceID: "occ_1",
          timeActivated: 1000,
          expiresAt: 5000,
          released: false,
        },
      ],
      turns: [],
      decisions: [],
      interactions: [],
      activityRequests: [],
      activityOutcomes: [],
      exhaustedDisposition: { evidenceIDs: ["art_gate_1"] },
    }
    expect(reduceTaskRootIngressFacts(base, 2000)).toEqual({ state: "exhausted", reason: "activation_limit" })
    expect(reduceTaskRootIngressFacts(base, 9000)).toEqual({ state: "exhausted", reason: "activation_limit" })
  })

  test("AL-01: HTTP hook truncated JSON response with block decision blocks with policy causeClass", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        const padding = "x".repeat(20_000)
        return new Response(`{"decision":"block","reason":"truncated block policy","pad":"${padding}"}`, {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    })
    try {
      await using tmp = await tmpdir({ git: true })
      const hooksDir = path.join(tmp.path, ".opencorvus")
      await fs.mkdir(hooksDir, { recursive: true })
      await Bun.write(
        path.join(hooksDir, "hooks.json"),
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [
              {
                type: "http",
                url: `http://127.0.0.1:${server.port}/hook`,
                allow_private_network: true,
                fail_closed: false,
              },
            ],
          },
        }),
      )
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          let caught: unknown
          try {
            await DeclarativeHooks.dispatchPluginLifecycle({
              name: "chat.message",
              projectDir: tmp.path,
              trustProjectHooks: true,
              input: { sessionID: "ses_hook_test" },
              output: { parts: [{ type: "text", text: "blocked prompt" }] },
            })
          } catch (err) {
            caught = err
          }
          expect(caught).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
          expect((caught as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>).causeClass).toBe("policy")
        },
      })
    } finally {
      server.stop(true)
    }
  }, 15_000)

  test("AL-06 & AL-14: v31 schema accepts policy_blocked disposition and projects failing head error past queued pending fire", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Event projection target" })
        const now = Date.now()
        const defID = Identifier.ascending("event_job")
        const occ1 = `occ-${Identifier.ascending("call")}`
        const occ2 = `occ-${Identifier.ascending("call")}`
        const fire1 = Identifier.ascending("call")
        const fire2 = Identifier.ascending("call")

        Database.immediateTransaction((db) => {
          db.insert(EventJobTable)
            .values({
              id: defID,
              definition_id: defID,
              revision: 1,
              project_id: Instance.project.id,
              session_id: session.id,
              name: "head-error-test",
              event_type: "session.created",
              match_json: {},
              prompt: "check",
              enabled: true,
              one_shot: false,
              cooldown_ms: 0,
            })
            .run()
          for (const occ of [occ1, occ2]) {
            db.insert(EventOccurrenceTable)
              .values({
                id: occ,
                project_id: Instance.project.id,
                event_type: "session.created",
                properties: {},
                time_created: now,
              })
              .run()
          }
          db.insert(EventJobFireTable)
            .values([
              {
                id: fire1,
                definition_id: defID,
                queue_position: 1,
                event_job_revision_id: defID,
                event_occurrence_id: occ1,
                time_created: now,
              },
              {
                id: fire2,
                definition_id: defID,
                queue_position: 2,
                event_job_revision_id: defID,
                event_occurrence_id: occ2,
                time_created: now + 1,
              },
            ])
            .run()
          // Position 1 in retry_wait with error, position 2 pending
          db.insert(EventJobFireReceiptTable)
            .values({
              id: Identifier.ascending("call"),
              fire_id: fire1,
              definition_id: defID,
              queue_position: 1,
              outcome: "retry_wait",
              disposition: null,
              message_id: null,
              retry_at: now + 60_000,
              error: "Temporary failure on head",
              time_created: now + 2,
            })
            .run()
        })

        // AL-14: head retry error must surface despite pending successor at position 2
        const projected = Database.use((db) => {
          const row = db.select().from(EventJobTable).where(eq(EventJobTable.id, defID)).get()!
          return projectEventJobInTransaction(db, row, now + 5)
        })
        expect(projected.last_error).toBe("Temporary failure on head")
        expect(projected.last_event).toBe(occ1)
        expect(projected.failure_count).toBe(1)

        // AL-06: v31 schema accepts terminal policy_blocked disposition receipt
        Database.immediateTransaction((db) => {
          db.insert(EventJobFireReceiptTable)
            .values({
              id: Identifier.ascending("call"),
              fire_id: fire1,
              definition_id: defID,
              queue_position: 1,
              outcome: "disposition",
              disposition: "policy_blocked",
              closure_event_id: null,
              message_id: null,
              retry_at: null,
              error: "DeclarativeHookBlockedError: explicit block",
              time_created: now + 10,
            })
            .run()
        })
        const receipt = Database.use((db) =>
          db
            .select()
            .from(EventJobFireReceiptTable)
            .where(eq(EventJobFireReceiptTable.fire_id, fire1))
            .all()
            .find((r) => r.outcome === "disposition"),
        )
        expect(receipt?.disposition).toBe("policy_blocked")
      },
    })
  }, 15_000)

  test("AL-07: validateMatchPaths rejects empty segments and accepts clean dot paths", () => {
    expect(validateMatchPaths({ "properties.info.title": "ok", type: "session.created" })).toBeUndefined()
    for (const bad of ["", ".properties.info", "properties.info.", "properties..info.title", " properties.info "]) {
      let caught: unknown
      try {
        validateMatchPaths({ [bad]: "x" })
      } catch (err) {
        caught = err
      }
      expect(EventJobValidationError.isInstance(caught)).toBe(true)
    }
  })

  test("AL-09: NetworkProxy schema and authenticatedProxyUrl reject embedded control chars and port 0", () => {
    const withTab = NetworkProxy.safeParse({ url: "http://127.0.\t0.1:18005", llmProvider: true })
    expect(withTab.success).toBe(false)

    const withPortZero = NetworkProxy.safeParse({ url: "http://127.0.0.1:0", llmProvider: false })
    expect(withPortZero.success).toBe(false)

    const valid = NetworkProxy.safeParse({ url: "http://127.0.0.1:18005", llmProvider: true })
    expect(valid.success).toBe(true)

    expect(() => authenticatedProxyUrl("http://127.0.\t0.1:18005")).toThrow()
    expect(() => authenticatedProxyUrl("http://127.0.0.1:0")).toThrow()
    expect(authenticatedProxyUrl("http://127.0.0.1:18005")).toBe("http://127.0.0.1:18005/")
  })

  test("AL-10: SystemProxy.parseWindowsRegistry drops invalid ports and malformed bypass entries while preserving valid ones", () => {
    const invalidPort = SystemProxy.parseWindowsRegistry(
      [
        "ProxyEnable REG_DWORD 0x1",
        "ProxyServer REG_SZ 127.0.0.1:99999",
        "ProxyOverride REG_SZ <local>;localhost;not a host;*.test",
      ].join("\n"),
    )
    expect(invalidPort).toBeUndefined()

    const invalidZero = SystemProxy.parseWindowsRegistry(
      ["ProxyEnable REG_DWORD 0x1", "ProxyServer REG_SZ 127.0.0.1:0"].join("\n"),
    )
    expect(invalidZero).toBeUndefined()

    const invalidAlphaPort = SystemProxy.parseWindowsRegistry(
      ["ProxyEnable REG_DWORD 0x1", "ProxyServer REG_SZ 127.0.0.1:not-port"].join("\n"),
    )
    expect(invalidAlphaPort).toBeUndefined()

    const valid = SystemProxy.parseWindowsRegistry(
      [
        "ProxyEnable REG_DWORD 0x1",
        "ProxyServer REG_SZ http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:99999",
        "ProxyOverride REG_SZ <local>;10.*;not a host;*.test",
      ].join("\n"),
    )
    expect(valid?.http).toBe("http://127.0.0.1:7890")
    expect(valid?.https).toBe("http://127.0.0.1:7891")
    expect(valid?.all).toBeUndefined()
    expect(valid?.noProxy).toBe("localhost,127.0.0.1,::1,*.local,10.*,*.test")
  })

  test("AM-01: gitSourcePaths omits stably deleted tracked files from existingPaths while retaining paths for staging", async () => {
    await using tmp = await tmpdir({ git: true })
    await Bun.write(path.join(tmp.path, "keep.txt"), "keep")
    await Bun.write(path.join(tmp.path, "gone.txt"), "gone")
    await runFixtureGit(tmp.path, ["add", "keep.txt", "gone.txt"])
    await runFixtureGit(tmp.path, ["commit", "-m", "add tracked files"])
    await fs.unlink(path.join(tmp.path, "gone.txt"))

    const snap = await gitSourcePaths(tmp.path)
    expect(snap.paths).toContain("keep.txt")
    expect(snap.paths).toContain("gone.txt")
    expect(snap.existingPaths).toEqual(["keep.txt"])
    expect(snap.missingTracked.has("gone.txt")).toBe(true)
  }, 15_000)
})
