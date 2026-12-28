import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { McpConfigSchema } from "@/config/mcp-schema"
import { executionInvocation } from "@/cli/run-error"
import { StatsCommand } from "@/cli/cmd/stats"
import { createContinuousGoal, updateContinuousGoal, requestGoalContinuation, goalContinuationIdentity, resolveGoalOwner, resolveGoalTurnRecoveryMessageID } from "@/continuous-goal/store"
import { goalContinuationFrontier, inspectGoalFrontier } from "@/continuous-goal/admission"
import { projectGoalExecutionCandidates } from "@/continuous-goal/controller"
import { registerExtensionHostHookDispatcher } from "@/hooks/dispatch"
import { Identifier } from "@/id/id"
import { MCP } from "@/mcp"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { projectRouteAllowsRegistration } from "@/server/project-route-context"
import { Server } from "@/server/server"
import { Session } from "@/session"
import {
  completedReplyPredicateSql,
  hasAssistantDeliveryEvidence,
  isCompletedReplyToUserMessage,
  isEmptyProviderStop,
  isProcessExecutionInterruptedReply,
  settledRecoveryReplyExistsInTransaction,
} from "@/session/completed-reply"
import { captureHabitMemory, foreignTurnEntityReferences, projectStandingHabitText } from "@/session/habit-guard"
import { Message } from "@/session/message"
import { SessionEventLog } from "@/session/event-log"
import { MessageTable } from "@/session/session.sql"
import { SessionProcessor } from "@/session/processor"
import { Database, eq, sql } from "@/storage/db"
import { SessionPrompt } from "@/session/prompt"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import yargs from "yargs"
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { streamingModelMetadata as model } from "./fixture/streaming-language"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

describe("CU-01 · POST /experimental/worktree registers fresh Git projects", () => {
  test("projectRouteAllowsRegistration recognizes mounted experimental worktree and workspace creation routes", () => {
    expect(projectRouteAllowsRegistration("/experimental/worktree", "POST")).toBe(true)
    expect(projectRouteAllowsRegistration("/experimental/workspace/ws-1", "POST")).toBe(true)
  })

  test("first POST /experimental/worktree on a fresh committed unregistered Git repo succeeds with 200 and persists project", async () => {
    const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT!
    const repo = await createManagedTemporaryDirectory(root, "cu01-fresh-git-")
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo })
      execFileSync("git", ["config", "user.name", "CU01"], { cwd: repo })
      execFileSync("git", ["config", "user.email", "cu01@example.invalid"], { cwd: repo })
      await fs.writeFile(path.join(repo, "README.md"), "# CU01\n", "utf8")
      execFileSync("git", ["add", "README.md"], { cwd: repo })
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo })

      const app = Server.App()
      const headers = { "x-opencorvus-directory": repo, "content-type": "application/json" }
      const created = await app.request("/experimental/worktree", {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "cu01-first" }),
      })
      expect(created.status).toBe(200)
      const body = (await created.json()) as { name: string; branch: string; directory: string; occurrenceID: string }
      expect(body.name).toBe("cu01-first")
      expect(body.branch).toBe("opencorvus/cu01-first")
      expect(body.occurrenceID.length).toBeGreaterThan(0)

      const removed = await app.request("/experimental/worktree", {
        method: "DELETE",
        headers,
        body: JSON.stringify({ directory: body.directory, occurrenceID: body.occurrenceID }),
      })
      expect(removed.status).toBe(200)
    } finally {
      await removeManagedDirectoryTree(repo)
    }
  }, 45_000)
})

