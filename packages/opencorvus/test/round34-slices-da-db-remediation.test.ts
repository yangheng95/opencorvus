import { afterEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionInbox } from "@/session/inbox"
import { summarizeSettledTurnUsage } from "@/session/turn-usage"
import { Database } from "@/storage/db"
import { PartTable } from "@/session/session.sql"
import { AttachmentStore } from "@/storage/attachment-store"
import { collectReferencedNames } from "@/storage/attachment-retention"
import { serverErrorResponse } from "@/server/error-handler"
import { SessionLifecycleRoutes } from "@/server/routes/session/lifecycle"
import { SessionMessageRoutes } from "@/server/routes/session/messages"
import { compactionRequestControlID } from "@/server/routes/session/shared"
import { UsageStats } from "@/usage"
import { missionRecord, missionStatusRecord } from "@/mission/projection"
import { ensureMissionSession } from "@/mission/session"
import { Project } from "@/project/project"
import { Question } from "@/question"
import { registeredCommandNames, cliOutputCapabilities } from "@/cli/command-info"
import { projectConversationView } from "@/conversation/view"
import { resolveTableOrJsonOutputFormat } from "@/cli/run-error"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { $ } from "bun"
import path from "node:path"

afterEach(async () => {
  await resetMemoryDatabase()
})

