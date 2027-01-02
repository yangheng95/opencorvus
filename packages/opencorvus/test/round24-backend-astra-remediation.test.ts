import { describe, expect, test } from "bun:test"
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { tmpdir } from "./fixture/fixture"
import { historyThrough } from "../src/session/session-history-selection"
import type { Message } from "../src/session/message"
import { namedErrorStatus, readExplicitRequestIDHeader } from "../src/server/error-handler"
import { isPersistedCompactionNotSmaller } from "../src/session/loop-compaction-control"
import { DeliveryCommand } from "../src/channel/ingress/delivery"
import { ControlMessageInput } from "../src/control/message-schema"
import { SkillManager } from "../src/skill/manager"
import { CreateAutomationBody, UpdateAutomationBody } from "../src/scheduler/automation/commands"
import { DiscoverProviderModelsInput, ProviderAuthMethodInput } from "../src/provider/operations"
import { Session } from "../src/session"
import { SessionControl } from "../src/session/control"
import { SessionInbox } from "../src/session/inbox"
import { compactionRequestControlID } from "../src/server/routes/session/shared"
import { Identifier } from "../src/id/id"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

function makeUserMessage(id: string, sessionID: string, created: number): Message.WithParts {
  return {
    info: {
      id,
      sessionID,
      role: "user",
      time: { created },
      agent: "coding",
      model: { providerID: "mock", modelID: "astra" },
    } as Message.User,
    parts: [
      {
        id: `prt_${id}`,
        sessionID,
        messageID: id,
        type: "text",
        text: `user-${id}`,
      } as Message.TextPart,
    ],
  }
}

function makeAssistantMessage(
  id: string,
  sessionID: string,
  parentID: string,
  created: number,
  options?: {
    agent?: string
    summary?: true
    anchorID?: string
    tailStartID?: string
  },
): Message.WithParts {
  const isSummary = options?.summary === true
  return {
    info: {
      id,
      sessionID,
      role: "assistant",
      parentID,
      time: { created, completed: created + 10 },
      agent: options?.agent ?? (isSummary ? "compaction" : "coding"),
      modelID: "astra",
      providerID: "mock",
      mode: isSummary ? "compaction" : "coding",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
      ...(isSummary ? { summary: true as const } : {}),
    } as Message.Assistant,
    parts: isSummary
      ? [
          {
            id: `prt_cmp_${id}`,
            sessionID,
            messageID: id,
            type: "compaction",
            auto: false,
            anchor_id: options?.anchorID,
            ...(options?.tailStartID ? { tail_start_id: options.tailStartID } : {}),
          } as Message.CompactionPart,
          {
            id: `prt_txt_${id}`,
            sessionID,
            messageID: id,
            type: "text",
            text: "Summary of PLUM-ROOK-9281",
          } as Message.TextPart,
        ]
      : [
          {
            id: `prt_txt_${id}`,
            sessionID,
            messageID: id,
            type: "text",
            text: `reply-${id}`,
          } as Message.TextPart,
        ],
  }
}

