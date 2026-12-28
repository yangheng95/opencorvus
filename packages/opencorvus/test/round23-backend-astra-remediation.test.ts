import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { findDuplicateJsonObjectKey } from "../src/server/json-duplicate-key"
import { ImportFileInvalidJsonError, readSessionImportFile } from "../src/cli/cmd/import"
import {
  CompactionCancelledError,
  findCompactionCancelledError,
  summaryControlFailure,
} from "../src/session/loop-compaction-control"
import { ExecutionCancellationError, createExecutionCancellationOrigin } from "../src/session/prompt/cancellation"
import { PublicCreateTaskInput } from "../src/engine/model-task"
import { GlobalTaskCreateInput } from "../src/task-api/global-task-request"
import { ProviderConnectionTestInput } from "../src/provider/operations"
import { createProjectEventSSEListener } from "../src/server/routes/app"
import {
  acquireExternalDeletionWatcher,
  createSessionDeletionDeduplicator,
} from "../src/server/routes/global-events"
import {
  isLocalSessionDeletionPublished,
  markLocalSessionDeletionPublished,
  readLatestSessionDeletionRowID,
  readSessionDeletionBoundariesSince,
} from "../src/task-api/retention-boundaries"
import { ProtocolStore } from "../src/protocol/store"
import { Database, eq } from "../src/storage/db"
import { Session } from "../src/session"
import { SessionTable } from "../src/session/session.sql"
import { SessionControl } from "../src/session/control"
import { GlobalBus } from "../src/bus/global"
import { squadRemovalDirectories } from "../src/mission/squad-dependencies"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