describe("CU-02 · SessionStart fires once per committed live session including forks", () => {
  test("live create and fork dispatch SessionStart exactly once while import and replay origins are excluded", async () => {
    await using project = await memoryProject("cu02-fork-hook")
    const startedIDs: string[] = []
    const unregister = registerExtensionHostHookDispatcher(project.path, async (input) => {
      if (input.name === "session.start") {
        const sid = (input.input as { sessionID?: string }).sessionID
        if (sid) startedIDs.push(sid)
      }
    })
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const live = await Session.create({ kind: "assistant", title: "Original" })
          const requestID = "cu02-fork-req-1"
          const forked = await Session.fork({ sessionID: live.id, requestID })
          const replayed = await Session.fork({ sessionID: live.id, requestID })
          expect(replayed.id).toBe(forked.id)

          const replayPrepared = Session.prepareRootNext({ directory: Instance.directory, kind: "assistant", title: "Replay" })
          Session.persistPreparedNext(replayPrepared, { origin: "replay" })
          const importPrepared = Session.prepareRootNext({ directory: Instance.directory, kind: "assistant", title: "Import" })
          Session.persistPreparedNext(importPrepared, { origin: "import" })

          await Bun.sleep(20)
          expect(startedIDs).toEqual([live.id, forked.id])
        },
      })
    } finally {
      unregister()
    }
  }, 30_000)
})

describe("CU-03 & CU-08 · CLI discovery JSON aliases and unified stats decimal parsing", () => {
  test("mcp discover and auth discover resolve to structured JSON error protocol identically to scan", () => {
    expect(executionInvocation(["mcp", "scan", "--json", "--bad"]).json).toBe(true)
    expect(executionInvocation(["mcp", "discover", "--json", "--bad"]).json).toBe(true)
    expect(executionInvocation(["auth", "scan", "--json", "--bad"]).json).toBe(true)
    expect(executionInvocation(["auth", "discover", "--json", "--bad"]).json).toBe(true)
  })

  test("stats --models shares decimal non-negative integer grammar with --days and --tools and supports false/true", () => {
    const parse = (argv: string[]) => {
      const parser = StatsCommand.builder(yargs(argv).fail(false).exitProcess(false))
      return parser.parseSync()
    }
    expect(parse(["--models"]).models).toBe(Infinity)
    expect(parse(["--models=true"]).models).toBe(Infinity)
    expect(parse(["--models=false"]).models).toBeUndefined()
    expect(parse(["--no-models"]).models).toBeUndefined()
    expect(parse(["--models=5", "--days=7", "--tools=3"])).toMatchObject({ models: 5, days: 7, tools: 3 })
    expect(parse(["--models", "--days", "7"])).toMatchObject({ models: Infinity, days: 7 })
    for (const bad of ["--models=0x10", "--models=1.0", "--models=1e3", "--tools=0x10", "--days=1.0"]) {
      expect(() => parse([bad])).toThrow(/must be a non-negative integer/i)
    }
  })
})