describe("Round 34 Slices DA & DB backend remediation", () => {
  test("DA-01: pending and claimed session inbox attachments stay retained until removed or admitted", async () => {
    const project = await memoryProject("r34-da01")
    const { projectID, sessionID, storedUrl, expectedName } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DA-01 Inbox retention" })
        const stored = await AttachmentStore.write(
          Instance.project.id,
          Buffer.from("round34 inbox attachment bytes", "utf8"),
          "text/plain",
          "queued.txt",
        )
        return {
          projectID: Instance.project.id,
          sessionID: session.id,
          storedUrl: stored.url,
          expectedName: path.posix.basename(stored.url).toLowerCase(),
        }
      },
    })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const occurrence = Project.occurrence(projectID)!
        const enqueued = SessionInbox.enqueue(
          {
            sessionID,
            requestID: "r34-da01-req",
            lane: "next_turn",
            parts: [
              { type: "text", text: "Read queued attachment" },
              { type: "file", mime: "text/plain", filename: "queued.txt", url: storedUrl },
            ],
          },
          { wakeup: false },
        )

        const retainedWhileQueued = collectReferencedNames(projectID).get(projectID)
        expect(retainedWhileQueued?.has(expectedName)).toBe(true)

        let deleteError: unknown
        try {
          await AttachmentStore.deletePublished({
            projectID,
            generation: occurrence.generation,
            worktree: occurrence.project.worktree,
            name: expectedName,
          })
        } catch (error) {
          deleteError = error
        }
        expect(AttachmentStore.ReferencedError.isInstance(deleteError)).toBe(true)
        if (AttachmentStore.ReferencedError.isInstance(deleteError)) {
          expect(deleteError.data.reason).toBe("referenced")
        }

        // Removing the pending inbox item releases the reference so operator delete succeeds.
        SessionInbox.remove({ sessionID, itemID: enqueued.item.id })
        const retainedAfterRemove = collectReferencedNames(projectID).get(projectID)
        expect(retainedAfterRemove?.has(expectedName) ?? false).toBe(false)

        const deleted = await AttachmentStore.deletePublished({
          projectID,
          generation: occurrence.generation,
          worktree: occurrence.project.worktree,
          name: expectedName,
        })
        expect(deleted.bytesFreed).toBe(30)
      },
    })
  })

  test("DA-02: recovered Mission with pending Question keeps interruptible=true, status=running, and boardLane=attention", async () => {
    const project = await memoryProject("r34-da02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const missionID = "wake-r34-da02-cold"
        const missionSession = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["dynamic"],
          initialTitle: "DA-02 Cold Mission Question",
        })
        const settledPrompt = Question.ask({
          sessionID: missionSession.id,
          questions: [
            {
              header: "Confirm",
              question: "Proceed with station check?",
              options: [{ label: "Yes", value: "yes", description: "Continue" }],
            },
          ],
        }).catch(() => {})
        await Bun.sleep(20)
        const listed = await Question.list()
        const request = listed.find((item) => item.sessionID === missionSession.id)
        expect(request).toBeDefined()

        const record = missionRecord(missionSession)
        const status = missionStatusRecord(missionSession)
        expect(record.pendingInteractions).toBe(1)
        expect(record.interruptible).toBe(true)
        expect(record.boardLane).toBe("attention")
        expect(status.status).toBe("running")
        expect(status.activity.running).toBe(1)

        await Question.reject(request!.id)
        await settledPrompt

        const settledRecord = missionRecord(missionSession)
        const settledStatus = missionStatusRecord(missionSession)
        expect(settledRecord.pendingInteractions).toBe(0)
        expect(settledRecord.interruptible).toBe(false)
        expect(settledStatus.status).toBe("inactive")
        expect(settledStatus.activity.running).toBe(0)
      },
    })
  })

  test("DA-03: POST /session/:id/summarize replays and conflicts identically across Idempotency-Key, x-opencorvus-request-id, X-Request-Id, and body.requestID", async () => {
    const project = await memoryProject("r34-da03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "DA-03 Summarize idempotency" })
        const userMsgID = Identifier.ascending("message")
        const summaryMsgID = Identifier.ascending("message")
        const now = Date.now()
        const model = { providerID: "da", modelID: "priced" }
        await Session.updateMessage({
          id: userMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "chat",
          model,
        })
        const summaryBase = {
          id: summaryMsgID,
          sessionID: session.id,
          role: "assistant" as const,
          parentID: userMsgID,
          modelID: model.modelID,
          providerID: model.providerID,
          mode: "compaction",
          agent: "compaction",
          author: "compaction" as const,
          summary: true,
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 40, input: 20, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
        }
        await Session.updateMessage({ ...summaryBase, time: { created: now + 5 } })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: summaryMsgID,
          type: "text",
          text: "Compacted session handoff preserving evidence.",
        })
        Database.use((db) => {
          db.insert(PartTable)
            .values({
              id: Identifier.ascending("part"),
              session_id: session.id,
              message_id: summaryMsgID,
              time_created: now + 6,
              time_updated: now + 6,
              data: {
                type: "compaction",
                auto: false,
                anchor_id: userMsgID,
              },
            })
            .run()
        })
        await Session.updateMessage({
          ...summaryBase,
          finish: "stop",
          time: { created: now + 5, completed: now + 10 },
        })
        const reqID = "da-pair-shared"
        const controlID = compactionRequestControlID(session.id, reqID)
        SessionControl.create({
          id: controlID,
          sessionID: session.id,
          kind: "manual_summarize",
          payload: { source_user_message_id: userMsgID, model, overflow: false, focus: "keep evidence" },
        })
        SessionControl.consume({
          id: controlID,
          sessionID: session.id,
          payload: {
            source_user_message_id: userMsgID,
            model,
            overflow: false,
            focus: "keep evidence",
            result_summary_message_id: summaryMsgID,
          },
        })

        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/session", SessionLifecycleRoutes())
          .route("/session", SessionMessageRoutes())

        for (const carrier of [
          { headers: { "Idempotency-Key": reqID }, body: { ...model, auto: false, focus: "keep evidence" } },
          { headers: { "x-opencorvus-request-id": reqID }, body: { ...model, auto: false, focus: "keep evidence" } },
          { headers: { "X-Request-Id": reqID }, body: { ...model, auto: false, focus: "keep evidence" } },
          { headers: {}, body: { ...model, auto: false, focus: "keep evidence", requestID: reqID } },
        ]) {
          const replay = await app.request(`http://localhost/session/${session.id}/summarize`, {
            method: "POST",
            headers: { "content-type": "application/json", ...carrier.headers },
            body: JSON.stringify(carrier.body),
          })
          expect(replay.status).toBe(200)
          expect(await replay.json()).toBe(true)
        }

        const mismatch = await app.request(`http://localhost/session/${session.id}/summarize`, {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": reqID },
          body: JSON.stringify({ ...model, auto: false, focus: "changed focus" }),
        })
        expect(mismatch.status).toBe(400)

        const carrierConflict = await app.request(`http://localhost/session/${session.id}/summarize`, {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": reqID },
          body: JSON.stringify({ ...model, auto: false, focus: "keep evidence", requestID: "other-id" }),
        })
        expect(carrierConflict.status).toBe(400)

        const abortClearConflict = await app.request(`http://localhost/session/${session.id}/abort`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clearInbox: true, expectedCompactionRequestID: reqID }),
        })
        expect(abortClearConflict.status).toBe(400)
      },
    })
  })

  test("DB-01: mixed priced, unpriced, and unknown usage records sum only priced monetary cost", () => {
    const now = Date.now()
    const summary = UsageStats.summarize([
      {
        id: "u1",
        time: now,
        providerID: "localdb",
        modelID: "db-pro",
        tokens: { input: 9320, output: 236, reasoning: 0, cache: { read: 0, write: 0 }, total: 9556 },
        costUSD: 0.020528,
        billing: { status: "priced" },
      },
      {
        id: "u2",
        time: now + 1,
        providerID: "localdb",
        modelID: "db-unknown",
        tokens: { input: 9320, output: 236, reasoning: 0, cache: { read: 0, write: 0 }, total: 9556 },
        costUSD: 0.019348,
        billing: undefined,
      },
      {
        id: "u3",
        time: now + 2,
        providerID: "localdb",
        modelID: "db-free",
        tokens: { input: 9320, output: 236, reasoning: 0, cache: { read: 0, write: 0 }, total: 9556 },
        costUSD: 0.015,
        billing: { status: "unpriced" },
      },
    ])

    expect(summary.summary.costUSD).toBeCloseTo(0.020528, 6)
    expect(summary.providers[0]?.summary.costUSD).toBeCloseTo(0.020528, 6)
    expect(summary.summary.billing.pricedTokens).toBe(9556)
    expect(summary.summary.billing.unpricedTokens).toBe(9556)
    expect(summary.summary.billing.unknownTokens).toBe(9556)

    const settled = summarizeSettledTurnUsage(
      [
        {
          info: { id: "msg_a1", role: "assistant", parentID: "msg_u1" },
          parts: [
            {
              type: "step-finish",
              tokens: { total: 100, input: 80, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
              cost: 0.01,
              billing: { status: "priced" },
            },
            {
              type: "step-finish",
              tokens: { total: 100, input: 80, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
              cost: 0.05,
              billing: undefined,
            },
          ],
        },
      ],
      "msg_u1",
    )
    expect(settled.costUSD).toBeCloseTo(0.01, 6)
    expect(settled.billingCoveragePct).toBe(50)
  })

  test("DA-04 / DA-05 / DA-06: project & squad CLI registration, unified --json/--format conflict rule, and Chinese help localization", async () => {
    const names = registeredCommandNames()
    expect(names).toContain("project")
    expect(names).toContain("squad")
    expect(cliOutputCapabilities.jsonFlagCommands).toContain("ledger")
    expect(cliOutputCapabilities.jsonFlagCommands).toContain("mission")
    expect(cliOutputCapabilities.jsonFlagCommands).toContain("task")

    expect(resolveTableOrJsonOutputFormat({ json: true })).toBe("json")
    expect(resolveTableOrJsonOutputFormat({ format: "json" })).toBe("json")
    expect(resolveTableOrJsonOutputFormat({})).toBe("table")
    expect(() => resolveTableOrJsonOutputFormat({ format: "table", json: true })).toThrow(TypeError)

    const pkgDir = path.resolve(import.meta.dir, "..")
    const zhEnv = { ...process.env, LANG: "zh-CN", LC_ALL: "zh-CN", OPENCORVUS_LANG: "zh-CN" }
    const debugHelp = await $`bun run src/index.ts debug --help`.cwd(pkgDir).env(zhEnv).text()
    expect(debugHelp).toContain("显示已解析的配置")
    expect(debugHelp).toContain("文件系统调试工具")
    expect(debugHelp).toContain("列出所有已知项目")
    expect(debugHelp).toContain("显示全局路径")

    const projectHelp = await $`bun run src/index.ts project --help`.cwd(pkgDir).env(zhEnv).text()
    expect(projectHelp).toContain("列出已知项目")

    const squadHelp = await $`bun run src/index.ts squad --help`.cwd(pkgDir).env(zhEnv).text()
    expect(squadHelp).toContain("列出工作区可用的专家团")
  }, 30_000)

  test("DB-06: conversation view slices explore user inputPreview at ## Question before 360-char truncation", () => {
    const longExplorePrompt = [
      "# Repository Investigation",
      "",
      'You are projected agent "base-researcher" executing through the explore adapter. Answer the focused repository question using read-only repository evidence.',
      "Do not modify files, run write-oriented commands, create reports on disk, or delegate to another agent.",
      "Return concrete findings in visible final narration — exact file paths, symbols, and tool evidence — and publish any durable Artifact required by the active package contract through the projected Artifact tools.",
      "The final assistant turn closes the physical Turn but is not durable evidence transport; tool traces and canonical Task Artifacts remain visible facts.",
      "",
      "## Task",
      "南站独立核算",
      "",
      "## Reason",
      "核对站点",
      "",
      "## Question",
      "清单有哪两个站点？只读核对。",
      "",
      "## Team Charter & Active Roster",
      "- Member name: 南站记录",
    ].join("\n")

    const sesExplore = Identifier.descending("session")
    const msgID = Identifier.ascending("message")
    const view = projectConversationView({
      transcript: [
        {
          info: {
            id: msgID,
            sessionID: sesExplore,
            role: "user" as const,
            author: "orchestrator" as const,
            agent: "base-researcher",
            agentID: "base-researcher",
            channel: "subagent" as const,
            originSource: "subagent" as const,
            time: { created: 1798660000000 },
            model: { providerID: "localdb", modelID: "db-pro" },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: sesExplore,
              messageID: msgID,
              type: "text" as const,
              text: longExplorePrompt,
            },
          ],
        },
      ],
      ledgerSessions: [{ sessionID: sesExplore, agentID: "base-researcher", stage: "explore" }],
    })

    const preview = view.sessions.find((s) => s.sessionID === sesExplore)?.inputPreview?.text ?? ""
    expect(preview.startsWith("## Question")).toBe(true)
    expect(preview).toContain("清单有哪两个站点？只读核对。")
    expect(preview).not.toContain("Repository Investigation")
  })
})