describe("Round 23 Backend Astra Remediation (Slices CO-CP, Wave 169)", () => {
  test("CO-05: findDuplicateJsonObjectKey, HTTP routes, and CLI import reject duplicate empty-string keys", async () => {
    expect(findDuplicateJsonObjectKey('{"":1,"":2}')).toBe("")
    expect(findDuplicateJsonObjectKey('{"":{"a":1,"a":2}}')).toBe(".a")
    expect(findDuplicateJsonObjectKey('{"a":1,"b":2}')).toBeUndefined()

    const tmpFile = path.join(os.tmpdir(), `round23-empty-dup-${Date.now()}.json`)
    await fs.writeFile(tmpFile, '{"":0,"":1}', "utf8")
    try {
      await expect(readSessionImportFile(tmpFile)).rejects.toBeInstanceOf(ImportFileInvalidJsonError)
    } finally {
      await fs.rm(tmpFile, { force: true })
    }

    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const res = await Server.App().request("/file/stat", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
          },
          body: '{"":1,"":2,"paths":["README.md"]}',
        })
        expect(res.status).toBe(400)
        const body = (await res.json()) as { data?: { message?: string } }
        expect(body.data?.message).toContain('Duplicate JSON object key at ""')
      },
    })
  })

  test("CO-01 & CO-02: session.deleted deduplicates by occurrenceID and project /event watcher delivers cross-process deletions", async () => {
    const accept = createSessionDeletionDeduplicator()
    const payloadA = {
      occurrenceID: "bus-occurrence:test-1",
      type: Session.Event.Deleted.type,
      properties: { info: { id: "ses_dedupe_1" } },
    }
    expect(accept(payloadA)).toBe(true)
    expect(accept(payloadA)).toBe(false)
    expect(
      accept({
        type: Session.Event.Deleted.type,
        properties: { info: { id: "ses_dedupe_1" } },
      }),
    ).toBe(false)

    const written: string[] = []
    const listener = createProjectEventSSEListener({
      directory: "/proj/a",
      write: async (data) => {
        written.push(data)
      },
      closeAfterDelivery: () => {},
    })
    expect(listener({ directory: "/proj/a", payload: payloadA })).toEqual({
      status: "accepted",
      eventType: Session.Event.Deleted.type,
    })
    expect(listener({ directory: "/proj/a", payload: payloadA })).toEqual({ status: "ignored" })
    expect(written).toHaveLength(1)

    markLocalSessionDeletionPublished("ses_local_pub_1", "bus-occurrence:local-1")
    expect(isLocalSessionDeletionPublished("ses_local_pub_1", "bus-occurrence:local-1")).toBe(true)
    expect(isLocalSessionDeletionPublished("ses_local_pub_1", "bus-occurrence:other")).toBe(false)

    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const created = await Session.create({ kind: "assistant", title: "Cross-process delete test" })
        const beforeRowID = readLatestSessionDeletionRowID()
        const received: Array<{ directory?: string; payload?: unknown }> = []
        const onGlobal = (event: { directory?: string; payload?: unknown }) => {
          if (
            event.directory === created.directory &&
            event.payload &&
            typeof event.payload === "object" &&
            (event.payload as { type?: unknown }).type === Session.Event.Deleted.type
          ) {
            received.push(event)
          }
        }
        GlobalBus.on("event", onGlobal)
        const releaseWatcher = acquireExternalDeletionWatcher()
        try {
          const simulatedOccurrence = `bus-occurrence:cli-${Date.now()}`
          Database.immediateTransaction((db) => {
            ProtocolStore.appendEventInTransaction({
              kind: "event",
              type: "session.deleted",
              aggregate: "session",
              aggregate_id: created.id,
              source: "session.delete",
              payload: { info: created, occurrenceID: simulatedOccurrence },
            })
            db.delete(SessionTable).where(eq(SessionTable.id, created.id)).run()
          })
          const rows = readSessionDeletionBoundariesSince(beforeRowID)
          const match = rows.find((row) => row.sessionID === created.id)
          expect(match?.occurrenceID).toBe(simulatedOccurrence)
          expect(match?.info?.id).toBe(created.id)

          const deadline = Date.now() + 2_000
          while (received.length === 0 && Date.now() < deadline) {
            await Bun.sleep(50)
          }
          expect(received).toHaveLength(1)
          const deliveredPayload = received[0]!.payload as {
            occurrenceID?: string
            properties?: { info?: { id?: string } }
          }
          expect(deliveredPayload.occurrenceID).toBe(simulatedOccurrence)
          expect(deliveredPayload.properties?.info?.id).toBe(created.id)
        } finally {
          releaseWatcher()
          GlobalBus.off("event", onGlobal)
        }
      },
    })
  })

  test("CO-04: cancelled compaction preserves sessionID, controlID, source, and requestID across replay", () => {
    const origin = createExecutionCancellationOrigin({
      actor: "user",
      source: "session.abort",
      surface: "http.session.abort",
      requestID: "req-abort-123",
      reason: "session aborted",
      targetSessionID: "ses_cancel_target",
    })
    const cancelErr = new ExecutionCancellationError({
      source: "session_prompt",
      message: "session aborted",
      sessionID: "ses_cancel_target",
      origin,
    })
    const converted = findCompactionCancelledError(cancelErr, {
      sessionID: "ses_cancel_target",
      controlID: "sctl_cancel_1",
    })
    expect(converted?.data).toEqual({
      sessionID: "ses_cancel_target",
      controlID: "sctl_cancel_1",
      message: "session aborted",
      source: "session.abort",
      requestID: "req-abort-123",
    })

    const backfilled = findCompactionCancelledError(
      new CompactionCancelledError({ sessionID: "", message: "session aborted" }),
      { sessionID: "ses_backfilled", controlID: "sctl_backfilled" },
    )
    expect(backfilled?.data.sessionID).toBe("ses_backfilled")
    expect(backfilled?.data.controlID).toBe("sctl_backfilled")

    const reconstructed = summaryControlFailure({
      id: "sctl_cancel_1",
      sessionID: "ses_cancel_target",
      kind: "manual_summarize",
      status: "failed",
      payload: {
        source_user_message_id: "msg_1",
        error_name: CompactionCancelledError.name,
        error_reason: "cancelled",
        error_message: "session aborted",
        error_data: converted!.data,
      },
      timeCreated: Date.now(),
      timeUpdated: Date.now(),
    } as SessionControl.Record)
    expect(CompactionCancelledError.isInstance(reconstructed)).toBe(true)
    if (CompactionCancelledError.isInstance(reconstructed)) {
      expect(reconstructed.data).toEqual({
        sessionID: "ses_cancel_target",
        controlID: "sctl_cancel_1",
        message: "session aborted",
        source: "session.abort",
        requestID: "req-abort-123",
      })
    }
  })

  test("CO-09, CO-10, CO-11: permission routes enforce strict reply body, strict empty revoke body, and strict list queries", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const headers = PROJECT_HEADERS(tmp.path)
        const replyRes = await Server.App().request("/permission/perm_test_123456/reply", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ decision: "once", unexpectedField: true }),
        })
        expect(replyRes.status).toBe(400)

        for (const badBody of ["{malformed", '{"":1,"":2}', JSON.stringify({ force: true })]) {
          const revokeRes = await Server.App().request("/permission/grants/perm_grant_123456/revoke", {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: badBody,
          })
          expect(revokeRes.status).toBe(400)
        }

        for (const route of ["/permission?limit=1", "/permission/grants?limit=1", "/permission/history?limit=1"]) {
          const queryRes = await Server.App().request(route, { headers })
          expect(queryRes.status).toBe(400)
        }

        const validList = await Server.App().request("/permission", { headers })
        expect(validList.status).toBe(200)
      },
    })
  })

  test("CO-12: continuous-goal routes validate x-opencorvus-request-id against body requestID", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const headers = {
          ...PROJECT_HEADERS(tmp.path),
          "content-type": "application/json",
        }
        const conflictRes = await Server.App().request("/continuous-goal/chat/ses_goal_1", {
          method: "POST",
          headers: { ...headers, "x-opencorvus-request-id": "hdr-conflict" },
          body: JSON.stringify({ requestID: "body-req-1", objective: "Keep shipping" }),
        })
        expect(conflictRes.status).toBe(400)

        const blankHeaderRes = await Server.App().request("/continuous-goal/chat/ses_goal_1", {
          method: "PATCH",
          headers: { ...headers, "x-opencorvus-request-id": "   " },
          body: JSON.stringify({
            requestID: "body-req-2",
            goalID: "goal_1",
            expectedRevision: "rev_1",
            status: "paused",
            reason: "pause test",
          }),
        })
        expect(blankHeaderRes.status).toBe(400)
      },
    })
  })

  test("CO-13: file and search routes reject unknown query and body fields", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const headers = PROJECT_HEADERS(tmp.path)
        for (const url of [
          "/find?pattern=test&unknown=1",
          "/find/file?query=test&unknown=1",
          "/file?path=.&unknown=1",
          "/file/content?path=README.md&unknown=1",
          "/file/download?path=README.md&unknown=1",
          "/file/status?unknown=1",
        ]) {
          const res = await Server.App().request(url, { headers })
          expect(res.status).toBe(400)
        }

        const statRes = await Server.App().request("/file/stat", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ paths: ["README.md"], extra: true }),
        })
        expect(statRes.status).toBe(400)
      },
    })
  })

  test("CP-01: Task and Global Task requestID enforce 200-char upper bound", () => {
    const base = {
      productPillar: "code" as const,
      request: "Run task",
      promptProfile: "opencorvus/dynamic",
    }
    expect(PublicCreateTaskInput.safeParse({ ...base, requestID: "a".repeat(200) }).success).toBe(true)
    const tooLongTask = PublicCreateTaskInput.safeParse({ ...base, requestID: "a".repeat(201) })
    expect(tooLongTask.success).toBe(false)

    expect(GlobalTaskCreateInput.safeParse({ ...base, requestID: "b".repeat(200) }).success).toBe(true)
    const tooLongGlobal = GlobalTaskCreateInput.safeParse({ ...base, requestID: "b".repeat(201) })
    expect(tooLongGlobal.success).toBe(false)
  })

  test("CP-02: provider test routes reject unknown modelId typo and blank modelID", async () => {
    expect(ProviderConnectionTestInput.safeParse({}).success).toBe(true)
    expect(ProviderConnectionTestInput.safeParse({ modelID: "gpt-test" }).success).toBe(true)
    expect(ProviderConnectionTestInput.safeParse({ modelID: "" }).success).toBe(false)
    expect(ProviderConnectionTestInput.safeParse({ modelID: "   " }).success).toBe(false)
    expect(ProviderConnectionTestInput.safeParse({ modelId: "gpt-test" }).success).toBe(false)

    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        for (const endpoint of ["/provider/mock-p/test", "/global/providers/mock-p/test"]) {
          for (const body of [{ modelId: "typo" }, { modelID: "" }, { modelID: "   " }]) {
            const res = await Server.App().request(endpoint, {
              method: "POST",
              headers: {
                ...(endpoint.startsWith("/provider") ? PROJECT_HEADERS(tmp.path) : {}),
                "content-type": "application/json",
              },
              body: JSON.stringify(body),
            })
            expect(res.status).toBe(400)
          }
        }
      },
    })
  })

  test("CP-03 & CP-04: skill install/remove and global user-memory organize reject unknown/malformed bodies", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const headers = { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" }
        const installRes = await Server.App().request("/skill/install", {
          method: "POST",
          headers,
          body: JSON.stringify({ kind: "path", value: tmp.path, dryRun: true }),
        })
        expect(installRes.status).toBe(400)

        const removeRes = await Server.App().request("/skill/remove", {
          method: "POST",
          headers,
          body: JSON.stringify({ source: tmp.path, dryRun: true }),
        })
        expect(removeRes.status).toBe(400)

        for (const badBody of ["{invalid", '{"":1,"":2}', JSON.stringify({ force: true })]) {
          const organizeRes = await Server.App().request("/global/user-memory/organize", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: badBody,
          })
          expect(organizeRes.status).toBe(400)
        }
      },
    })
  })

  test("CP-05: catalog read routes enforce strict query validation", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const headers = PROJECT_HEADERS(tmp.path)
        for (const url of [
          "/skill?limit=1",
          "/skill/installed?limit=1",
          "/skill/issues?limit=1",
          "/skill/directories?limit=1",
          "/mcp?limit=1",
          "/mcp/project?limit=1",
          "/mcp/tools?limit=1",
          "/gateway/stats?unknown=1",
          "/gateway/capabilities?unknown=1",
          "/channel?limit=1",
          "/channel/runtime?limit=1",
          "/provider?limit=1",
        ]) {
          const res = await Server.App().request(url, { headers })
          expect(res.status).toBe(400)
        }

        for (const globalUrl of ["/global/providers?limit=1", "/global/providers?directory=a&directory=b"]) {
          const res = await Server.App().request(globalUrl)
          expect(res.status).toBe(400)
        }

        expect((await Server.App().request("/global/providers")).status).toBe(200)
      },
    })
  })

  test("CP-06: squadRemovalDirectories emits replacement-accurate error message when blocked by Mission", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const missionID = "round23"
        await Session.create({
          kind: "mission",
          title: "Holding Mission",
          metadata: {
            mission: {
              id: missionID,
              channelKey: `mission:${missionID}`,
              cwd: tmp.path,
              productPillar: "work",
              visibleExpertSquadIDs: ["atlas-squad"],
            },
          },
        })

        let replaceErr: Error | undefined
        try {
          await squadRemovalDirectories({
            id: "atlas-squad",
            projectDirectory: tmp.path,
            installationScope: "project",
            operation: "replace",
          })
        } catch (error) {
          replaceErr = error as Error
        }
        expect(replaceErr?.message).toContain('Cannot replace expert squad "atlas-squad"')
        expect(replaceErr?.message).toContain(missionID)

        let uninstallErr: Error | undefined
        try {
          await squadRemovalDirectories({
            id: "atlas-squad",
            projectDirectory: tmp.path,
            installationScope: "project",
            operation: "uninstall",
          })
        } catch (error) {
          uninstallErr = error as Error
        }
        expect(uninstallErr?.message).toContain('Cannot uninstall expert squad "atlas-squad"')
        expect(uninstallErr?.message).toContain("Delete those Mission(s) before uninstalling.")
      },
    })
  })
})