describe("CU-04, CU-05, CU-06, CU-07 · MCP schema parity, Memory OpenAPI 400 & strict sibling queries", () => {
  test("MCP schema rejects outer-whitespace names and blank command[0] while preserving empty trailing arguments", () => {
    expect(MCP.ConfigureRequest.safeParse({ name: " sample ", config: { type: "local", command: ["node"], enabled: false } }).success).toBe(false)
    expect(McpConfigSchema.McpLocal.safeParse({ type: "local", command: [" "], enabled: false }).success).toBe(false)
    expect(McpConfigSchema.McpLocal.safeParse({ type: "local", command: ["node", ""], enabled: false }).success).toBe(true)
    const nameMeta = MCP.ConfigureRequest.shape.name.meta() as { pattern?: string } | undefined
    expect(nameMeta?.pattern).toBe("^\\S(?:.*\\S)?$")
    expect(new RegExp(nameMeta!.pattern!).test(" sample ")).toBe(false)
    expect(new RegExp(nameMeta!.pattern!).test("sample")).toBe(true)
    expect(new RegExp(nameMeta!.pattern!).test("a")).toBe(true)
  })

  test("live OpenAPI and routes align 400 contracts and reject unknown query parameters consistently", async () => {
    await using project = await memoryProject("cu-strict-queries")
    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    expect((await app.request("/project/current", { headers })).status).toBe(200)

    const docRes = await app.request("/doc")
    expect(docRes.status).toBe(200)
    const doc = (await docRes.json()) as {
      paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>
      components?: { schemas?: Record<string, Record<string, unknown>> }
    }
    expect(doc.paths["/panel/knowledge/memory"]?.get?.responses?.["400"]).toBeDefined()
    expect(doc.paths["/panel/knowledge/memory/{id}"]?.get?.responses?.["400"]).toBeDefined()
    expect(doc.paths["/panel/knowledge/memory/{id}"]?.delete?.responses?.["400"]).toBeDefined()
    expect(doc.paths["/mission/{missionID}/status"]?.get?.responses?.["400"]).toBeDefined()
    expect(doc.paths["/mission/{missionID}/activity-cursor"]?.get?.responses?.["400"]).toBeDefined()
    expect(doc.paths["/task/{taskID}/progress"]?.get?.responses?.["400"]).toBeDefined()
    expect(doc.paths["/task/{taskID}/turn-artifacts"]?.get?.responses?.["400"]).toBeDefined()

    const localSchema = doc.components?.schemas?.McpLocalConfig as
      | { properties?: { command?: { prefixItems?: Array<{ pattern?: string }>; items?: { type?: string } } } }
      | undefined
    expect(localSchema?.properties?.command?.prefixItems?.[0]?.pattern).toBe("\\S")
    expect(localSchema?.properties?.command?.items?.type).toBe("string")

    const strictChecks = [
      ["GET", "/panel/knowledge/memory?limit=1"],
      ["GET", "/expert-squad/market?limti=1"],
      ["GET", "/expert-squad/diagnostics?limti=1"],
      ["GET", "/expert-squad/inventory-status?limti=1"],
      ["GET", "/expert-squad/market/detail?id=academic-paper-review&cuExtra=1"],
      ["GET", "/mcp/discovery?refesh=true"],
      ["GET", "/space/artifacts/art_test?cuExtra=1"],
      ["PATCH", "/space/artifacts/art_test/pin?cuExtra=1", { pinned: true }],
      ["POST", "/mcp/connect?cuExtra=1", { name: "sample" }],
      ["POST", "/mcp/disconnect?cuExtra=1", { name: "sample" }],
      ["GET", "/task/tsk_0123456789abcdefghij/status?cuExtra=1"],
      ["GET", "/task/tsk_0123456789abcdefghij/progress?cuExtra=1"],
      ["GET", "/task/tsk_0123456789abcdefghij/turn-artifacts?limit=0"],
      ["GET", "/mission/draft-182418584f4f6a4f8b116eb23066c352/status?cuExtra=1"],
      ["GET", "/mission/draft-182418584f4f6a4f8b116eb23066c352/activity-cursor?cuExtra=1"],
    ] as const

    for (const [method, url, body] of strictChecks) {
      const res = await app.request(url, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      expect(res.status).toBe(400)
      const json = (await res.json()) as { success: boolean; error: Array<{ code?: string }> }
      expect(json.success).toBe(false)
      expect(json.error[0]?.code).toBe("unrecognized_keys")
    }
  }, 45_000)
})

describe("CU2-01 & CU2-03 · Phase-bearing ProcessExecutionInterruptedError & continuous-goal chain recovery", () => {
  test("settledRecoveryReplyExistsInTransaction recognizes both phase-bearing and phase-less interruption receipts", async () => {
    await using project = await memoryProject("cu2-01-interruption-phase")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Phase check" })
        for (const phase of [undefined, "provider_stream", "post_provider_finalization"] as const) {
          const userID = Identifier.ascending("message")
          const now = Date.now()
          await Session.persistMessage({
            info: {
              id: userID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "chat",
              model: { providerID: model.providerID, modelID: model.id },
              time: { created: now },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: userID, type: "text", text: "go" }],
          })
          const assistantID = Identifier.ascending("message")
          const error = new Message.ProcessExecutionInterruptedError({
            message: "Process exited mid-step",
            ...(phase ? { phase } : {}),
          }).toObject()
          const assistant: Message.Assistant = {
            id: assistantID,
            sessionID: session.id,
            parentID: userID,
            acceptedInputMessageIDs: [userID],
            role: "assistant",
            author: "chat",
            agent: "chat",
            path: { cwd: Instance.directory, root: Instance.worktree },
            modelID: model.id,
            providerID: model.providerID,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            finish: "error",
            error,
            time: { created: now + 1, completed: now + 2 },
          }
          await Session.updateMessage(assistant)
          expect(isProcessExecutionInterruptedReply(assistant)).toBe(true)
          expect(
            Database.use((db) => settledRecoveryReplyExistsInTransaction(db, { sessionID: session.id, messageID: userID })),
          ).toBe(false)
        }
      },
    })
  }, 30_000)

  test("continuous goal at budget_limited recovers phase-bearing interruption on controller input and on chained hook successor", async () => {
    await using project = await memoryProject("cu2-03-goal-chain")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Goal chain recovery" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(
          owner,
          { requestID: "req-create-1", objective: "Deliver anchor and buoy", turnBudget: 1 },
          "user",
        )
        const continuation = requestGoalContinuation(owner, goal, "start")
        const ctrlIdentity = goalContinuationIdentity(continuation)
        const t0 = Date.now()
        await Session.persistMessage({
          info: {
            id: ctrlIdentity.messageID,
            sessionID: session.id,
            role: "user",
            author: "goal-controller",
            agent: "chat",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: t0 },
            extra: {
              wake_reason: {
                source: "continuous_goal",
                goalID: goal.id,
                revision: continuation.revision,
                requestID: continuation.id,
              },
            },
          },
          parts: [
            {
              id: ctrlIdentity.textPartID,
              sessionID: session.id,
              messageID: ctrlIdentity.messageID,
              type: "text",
              text: "Turn 1",
            },
          ],
        })
        const firstAssistantID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: firstAssistantID,
            sessionID: session.id,
            parentID: ctrlIdentity.messageID,
            acceptedInputMessageIDs: [ctrlIdentity.messageID],
            role: "assistant",
            author: "chat",
            agent: "chat",
            path: { cwd: Instance.directory, root: Instance.worktree },
            modelID: model.id,
            providerID: model.providerID,
            tokens: { total: 100, input: 80, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            finish: "error",
            error: new Message.ProcessExecutionInterruptedError({
              message: "Killed during provider stream",
              phase: "provider_stream",
            }).toObject(),
            time: { created: t0 + 1, completed: t0 + 2 },
          },
          parts: [],
        })
        // Even at turnBudget=1 (status=budget_limited), CU2-01 makes this controller turn recoverable!
        expect(await projectGoalExecutionCandidates()).toEqual([{ kind: "chat", id: session.id }])

        // CU2-03 part A: a chained hook interrupted in post_provider_finalization resolves as the turn's recovery target.
        const chainSession = await Session.create({ kind: "assistant", title: "Goal hook chain recovery" })
        const chainOwner = resolveGoalOwner({ kind: "chat", id: chainSession.id })
        const chainGoal = createContinuousGoal(
          chainOwner,
          { requestID: "req-create-chain-1", objective: "Deliver stages", turnBudget: 1 },
          "user",
        )
        const chainCont = requestGoalContinuation(chainOwner, chainGoal, "start")
        const chainCtrl = goalContinuationIdentity(chainCont)
        const t1 = Date.now()
        await Session.persistMessage({
          info: {
            id: chainCtrl.messageID,
            sessionID: chainSession.id,
            role: "user",
            author: "goal-controller",
            agent: "chat",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: t1 },
            extra: {
              wake_reason: {
                source: "continuous_goal",
                goalID: chainGoal.id,
                revision: chainCont.revision,
                requestID: chainCont.id,
              },
            },
          },
          parts: [
            {
              id: chainCtrl.textPartID,
              sessionID: chainSession.id,
              messageID: chainCtrl.messageID,
              type: "text",
              text: "Turn 1",
            },
          ],
        })
        const okAssistantID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: okAssistantID,
            sessionID: chainSession.id,
            parentID: chainCtrl.messageID,
            acceptedInputMessageIDs: [chainCtrl.messageID],
            role: "assistant",
            author: "chat",
            agent: "chat",
            path: { cwd: Instance.directory, root: Instance.worktree },
            modelID: model.id,
            providerID: model.providerID,
            tokens: { total: 100, input: 80, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            finish: "stop",
            time: { created: t1 + 1, completed: t1 + 2 },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: chainSession.id, messageID: okAssistantID, type: "text", text: "Stage 1" }],
        })
        const hookID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: hookID,
            sessionID: chainSession.id,
            role: "user",
            author: "hook",
            agent: "chat",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: t1 + 3 },
            extra: {
              stop_hook: {
                hook: "habit-delivery-guard",
                block_count: 1,
                blocked_message_id: okAssistantID,
                origin_user_message_id: chainCtrl.messageID,
              },
            },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: chainSession.id, messageID: hookID, type: "text", text: "Fix" }],
        })
        const hookAssistantID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: hookAssistantID,
            sessionID: chainSession.id,
            parentID: hookID,
            acceptedInputMessageIDs: [chainCtrl.messageID, hookID],
            role: "assistant",
            author: "chat",
            agent: "chat",
            path: { cwd: Instance.directory, root: Instance.worktree },
            modelID: model.id,
            providerID: model.providerID,
            tokens: { total: 50, input: 40, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            finish: "error",
            error: new Message.ProcessExecutionInterruptedError({
              message: "Killed during finalization",
              phase: "post_provider_finalization",
            }).toObject(),
            time: { created: t1 + 4, completed: t1 + 5 },
          },
          parts: [],
        })
        SessionEventLog.append({
          sessionID: chainSession.id,
          kind: "assistant_turn",
          refID: hookAssistantID,
          payload: { phase: "terminal", finish: "error" },
        })
        const resolved = Database.use((db) =>
          resolveGoalTurnRecoveryMessageID(db, chainOwner, chainCont, { id: hookID, timeCreated: t1 + 3 }),
        )
        expect(resolved).toBe(hookID)
        expect(await projectGoalExecutionCandidates()).toContainEqual({ kind: "chat", id: chainSession.id })

        // CU2-03 part B: after a settled non-interruption error, explicit PATCH active establishes a runnable frontier.
        const resumeSession = await Session.create({ kind: "assistant", title: "Goal explicit resume" })
        const resumeOwner = resolveGoalOwner({ kind: "chat", id: resumeSession.id })
        const resumeGoal = createContinuousGoal(
          resumeOwner,
          { requestID: "req-create-resume-1", objective: "Resume after settled error", turnBudget: 1 },
          "user",
        )
        const resumeCont = requestGoalContinuation(resumeOwner, resumeGoal, "start")
        const resumeCtrl = goalContinuationIdentity(resumeCont)
        const t2 = Date.now()
        await Session.persistMessage({
          info: {
            id: resumeCtrl.messageID,
            sessionID: resumeSession.id,
            role: "user",
            author: "goal-controller",
            agent: "chat",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: t2 },
            extra: {
              wake_reason: {
                source: "continuous_goal",
                goalID: resumeGoal.id,
                revision: resumeCont.revision,
                requestID: resumeCont.id,
              },
            },
          },
          parts: [{ id: resumeCtrl.textPartID, sessionID: resumeSession.id, messageID: resumeCtrl.messageID, type: "text", text: "Turn 1" }],
        })
        const errAssistantID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: errAssistantID,
            sessionID: resumeSession.id,
            parentID: resumeCtrl.messageID,
            acceptedInputMessageIDs: [resumeCtrl.messageID],
            role: "assistant",
            author: "chat",
            agent: "chat",
            path: { cwd: Instance.directory, root: Instance.worktree },
            modelID: model.id,
            providerID: model.providerID,
            tokens: { total: 50, input: 40, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0,
            finish: "error",
            error: { name: "UnknownError", data: { message: "Tool contract failure" } },
            time: { created: t2 + 1, completed: t2 + 2 },
          },
          parts: [],
        })
        SessionEventLog.append({
          sessionID: resumeSession.id,
          kind: "assistant_turn",
          refID: errAssistantID,
          payload: { phase: "terminal", finish: "error" },
        })
        const resumed = updateContinuousGoal(
          resumeOwner,
          {
            requestID: "req-resume-1",
            goalID: resumeGoal.id,
            expectedRevision: resumeGoal.revision,
            status: "active",
            reason: "user_resumed",
            turnBudget: 3,
          },
          "user",
        )
        expect(goalContinuationFrontier(resumeOwner, resumed)).toBe(`${errAssistantID}:${resumed.revision}`)
      },
    })
  }, 30_000)
})