describe("Round 24 Backend Astra Remediation (Slices CS-CT, Wave 171)", () => {
  test("CS-01: historyThrough excludes compaction summary when summarized assistant reply lies beyond the cut", () => {
    const sid = "ses_r24_cs01"
    const u1 = makeUserMessage("msg_01", sid, 100)
    const a1 = makeAssistantMessage("msg_02", sid, "msg_01", 110)
    const u2 = makeUserMessage("msg_03", sid, 120)
    const a2 = makeAssistantMessage("msg_04", sid, "msg_03", 130)
    const cmp = makeAssistantMessage("msg_05", sid, "msg_03", 140, {
      agent: "compaction",
      summary: true,
      anchorID: "msg_01",
    })
    const u3 = makeUserMessage("msg_06", sid, 150)
    const transcript = [u1, a1, u2, a2, cmp, u3]

    // Cutting through u2 (index 2) excludes a2 (index 3) and therefore excludes cmp (index 4).
    const cutAtU2 = historyThrough(transcript, 2)
    expect(cutAtU2.map((item) => item.info.id)).toEqual(["msg_01", "msg_02", "msg_03"])

    // Cutting through a2 (index 3) covers the full folded span [msg_02, msg_03, msg_04] and admits cmp.
    const cutAtA2 = historyThrough(transcript, 3)
    expect(cutAtA2.map((item) => item.info.id)).toEqual(["msg_01", "msg_02", "msg_03", "msg_04", "msg_05"])
  })

  test("CS-08 & CS-10: SessionDeletionInProgressError maps to 409 and comma-folded request headers reject with 400", () => {
    const err = Object.assign(new Error("deletion in progress"), { name: "SessionDeletionInProgressError" })
    expect(namedErrorStatus(err)).toBe(409)

    expect(readExplicitRequestIDHeader("valid-key-123")).toBe("valid-key-123")
    expect(() => readExplicitRequestIDHeader("ac, dc")).toThrow(/single identifier without commas/i)
    expect(() => readExplicitRequestIDHeader("same, same")).toThrow(/single identifier without commas/i)
    expect(() => readExplicitRequestIDHeader("   ")).toThrow(/must not be blank/i)
  })

  test("CS-09: persisted CompactionSummaryInvalidError(reason=not_smaller) replays as 200 false", async () => {
    expect(
      isPersistedCompactionNotSmaller({
        error_name: "CompactionSummaryInvalidError",
        error_reason: "not_smaller",
      }),
    ).toBe(true)
    expect(
      isPersistedCompactionNotSmaller({
        error_name: "CompactionSummaryInvalidError",
        error_data: { reason: "not_smaller", message: "not smaller" },
      }),
    ).toBe(true)
    expect(
      isPersistedCompactionNotSmaller({
        error_name: "CompactionSummaryInvalidError",
        error_reason: "empty_text",
      }),
    ).toBe(false)

    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CS-09 replay" })
        const reqID = "r24-cs09-not-smaller"
        const controlID = compactionRequestControlID(session.id, reqID)
        SessionControl.create({
          id: controlID,
          sessionID: session.id,
          kind: "manual_summarize",
          payload: {
            source_user_message_id: Identifier.ascending("message"),
            model: { providerID: "mock", modelID: "astra" },
            overflow: false,
          },
        })
        SessionControl.fail({
          id: controlID,
          sessionID: session.id,
          error: "CompactionSummaryInvalidError: summary not smaller",
          payload: {
            error_name: "CompactionSummaryInvalidError",
            error_reason: "not_smaller",
            error_message: "Compaction summary was not smaller than source history",
            error_data: { reason: "not_smaller", message: "Compaction summary was not smaller than source history" },
          },
        })

        const res = await Server.App().request(`/session/${session.id}/summarize`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "Idempotency-Key": reqID,
          },
          body: JSON.stringify({ providerID: "mock", modelID: "astra", auto: false }),
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toBe(false)
      },
    })
  })

  test("CS-02, CS-03, CS-04, CS-05, CS-11, CS-12, CS-13: strict session create, execution, delete, inbox, and reads", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // CS-12: POST /session rejects unknown body fields such as body requestID
        const badCreate = await Server.App().request("/session", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ kind: "assistant", requestID: "misplaced-id" }),
        })
        expect(badCreate.status).toBe(400)

        const createdRes = await Server.App().request("/session", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "r24-cs12-valid",
          },
          body: JSON.stringify({ kind: "assistant", title: "CS Session" }),
        })
        expect(createdRes.status).toBe(200)
        const session = (await createdRes.json()) as { id: string }

        // CS-02: /command and /shell reject unknown fields like dryRun
        const msgID1 = Identifier.ascending("message")
        const badCmd = await Server.App().request(`/session/${session.id}/command`, {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ messageID: msgID1, command: "review", arguments: "", dryRun: true }),
        })
        expect(badCmd.status).toBe(400)

        const msgID2 = Identifier.ascending("message")
        const badShell = await Server.App().request(`/session/${session.id}/shell`, {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({
            messageID: msgID2,
            agent: "coding",
            command: "echo test",
            dryRun: true,
          }),
        })
        expect(badShell.status).toBe(400)

        // CS-13: /inbox, /diff, /turn-artifacts reject unknown query params
        expect(
          (await Server.App().request(`/session/${session.id}/inbox?unexpected=1`, { headers: PROJECT_HEADERS(tmp.path) })).status,
        ).toBe(400)
        expect(
          (await Server.App().request(`/session/${session.id}/diff?unexpected=1`, { headers: PROJECT_HEADERS(tmp.path) })).status,
        ).toBe(400)
        expect(
          (await Server.App().request(`/session/${session.id}/turn-artifacts?unexpected=1`, { headers: PROJECT_HEADERS(tmp.path) })).status,
        ).toBe(400)

        // CS-11: POST /inbox honors x-opencorvus-request-id header deduplication and rejects header/body conflict
        const enqueueBody = JSON.stringify({ wakeup: false, parts: [{ type: "text", text: "queued once" }] })
        const inbox1 = await Server.App().request(`/session/${session.id}/inbox`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "r24-inbox-hdr",
          },
          body: enqueueBody,
        })
        expect(inbox1.status).toBe(200)
        const item1 = (await inbox1.json()) as { item: { id: string }; deduplicated: boolean }
        expect(item1.deduplicated).toBe(false)

        const inbox2 = await Server.App().request(`/session/${session.id}/inbox`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "r24-inbox-hdr",
          },
          body: enqueueBody,
        })
        expect(inbox2.status).toBe(200)
        const item2 = (await inbox2.json()) as { item: { id: string }; deduplicated: boolean }
        expect(item2.deduplicated).toBe(true)
        expect(item2.item.id).toBe(item1.item.id)

        const inboxConflict = await Server.App().request(`/session/${session.id}/inbox`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "hdr-a",
          },
          body: JSON.stringify({ requestID: "body-b", wakeup: false, parts: [{ type: "text", text: "conflict" }] }),
        })
        expect(inboxConflict.status).toBe(400)

        // CS-04 & CS-05: /inbox/resume, DELETE /inbox/:itemID, DELETE /inbox reject malformed/extra JSON bodies
        const badResume = await Server.App().request(`/session/${session.id}/inbox/resume`, {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: "{bogus",
        })
        expect(badResume.status).toBe(400)

        const badRemove = await Server.App().request(`/session/${session.id}/inbox/${item1.item.id}`, {
          method: "DELETE",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: "{malformed",
        })
        expect(badRemove.status).toBe(400)

        const revision = SessionInbox.view(session.id).revision
        const badClear = await Server.App().request(`/session/${session.id}/inbox?expectedRevision=${revision}`, {
          method: "DELETE",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: '{"":1,"":2}',
        })
        expect(badClear.status).toBe(400)
        expect(SessionInbox.view(session.id).nextTurn.length).toBe(1)

        // CS-03 / CT-01: DELETE /session/:id rejects misplaced/malformed body and preserves session
        const badDelete = await Server.App().request(`/session/${session.id}`, {
          method: "DELETE",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ expectedArchivedAt: 1 }),
        })
        expect(badDelete.status).toBe(400)

        const stillAlive = await Server.App().request(`/session/${session.id}`, { headers: PROJECT_HEADERS(tmp.path) })
        expect(stillAlive.status).toBe(200)
      },
    })
  })

  test("CS-06 & CS-07: QuickNote item routes and DELETE /file/item reject invalid query or body inputs", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const created = await Server.App().request("/api/v1/notes", {
          method: "POST",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: JSON.stringify({ content: "Round 24 quicknote" }),
        })
        expect(created.status).toBe(200)
        const noteID = ((await created.json()) as { data: { note_id: string } }).data.note_id

        expect(
          (await Server.App().request(`/api/v1/notes/${noteID}?unknown=1`, { headers: PROJECT_HEADERS(tmp.path) })).status,
        ).toBe(400)
        expect(
          (
            await Server.App().request(`/api/v1/notes/${noteID}?unknown=1`, {
              method: "PATCH",
              headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
              body: JSON.stringify({ content: "mutated" }),
            })
          ).status,
        ).toBe(400)
        expect(
          (
            await Server.App().request(`/api/v1/notes/${noteID}`, {
              method: "DELETE",
              headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
              body: '{"":1,"":2}',
            })
          ).status,
        ).toBe(400)

        const stillPresent = await Server.App().request(`/api/v1/notes/${noteID}`, { headers: PROJECT_HEADERS(tmp.path) })
        expect(stillPresent.status).toBe(200)

        const badFileDel = await Server.App().request("/file/item?path=README.md", {
          method: "DELETE",
          headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
          body: "{malformed",
        })
        expect(badFileDel.status).toBe(400)
      },
    })
  })

  test("CT-02, CT-04, CT-05, CT-06, CT-09: strict schemas for delivery, control request_id, skill policy, automation model, and provider discovery/auth", () => {
    // CT-02
    expect(
      DeliveryCommand.safeParse({ platform: "slack", command: { kind: "begin", id: 1, dryRun: true } }).success,
    ).toBe(false)
    expect(
      DeliveryCommand.safeParse({ platform: "slack", extra: 1, command: { kind: "pending", after: 0 } }).success,
    ).toBe(false)
    expect(
      DeliveryCommand.safeParse({ platform: "slack", command: { kind: "pending", after: 0 } }).success,
    ).toBe(true)

    // CT-04
    expect(
      ControlMessageInput.safeParse({ surface: "gateway", text: "hi", request_id: "   " }).success,
    ).toBe(false)
    expect(
      ControlMessageInput.safeParse({ surface: "gateway", text: "hi", request_id: "ct-valid-1" }).success,
    ).toBe(true)

    // CT-05
    expect(SkillManager.PolicyInput.safeParse({ name: "demo", action: "deny", dryRun: true }).success).toBe(false)
    expect(SkillManager.PolicyInput.safeParse({ name: "demo", action: "deny" }).success).toBe(true)

    // CT-06
    expect(
      CreateAutomationBody.safeParse({
        name: "Daily",
        prompt: "Run check",
        target: { scope: "global" },
        recurrence: "DTSTART:20300101T000000Z\nRRULE:FREQ=DAILY;COUNT=2",
        model: { providerID: "mock", modelID: "astra", variant: "extra" },
      }).success,
    ).toBe(false)
    expect(
      UpdateAutomationBody.safeParse({
        expectedRevisionId: "rev_1",
        model: { providerID: "mock", modelID: "astra", ignored: true },
      }).success,
    ).toBe(false)

    // CT-09
    expect(
      DiscoverProviderModelsInput.safeParse({ api: "http://127.0.0.1:18745/v1", modelId: "astra" }).success,
    ).toBe(false)
    expect(ProviderAuthMethodInput.safeParse({ method: -0.5 }).success).toBe(false)
    expect(ProviderAuthMethodInput.safeParse({ method: 0, dryRun: true }).success).toBe(false)
    expect(ProviderAuthMethodInput.safeParse({ method: 0 }).success).toBe(true)
  })

  test("CT-01, CT-07, CT-08, CT-10: strict queries and empty optional bodies across config, project, mission-skill, channel, provider, memory, and automations", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // CT-07: strict scope & parameterless reads
        for (const url of [
          "/mission-skill/catalog?sessionId=ses_typo",
          "/config/prompt?sessionId=ses_typo",
          "/config?unknown=1",
          "/config/providers?unknown=1",
          "/global/config?unknown=1",
          "/project?unknown=1",
          "/project/current?unknown=1",
          "/channel/message/slack/ct-c0?projectId=prj_typo",
          "/channel/attachment/att_1?extra=1",
        ]) {
          const res = await Server.App().request(url, { headers: PROJECT_HEADERS(tmp.path) })
          expect(res.status, `expected 400 for ${url}`).toBe(400)
        }

        // CT-08: provider refresh routes reject malformed/extra JSON bodies
        for (const url of [
          "/provider/refresh",
          "/provider/models/refresh",
          "/global/providers/refresh",
          "/global/providers/models/refresh",
        ]) {
          const res = await Server.App().request(url, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body: JSON.stringify({ dryRun: true }),
          })
          expect(res.status, `expected 400 for ${url}`).toBe(400)
        }

        // CT-01: provider/memory/automation DELETE routes reject unexpected bodies
        expect(
          (
            await Server.App().request("/provider/nonexistent", {
              method: "DELETE",
              headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
              body: "{broken",
            })
          ).status,
        ).toBe(400)
        expect(
          (
            await Server.App().request("/global/providers/nonexistent", {
              method: "DELETE",
              headers: { "content-type": "application/json" },
              body: '{"":1,"":2}',
            })
          ).status,
        ).toBe(400)
        expect(
          (
            await Server.App().request("/global/user-memory/notes/mem_1", {
              method: "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ dryRun: true }),
            })
          ).status,
        ).toBe(400)
        expect(
          (
            await Server.App().request("/global/automations/atm_1?expectedRevisionId=rev_1", {
              method: "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ dryRun: true }),
            })
          ).status,
        ).toBe(400)

        // CT-10: POST /global/automations and POST /global/user-memory/notes reject unknown query options
        expect(
          (
            await Server.App().request("/global/automations?dryRun=true", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                name: "CT10",
                prompt: "Run",
                target: { scope: "global" },
                recurrence: "DTSTART:20300101T000000Z\nRRULE:FREQ=DAILY;COUNT=1",
              }),
            })
          ).status,
        ).toBe(400)
        expect(
          (
            await Server.App().request("/global/user-memory/notes?dryRun=true", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ content: "CT10 note" }),
            })
          ).status,
        ).toBe(400)
      },
    })
  })

  test("CT-03: header-only x-opencorvus-request-id retries converge on one resource and reject conflicts", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const hdr = `r24-ct03-chat-${Date.now()}`
        const chat1 = await Server.App().request("/global/chat", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-request-id": hdr },
          body: "{}",
        })
        expect(chat1.status).toBe(201)
        const c1 = (await chat1.json()) as { session: { id: string } }

        const chat2 = await Server.App().request("/global/chat", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-request-id": hdr },
          body: "{}",
        })
        expect(chat2.status).toBe(201)
        const c2 = (await chat2.json()) as { session: { id: string } }
        expect(c2.session.id).toBe(c1.session.id)

        const conflict = await Server.App().request("/global/chat", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-request-id": "hdr-x" },
          body: JSON.stringify({ requestID: "body-y" }),
        })
        expect(conflict.status).toBe(400)

        const gwConflict = await Server.App().request("/gateway/control/action", {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-request-id": "hdr-gw-1",
          },
          body: JSON.stringify({
            action: "create_task",
            request: "Conflict test",
            productPillar: "code",
            promptProfile: "base",
            request_id: "body-gw-2",
          }),
        })
        expect(gwConflict.status).toBe(400)
      },
    })
  })
})
