import { describe, expect, setDefaultTimeout, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"

setDefaultTimeout(30_000)

import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { Message, Session, SessionStatus } from "../src/session"
import { Database, eq } from "../src/storage/db"
import { MessageTable } from "../src/session/session.sql"
import { Identifier } from "../src/id/id"
import { Worktree } from "../src/worktree"
import { Bus } from "../src/bus"
import { GlobalBus } from "../src/bus/global"
import { Event as EngineEvent } from "../src/engine/model"
import {
  ControlExecutionInterruptedError,
  ControlMessage,
  ControlMessageOwnerDeletedError,
  ControlMessageRequestConflictError,
} from "../src/control/message"
import {
  assertValidCliBooleanFlags,
  executionInvocation,
} from "../src/cli/run-error"
import { generateOpenApiSpec } from "../src/cli/cmd/generate"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

describe("Round 27 Astra Backend & CLI Remediation (Wave 177: DE-01..DE-07, DF-01..DF-05)", () => {
  test("DE-01: Panel message targeting a session whose worktree directory was removed rejects 400 with zero persisted user messages", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const wt = await Worktree.create({ name: "de01-probe" })
        let wtSessionID = ""
        await Instance.provide({
          directory: wt.directory,
          fn: async () => {
            const s = await Session.create({ kind: "assistant", title: "DE-01 probe" })
            wtSessionID = s.id
            await Instance.dispose()
          },
        })
        const rmRes = Bun.spawnSync(["git", "worktree", "remove", "--force", wt.directory], { cwd: tmp.path })
        expect(rmRes.exitCode).toBe(0)

        const res = await app.request("/panel/message", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": "DE01-MISSING-WT",
          },
          body: JSON.stringify({
            surface: "panel",
            text: "REJECT-DE01-PANEL",
            sessionID: wtSessionID,
          }),
        })
        expect(res.status).toBe(400)
        const body = (await res.json()) as { name?: string; data?: { reason?: string } }
        expect(body.name).toBe("ProjectDirectoryIntegrityError")
        expect(body.data?.reason).toBe("missing")

        const persistedMessages = Database.use((db) =>
          db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.session_id, wtSessionID)).all(),
        )
        expect(persistedMessages.length).toBe(0)
      },
    })
  })

  test("DE-02: Both POST /panel/message and POST /panel/message/stream reject new turns on an archived session with 400 SessionInboxEditUnsupportedError", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DE-02 archived" })
        await Session.setArchived({ sessionID: session.id, time: Date.now() })

        const resSync = await app.request("/panel/message", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": "DE02-SYNC",
          },
          body: JSON.stringify({
            surface: "panel",
            text: "panel on archived sync",
            sessionID: session.id,
          }),
        })
        expect(resSync.status).toBe(400)
        const syncBody = (await resSync.json()) as { name?: string }
        expect(syncBody.name).toBe("SessionInboxEditUnsupportedError")

        const resStream = await app.request("/panel/message/stream", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": "DE02-STREAM",
          },
          body: JSON.stringify({
            surface: "panel",
            text: "panel on archived stream",
            sessionID: session.id,
          }),
        })
        expect(resStream.status).toBe(400)
        const streamBody = (await resStream.json()) as { name?: string }
        expect(streamBody.name).toBe("SessionInboxEditUnsupportedError")

        const messages = Database.use((db) =>
          db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.session_id, session.id)).all(),
        )
        expect(messages.length).toBe(0)
      },
    })
  })

  test("DE-03: Deleting a Panel request owner (both tombstoned and physically deleted) permanently closes its idempotency key with 410 Gone and rejects conflicting payloads on tombstoned owner with 409", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // 1) Tombstoned owner (retained because of a child fork)
        const tombKey = "DE03-TOMB-KEY"
        const tombSession = await Session.create({ kind: "assistant", title: "DE-03 tomb parent" })
        const tombUserMsgID = Identifier.ascending("message")
        const controlKey = JSON.stringify([Instance.project.id, "panel", "", "", tombKey])
        const matchingBody = { surface: "panel" as const, text: "Report literal Delta" }
        // Mirror ControlMessage canonical fingerprint by seeding via Session.updateMessage with controlRequest metadata
        // Better: trigger real ControlMessage.admit failure-free? Instead seed the exact deterministic session & controlRequest record.
        await Session.updateMessage({
          id: tombUserMsgID,
          sessionID: tombSession.id,
          role: "user",
          agent: "control",
          author: "user",
          time: { created: Date.now() },
          model: { providerID: "openai", modelID: "gpt-4o" },
          extra: {
            controlRequest: {
              key: controlKey,
              requestID: tombKey,
              surface: "panel",
              fingerprint: "seed-fingerprint-mismatch-check",
            },
          },
        } as Message.User)
        await Session.fork({ sessionID: tombSession.id })
        const delTombRes = await app.request(`/session/${tombSession.id}`, {
          method: "DELETE",
          headers: PROJECT_HEADERS(tmp.path),
        })
        expect(delTombRes.status).toBe(200)
        const delTomb = (await delTombRes.json()) as { status?: string }
        expect(delTomb.status).toBe("tombstoned")

        // Different payload/fingerprint against tombstoned owner must return 409 ControlMessageRequestConflictError
        const resConflict = await app.request("/panel/message", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": tombKey,
          },
          body: JSON.stringify(matchingBody),
        })
        expect(resConflict.status).toBe(409)
        const conflictJson = (await resConflict.json()) as { name?: string }
        expect(conflictJson.name).toBe("ControlMessageRequestConflictError")

        // 2) Physically deleted owner identified via deterministic session ID
        const physKey = "DE03-PHYS-KEY"
        const physControlKey = JSON.stringify([Instance.project.id, "panel", "", "", physKey])
        const deterministicID = Identifier.deterministic(
          "session",
          JSON.stringify(["control-message-session-v1", physControlKey]),
        )
        const prepared = Session.prepareRootNext({
          id: deterministicID,
          kind: "assistant",
          directory: Instance.directory,
          title: "DE-03 physical owner",
        })
        Database.immediateTransaction((db) => {
          Session.persistPreparedNextInTransaction(db, prepared)
        })
        const delPhysRes = await app.request(`/session/${deterministicID}`, {
          method: "DELETE",
          headers: PROJECT_HEADERS(tmp.path),
        })
        expect(delPhysRes.status).toBe(200)
        const delPhys = (await delPhysRes.json()) as { status?: string }
        expect(delPhys.status).toBe("physically_deleted")

        const resGone = await app.request("/panel/message", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": physKey,
          },
          body: JSON.stringify({ surface: "panel", text: "Retry after physical deletion" }),
        })
        expect(resGone.status).toBe(410)
        const goneJson = (await resGone.json()) as { name?: string; data?: { sessionID?: string } }
        expect(goneJson.name).toBe("ControlMessageOwnerDeletedError")
        expect(goneJson.data?.sessionID).toBe(deterministicID)
      },
    })
  })

  test("DE-04: Session /fork, /side-chat, and /provision honor standard retry headers and reject header/body conflicts with 400", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "DE-04 parent" })

        // Fork header-only idempotency converges across Idempotency-Key and X-Request-Id
        const f1 = await app.request(`/session/${parent.id}/fork`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": "de04-fork-key",
          },
          body: JSON.stringify({}),
        })
        const f2 = await app.request(`/session/${parent.id}/fork`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "X-Request-Id": "de04-fork-key",
          },
          body: JSON.stringify({}),
        })
        expect(f1.status).toBe(200)
        expect(f2.status).toBe(200)
        const f1Body = (await f1.json()) as { id: string }
        const f2Body = (await f2.json()) as { id: string }
        expect(f1Body.id).toBe(f2Body.id)

        // Side-chat header-only idempotency converges across standard retry headers
        const s1 = await app.request(`/session/${parent.id}/side-chat`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": "de04-side-key",
          },
          body: JSON.stringify({}),
        })
        const s2 = await app.request(`/session/${parent.id}/side-chat`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "de04-side-key",
          },
          body: JSON.stringify({}),
        })
        expect(s1.status).toBe(200)
        expect(s2.status).toBe(200)
        const s1Body = (await s1.json()) as { id: string }
        const s2Body = (await s2.json()) as { id: string }
        expect(s1Body.id).toBe(s2Body.id)

        // Conflicting header vs body IDs on /fork, /side-chat, and /provision all return 400
        for (const [url, payload] of [
          [`/session/${parent.id}/fork`, { requestID: "body-id" }],
          [`/session/${parent.id}/side-chat`, { requestID: "body-id" }],
          ["/session/provision", { requestID: "body-id", title: "DE-04 conflict" }],
        ] as const) {
          const conflictRes = await app.request(url, {
            method: "POST",
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              "content-type": "application/json",
              "Idempotency-Key": "header-conflict-id",
            },
            body: JSON.stringify(payload),
          })
          expect(conflictRes.status).toBe(400)
        }
      },
    })
  })

  test("DE-05: Panel durable replay classifies local MessageAbortedError and ProcessExecutionInterruptedError as 409 ControlExecutionInterruptedError instead of 502 Provider error", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        for (const [key, errorObj, expectedReason] of [
          [
            "DE05-ABORT-REPLAY",
            { name: "MessageAbortedError" as const, data: { message: "session aborted" } },
            "aborted",
          ],
          [
            "DE05-PROC-REPLAY",
            { name: "ProcessExecutionInterruptedError" as const, data: { message: "Process stopped before reply completed" } },
            "process_interrupted",
          ],
        ] as const) {
          const session = await Session.create({ kind: "assistant", title: `DE-05 ${key}` })
          const reqKey = JSON.stringify([Instance.project.id, "panel", session.id, "", key])
          const payload = { surface: "panel" as const, text: `Replay ${key}`, sessionID: session.id }
          const { canonicalJSONValue } = await import("../src/util/canonical-digest")
          const { createHash } = await import("node:crypto")
          const { ControlMessageInput } = await import("../src/control/message-schema")
          const parsedPayload = ControlMessageInput.parse(payload)
          const fingerprint = createHash("sha256")
            .update(
              JSON.stringify(
                canonicalJSONValue({
                  surface: parsedPayload.surface,
                  sessionID: parsedPayload.sessionID ?? null,
                  taskID: parsedPayload.taskID ?? null,
                  model: parsedPayload.model ?? null,
                  text: parsedPayload.text,
                  attachments: parsedPayload.attachments ?? [],
                  channel: parsedPayload.channel ?? null,
                  thread: parsedPayload.thread ?? null,
                  user_id: parsedPayload.user_id ?? null,
                  source: parsedPayload.source ?? null,
                  allow_create: parsedPayload.allow_create ?? null,
                }),
              ),
            )
            .digest("hex")
          const userMsgID = Identifier.ascending("message")
          const asstMsgID = Identifier.ascending("message")
          const now = Date.now()
          await Session.updateMessage({
            id: userMsgID,
            sessionID: session.id,
            role: "user",
            agent: "control",
            author: "user",
            time: { created: now },
            model: { providerID: "openai", modelID: "gpt-4o" },
            extra: {
              controlRequest: { key: reqKey, requestID: key, surface: "panel", fingerprint },
            },
          } as Message.User)
          await Session.updateMessage({
            id: asstMsgID,
            sessionID: session.id,
            role: "assistant",
            parentID: userMsgID,
            acceptedInputMessageIDs: [userMsgID],
            agent: "control",
            author: "assistant",
            providerID: "openai",
            modelID: "gpt-4o",
            mode: "control",
            path: { cwd: tmp.path, root: tmp.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1, completed: now + 2 },
            finish: "error",
            error: errorObj,
          } as Message.Assistant)

          const res = await app.request("/panel/message", {
            method: "POST",
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              "content-type": "application/json",
              "Idempotency-Key": key,
            },
            body: JSON.stringify(payload),
          })
          expect(res.status).toBe(409)
          const body = (await res.json()) as { name?: string; data?: { reason?: string; errorName?: string } }
          expect(body.name).toBe("ControlExecutionInterruptedError")
          expect(body.data?.reason).toBe(expectedReason)
          expect(body.data?.errorName).toBe(errorObj.name)
        }
      },
    })
  })

  test("DE-06: Sibling Session mutation routes reject unknown query parameters with HTTP 400", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DE-06 query guard" })
        const probes: Array<[string, string, unknown]> = [
          ["POST", `/session/${session.id}/side-chat?unknown=1`, {}],
          ["POST", `/session/${session.id}/inbox?unknown=1`, { wakeup: false, parts: [{ type: "text", text: "hi" }] }],
          ["POST", `/session/${session.id}/inbox/resume?unknown=1`, {}],
          ["PATCH", `/session/${session.id}?unknown=1`, { title: "should reject" }],
          ["DELETE", `/session/${session.id}/inbox?unknown=1`, {}],
          ["POST", `/session/provision?unknown=1`, { requestID: "de06-prov" }],
        ]
        for (const [method, url, body] of probes) {
          const res = await app.request(url, {
            method,
            headers: {
              ...PROJECT_HEADERS(tmp.path),
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          })
          expect(res.status).toBe(400)
        }
      },
    })
  })

  test("DE-07: Bus named publication drain barrier orders task.stop.requested before dependent terminal SessionStatus across local and global feeds even when durable dispatch takes >350ms", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const childSession = await Session.create({ kind: "assistant", title: "DE-07 child" })
        const childUserMsgID = Identifier.ascending("message")
        await Session.updateMessage({
          id: childUserMsgID,
          sessionID: childSession.id,
          role: "user",
          agent: "coding",
          author: "user",
          time: { created: Date.now() },
          model: { providerID: "openai", modelID: "gpt-4o" },
        } as Message.User)
        const localOrder: string[] = []
        const globalOrder: string[] = []
        let resolveGlobalTerminal!: () => void
        const globalTerminalDelivered = new Promise<void>((resolve) => {
          resolveGlobalTerminal = resolve
        })

        const unsubSlowLocal = Bus.subscribe(EngineEvent.TaskStopRequested, async () => {
          // Simulate heavy SQLite contention >250ms (which previously broke the 250ms timer)
          await new Promise((resolve) => setTimeout(resolve, 380))
          localOrder.push("task.stop.requested")
        })
        const unsubStatusLocal = Bus.subscribe(SessionStatus.Event.Status, (event) => {
          if (event.properties.sessionID === childSession.id && event.properties.status.type === "terminal") {
            localOrder.push("session.status.terminal")
          }
        })
        const onGlobal = (entry: { payload?: { type?: string; properties?: Record<string, unknown> } }) => {
          const t = entry.payload?.type
          if (t === EngineEvent.TaskStopRequested.type && entry.payload?.properties?.taskID === taskID) {
            globalOrder.push("task.stop.requested")
          }
          if (
            t === SessionStatus.Event.Status.type &&
            entry.payload?.properties?.sessionID === childSession.id &&
            (entry.payload?.properties?.status as { type?: string } | undefined)?.type === "terminal"
          ) {
            globalOrder.push("session.status.terminal")
            resolveGlobalTerminal()
          }
        }
        GlobalBus.on("event", onGlobal)

        try {
          let stopPub!: Bus.Publication
          Database.immediateTransaction(() => {
            stopPub = Bus.publishOwnedInTransaction(EngineEvent.TaskStopRequested, {
              taskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 1,
              actor: "user",
              surface: "api",
              reason: "DE-07 ordering verification",
              summary: "Stop requested: DE-07 ordering verification",
            })
          })
          Bus.trackPendingPublicationDrain(`task-stop:${taskID}`, stopPub)

          // Attempt to publish child terminal status immediately while stop drain is still in flight (>350ms)
          SessionStatus.set(
            childSession.id,
            {
              type: "terminal",
              reason: "aborted",
            },
            { inputMessageID: childUserMsgID, taskID },
          )
          await Bus.waitForNamedPublicationDrain(`task-stop:${taskID}`)
          await Promise.race([
            globalTerminalDelivered,
            new Promise<void>((_, reject) => setTimeout(() => reject(new Error("Timed out waiting for GlobalBus terminal status")), 3000)),
          ])

          expect(localOrder).toEqual(["task.stop.requested", "session.status.terminal"])
          expect(globalOrder).toEqual(["task.stop.requested", "session.status.terminal"])
        } finally {
          unsubSlowLocal()
          unsubStatusLocal()
          GlobalBus.off("event", onGlobal)
        }
      },
    })
  })

  test("DF-01: Root --print / -p consumes full boolean span without leaking 'true' into prompt and preserves literal text after '--'", () => {
    const separated = executionInvocation(["--print", "true", "--format", "json", "DF literal message"])
    expect(separated.args).toEqual(["run", "--format", "json", "DF literal message"])
    expect(separated.json).toBe(true)

    const equalsForm = executionInvocation(["--print=true", "--format", "json", "DF literal message"])
    expect(equalsForm.args).toEqual(["run", "--format", "json", "DF literal message"])

    const bareForm = executionInvocation(["--print", "--format", "json", "DF literal message"])
    expect(bareForm.args).toEqual(["run", "--format", "json", "DF literal message"])

    const afterTerminator = executionInvocation(["--print", "--", "true", "DF literal message"])
    expect(afterTerminator.args).toEqual(["run", "--", "true", "DF literal message"])
  })

  test("DF-02: Conflicting continuation aliases (--continue vs --no-last / --last=false) throw canonical conflict error", () => {
    expect(() =>
      assertValidCliBooleanFlags(["run", "--continue", "--no-last", "DF alias receipt"]),
    ).toThrow(/Conflicting --continue values/)

    expect(() =>
      assertValidCliBooleanFlags(["run", "--continue=true", "--last=false", "DF literal message"]),
    ).toThrow(/Conflicting --continue values/)

    // Matching alias values remain valid
    expect(() =>
      assertValidCliBooleanFlags(["run", "--continue", "--last", "DF matching aliases"]),
    ).not.toThrow()
  })

  test("DF-03: Separated root boolean (--print-logs false) preserves subcommand recognition for stats --project and JSON error formatting for doctor / agent list", () => {
    // Separated boolean value must NOT be misread as command, so stats --project=<id> stays valid
    expect(() =>
      assertValidCliBooleanFlags(["--print-logs", "false", "stats", "--project=prj_hVyleaHyBmQeDefIK8ly"]),
    ).not.toThrow()

    const docSep = executionInvocation(["--print-logs", "false", "doctor", "--json", "--df-unknown"])
    const docEq = executionInvocation(["--print-logs=false", "doctor", "--json", "--df-unknown"])
    expect(docSep.json).toBe(true)
    expect(docEq.json).toBe(true)

    const agentSep = executionInvocation(["--print-logs", "false", "agent", "list", "--json", "--df-unknown"])
    const agentEq = executionInvocation(["--print-logs=false", "agent", "list", "--json", "--df-unknown"])
    expect(agentSep.json).toBe(true)
    expect(agentEq.json).toBe(true)
  })

  test("DF-05: Global --print-logs rejects invalid boolean assignments and contradictory pairs", () => {
    expect(() =>
      assertValidCliBooleanFlags(["db", "SELECT 27 AS round", "--format", "json", "--print-logs=invalid"]),
    ).toThrow(/Invalid --print-logs value "invalid"/)

    expect(() =>
      assertValidCliBooleanFlags(["--print-logs", "--no-print-logs", "db", "SELECT 27 AS round"]),
    ).toThrow(/Conflicting --print-logs values/)

    expect(() =>
      assertValidCliBooleanFlags(["db", "path", "--print-logs=invalid"]),
    ).toThrow(/Invalid --print-logs value "invalid"/)

    // Explicit false control remains valid
    expect(() =>
      assertValidCliBooleanFlags(["db", "SELECT 27 AS round", "--format", "json", "--print-logs=false"]),
    ).not.toThrow()
  })

  test("DF-04: Project-config-writing route OpenAPI 400 schemas include ProjectConfigDisabledError", async () => {
    const spec = (await generateOpenApiSpec()) as {
      paths?: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>>
    }
    const routes: Array<[string, string]> = [
      ["/mcp", "post"],
      ["/mcp", "delete"],
      ["/chat/capability", "patch"],
      ["/work/capability", "patch"],
      ["/skill/mount", "patch"],
      ["/skill/mount/batch", "post"],
      ["/skill/import-file", "post"],
    ]
    for (const [routePath, method] of routes) {
      const resp400 = spec.paths?.[routePath]?.[method]?.responses?.["400"]
      const serialized = JSON.stringify(resp400 ?? {})
      expect(serialized).toContain("ProjectConfigDisabledError")
    }
  })
})