describe("CU2-02 · Habit Guard projects only standing project conventions, excluding foreign handoffs", () => {
  test("projectStandingHabitText strips Active Goals & Handoffs and What's in Memory while preserving conventions", () => {
    const markdown = [
      "## Active Goals & Handoffs",
      "- **Docstring Application**: Apply pending docstring from `ses_-zUKt0Nk3zzinBobegDL` to `src/berth.py`.",
      "- **Constraint Protocol**: One file per automatic turn. No shell execution allowed.",
      "",
      "## Project Conventions & Failure Shields",
      "- **Worktree Usage**: Ensure writable subagents operate within a `worktree` isolation scope.",
      "",
      "## What's in Memory",
      "### 2026-12-28",
      "- `rollout:ses_-zUKt01ybzzMNF0JFFaE`: Verified hook interception.",
    ].join("\n")

    expect(projectStandingHabitText(markdown)).toBe(
      [
        "## Project Conventions & Failure Shields",
        "- **Worktree Usage**: Ensure writable subagents operate within a `worktree` isolation scope.",
      ].join("\n"),
    )

    const ephemeralOnly = [
      "## Active Goals & Handoffs",
      "- Finish unrelated file.",
      "",
      "## What's in Memory",
      "- `rollout:ses_abc`: Other session.",
    ].join("\n")
    expect(projectStandingHabitText(ephemeralOnly)).toBe("")

    const body = `## Project MEMORY.MD\n\n${markdown}\n\nMemory sources (start, length, revision): ${JSON.stringify({
      project_memory: ["## Project MEMORY.MD\n\n".length, markdown.length, 9],
    })}`
    const memory = captureHabitMemory(body, Config.Info.parse({}))
    expect(memory.habits).toEqual([
      {
        source: "project_memory",
        text: [
          "## Project Conventions & Failure Shields",
          "- **Worktree Usage**: Ensure writable subagents operate within a `worktree` isolation scope.",
        ].join("\n"),
      },
    ])

    const foreign = foreignTurnEntityReferences(
      {
        summary: "Unrelated session rollout:ses_foreign123",
        evidence: "Found in memory",
        actionableFix: "Redo work",
      },
      new Set(["ses_current123"]),
    )
    expect(foreign).toEqual(["ses_foreign123"])
  })
})

describe("CU2-04 · Zero-output finish=stop is classified as retryable empty_response failure", () => {
  test("hasAssistantDeliveryEvidence and isEmptyProviderStop classify bookkeeping-only stops cleanly in JS and SQL", async () => {
    await using project = await memoryProject("cu2-04-empty-stop")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Empty stop" })
        const userID = Identifier.ascending("message")
        const now = Date.now()
        await Session.persistMessage({
          info: {
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: now },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: userID, type: "text", text: "Recall values" }],
        })
        const emptyAssistantID = Identifier.ascending("message")
        const emptyInfo: Message.Assistant = {
          id: emptyAssistantID,
          sessionID: session.id,
          parentID: userID,
          acceptedInputMessageIDs: [userID],
          role: "assistant",
          author: "chat",
          agent: "chat",
          path: { cwd: Instance.directory, root: Instance.worktree },
          modelID: model.id,
          providerID: model.providerID,
          tokens: { total: 12509, input: 12509, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          cost: 0.00312725,
          finish: "stop",
          time: { created: now + 1, completed: now + 2 },
        }
        const bookkeepingParts: Message.Part[] = [
          { id: Identifier.ascending("part"), sessionID: session.id, messageID: emptyAssistantID, type: "step-start" },
          {
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: emptyAssistantID,
            type: "step-finish",
            reason: "stop",
            cost: 0.00312725,
            tokens: emptyInfo.tokens,
          },
        ]
        await Session.persistMessage({ info: emptyInfo, parts: bookkeepingParts })

        expect(hasAssistantDeliveryEvidence(emptyInfo, bookkeepingParts)).toBe(false)
        expect(isEmptyProviderStop(emptyInfo, bookkeepingParts)).toBe(true)
        expect(isCompletedReplyToUserMessage({ info: emptyInfo, parts: bookkeepingParts }, userID)).toBe(false)

        const sqlSuccessRows = Database.use((db) =>
          db
            .select({ id: MessageTable.id })
            .from(MessageTable)
            .where(
              sql`${MessageTable.session_id} = ${session.id} AND ${completedReplyPredicateSql({
                data: sql`${MessageTable.data}`,
                messageID: sql`${MessageTable.id}`,
                userMessageID: sql`${userID}`,
                includeFailedReply: false,
              })}`,
            )
            .all(),
        )
        expect(sqlSuccessRows).toEqual([])

        // Adding a visible text part turns it into valid delivery evidence.
        const textPart: Message.TextPart = {
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: emptyAssistantID,
          type: "text",
          text: "BLUE-HERON-804",
        }
        expect(hasAssistantDeliveryEvidence(emptyInfo, [...bookkeepingParts, textPart])).toBe(true)
        expect(isCompletedReplyToUserMessage({ info: emptyInfo, parts: [...bookkeepingParts, textPart] }, userID)).toBe(true)
      },
    })
  }, 30_000)

  test("SessionProcessor converts zero-output finish=stop into typed retryable APIError while preserving usage and allowing retry", async () => {
    await using project = await memoryProject("cu2-04-processor")
    let calls = 0
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        calls++
        const id = `chatcmpl-empty-stop-${calls}`
        const created = Math.floor(Date.now() / 1000)
        const chunks =
          calls === 1
            ? [
                { id, object: "chat.completion.chunk", created, model: "empty-stop-model", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
                { id, object: "chat.completion.chunk", created, model: "empty-stop-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 0, total_tokens: 120 } },
              ]
            : [
                { id, object: "chat.completion.chunk", created, model: "empty-stop-model", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
                { id, object: "chat.completion.chunk", created, model: "empty-stop-model", choices: [{ index: 0, delta: { content: "BLUE-HERON-804" }, finish_reason: null }] },
                { id, object: "chat.completion.chunk", created, model: "empty-stop-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128 } },
              ]
        const payload = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`
        return new Response(payload, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } })
      },
    })
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const liveModel = { providerID: "empty-stop-provider", modelID: "empty-stop-model" }
          await Config.updateProjectPatch({
            model: `${liveModel.providerID}/${liveModel.modelID}`,
            provider: { [liveModel.providerID]: controlledProviderDefinition(liveModel.modelID, `http://127.0.0.1:${server.port}/v1`) },
          })
          const session = await Session.create({ kind: "assistant", title: "Processor empty stop" })
          const messageID = Identifier.ascending("message")
          const first = await SessionPrompt.prompt({
            sessionID: session.id,
            messageID,
            author: "user",
            agent: "chat",
            model: liveModel,
            parts: [{ type: "text", text: "Recall values" }],
          })
          expect(first.info.role).toBe("assistant")
          expect(first.info.finish).toBe("error")
          expect(first.info.error).toMatchObject({
            name: "APIError",
            data: { isRetryable: true, metadata: { code: "empty_response" } },
          })
          expect(first.info.tokens.input).toBe(120)
          expect(first.info.tokens.output).toBe(0)
          expect(first.parts.some((part) => part.type === "step-finish")).toBe(true)
          expect(isCompletedReplyToUserMessage(first, messageID)).toBe(false)

          const retried = await SessionPrompt.loop({
            sessionID: session.id,
            reply_to_message_id: messageID,
            retry_failed_reply: true,
          })
          expect(calls).toBe(2)
          expect(retried.info.role).toBe("assistant")
          expect(retried.info.finish).toBe("stop")
          expect(retried.parts.some((part) => part.type === "text" && part.text.includes("BLUE-HERON-804"))).toBe(true)
          expect(isCompletedReplyToUserMessage(retried, messageID)).toBe(true)
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 30_000)
})
