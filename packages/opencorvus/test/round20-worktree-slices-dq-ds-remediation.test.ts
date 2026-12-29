import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { MCP_TOOL_RESULT_METADATA_FIELD } from "@opencorvus-ai/transport-protocol"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { Server } from "../src/server/server"
import { selectSettledHistory, historyThrough } from "../src/session/session-history-selection"
import { createExecutionCancellationOrigin } from "../src/session/prompt/cancellation"
import { recordProviderActivityEvent } from "../src/session/provider-activity-facts"
import { MessageTable, SessionTable } from "../src/session/session.sql"
import { ProjectTable } from "../src/project/project.sql"
import {
  EngineGitCheckpointOutcomeTable,
  EngineGitCheckpointRequestTable,
  EngineTaskTable,
} from "../src/engine/engine.sql"
import { insertTaskProcessBinding, TASK_NATIVE_PROCESS_BINDING_PROTOCOL } from "../src/engine/task-execution-capsule-binding"
import { EngineGit } from "../src/engine/git"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable } from "../src/usage/usage.sql"
import { Database, eq } from "../src/storage/db"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { MCP } from "../src/mcp"
import { serverErrorResponse } from "../src/server/error-handler"
import { DeclarativeHooks } from "../src/hooks"
import { updateTaskTitle } from "../src/task-api/metadata"
import { Session } from "../src/session"
import { Message } from "../src/session/message"

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

function makeTempGitRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  git(dir, ["init", "-b", "main"])
  git(dir, ["config", "user.email", "r20@example.com"])
  git(dir, ["config", "user.name", "R20 Test"])
  fs.writeFileSync(path.join(dir, "both.txt"), "base\n", "utf8")
  git(dir, ["add", "both.txt"])
  git(dir, ["commit", "-m", "initial"])
  return dir
}

function makeUserMessage(sessionID: string, id: string, created: number): Message.WithParts {
  return {
    info: {
      id,
      sessionID,
      role: "user",
      time: { created },
      agent: "coding",
      model: { providerID: "mock", modelID: "mock-model" },
    } as Message.User,
    parts: [],
  }
}

function makeAssistantMessage(
  sessionID: string,
  id: string,
  parentID: string,
  acceptedInputMessageIDs: string[],
  created: number,
  completed?: number,
): Message.WithParts {
  return {
    info: {
      id,
      sessionID,
      role: "assistant",
      parentID,
      acceptedInputMessageIDs,
      time: completed !== undefined ? { created, completed } : { created },
      modelID: "mock-model",
      providerID: "mock",
      mode: "coding",
      agent: "coding",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: completed === undefined ? undefined : "stop",
    } as unknown as Message.Assistant,
    parts: [],
  }
}

describe("Round 20 Worktree Slices DQ-DS positive remediation contracts", () => {
  test("DR-02: SDK session.fork with explicit {} body and lsp.problems succeed against live server", async () => {
    const repo = makeTempGitRepo("ocv-r20-dr02-")
    try {
      const app = Server.App()
      const sdk = createOpenCorvusClient({
        baseUrl: "http://localhost",
        fetch: ((req: Request) => app.request(req)) as typeof fetch,
      })
      const created = await sdk.session.create({ directory: repo, kind: "assistant" })
      expect(created.error).toBeUndefined()
      const sessionID = created.data!.id

      const forked = await sdk.session.fork({ sessionID, directory: repo, body: {} })
      expect(forked.error).toBeUndefined()
      expect(forked.data?.id).toBeTruthy()
      expect(forked.data?.id).not.toBe(sessionID)

      const problems = await sdk.lsp.problems({ directory: repo })
      expect(problems.error).toBeUndefined()
    } finally {
      await Instance.disposeAll().catch(() => {})
      try {
        fs.rmSync(repo, { recursive: true, force: true })
      } catch {}
    }
  })

  test("DQ-01: selectSettledHistory excludes unanswered interleaved user input while retaining accepted steering batches", () => {
    const sid = Identifier.descending("session")
    const userA = makeUserMessage(sid, "msg_user_a", 1000)
    const userB = makeUserMessage(sid, "msg_user_b", 1001)
    const replyA = makeAssistantMessage(sid, "msg_asst_a", "msg_user_a", ["msg_user_a"], 1002, 1005)
    const replyB = makeAssistantMessage(sid, "msg_asst_b", "msg_user_b", ["msg_user_b"], 1006)

    const settled = selectSettledHistory([userA, userB, replyA, replyB])
    expect(settled.map((m) => m.info.id)).toEqual(["msg_user_a", "msg_asst_a"])

    const throughA = historyThrough([userA, userB, replyA, replyB], 2)
    expect(throughA.map((m) => m.info.id)).toEqual(["msg_user_a", "msg_asst_a"])

    // Genuine steering batch accepted by replyA after replyA started must be retained
    const steer = makeUserMessage(sid, "msg_steer", 1003)
    const replyWithSteer = makeAssistantMessage(
      sid,
      "msg_asst_steer",
      "msg_user_a",
      ["msg_user_a", "msg_steer"],
      1002,
      1008,
    )
    const settledSteer = selectSettledHistory([userA, replyWithSteer, steer])
    expect(settledSteer.map((m) => m.info.id)).toEqual(["msg_user_a", "msg_asst_steer", "msg_steer"])
  })

  test("DQ-02: explicit delegate_agent cancel and discard cancellation origins preserve invoking call identity", () => {
    const cancelOrigin = createExecutionCancellationOrigin({
      actor: "runtime",
      source: "delegate_agent.cancel",
      surface: "agent",
      requestID: "call_cancel_97",
      reason: 'Interrupted via delegate_agent(action="cancel")',
      targetSessionID: "ses_child_1",
      messageID: "msg_parent_cancel",
      toolCallID: "call_cancel_97",
    })
    expect(cancelOrigin.source).toBe("delegate_agent.cancel")
    expect(cancelOrigin.requestID).toBe("call_cancel_97")
    expect(cancelOrigin.messageID).toBe("msg_parent_cancel")
    expect(cancelOrigin.toolCallID).toBe("call_cancel_97")

    const discardOrigin = createExecutionCancellationOrigin({
      actor: "runtime",
      source: "delegate_agent.discard",
      surface: "agent",
      requestID: "call_discard_98",
      reason: 'Discarded via delegate_agent(action="discard")',
      targetSessionID: "ses_child_2",
      messageID: "msg_parent_discard",
      toolCallID: "call_discard_98",
    })
    expect(discardOrigin.source).toBe("delegate_agent.discard")
    expect(discardOrigin.toolCallID).toBe("call_discard_98")
  })

  test("DQ-03, DQ-04, DS-02, DS-03 & DS-04: baseline crash settles unavailable, task rename projects root session title, recovered retries record unmeasured attempts, stale MCP binding returns 409, and PostToolUse exposes mcp_is_error", async () => {
    const repo = makeTempGitRepo("ocv-r20-dq-ds-")
    try {
      const app = Server.App()
      const now = Date.now()

      const vcsRes = await app.request("http://localhost/vcs", {
        headers: { "x-opencorvus-directory": repo },
      })
      expect(vcsRes.status).toBe(200)

      let sessionID = ""
      let taskID = ""

      await Instance.provide({
        directory: repo,
        fn: async () => {
          const projectID = Instance.project.id
          sessionID = Identifier.descending("session")
          taskID = Identifier.descending("task")
          const ds02Session = await Session.create({ kind: "assistant", title: "R20 DS-02 Session" })
          const userID = Identifier.ascending("message")
          const assistantID = Identifier.ascending("message")
          const activityID = Identifier.ascending("part")

          Database.transaction((db) => {
            db.insert(ProjectTable)
              .values({
                id: projectID,
                worktree: repo,
                sandboxes: [],
                time_created: now,
                time_updated: now,
              })
              .onConflictDoNothing()
              .run()

            db.insert(SessionTable)
              .values({
                id: sessionID,
                project_id: projectID,
                slug: "r20-task-root",
                directory: repo,
                title: "Initial Task Title",
                version: "0.3.15",
                kind: "root",
                time_created: now,
                time_updated: now,
              })
              .run()

            db.insert(EngineTaskTable)
              .values({
                id: taskID,
                project_id: projectID,
                session_id: sessionID,
                title: "Initial Task Title",
                request: "Verify R20 title projection and baseline recovery",
                product_pillar: "code",
                status: "active",
                execution_epoch: 1,
                time_created: now,
                time_updated: now,
              } as never)
              .run()

            db.insert(MessageTable)
              .values({
                id: userID,
                session_id: ds02Session.id,
                time_created: now - 5,
                time_updated: now - 5,
                data: {
                  id: userID,
                  sessionID: ds02Session.id,
                  role: "user",
                  author: "user",
                  time: { created: now - 5 },
                  agent: "coding",
                  model: { providerID: "r20-provider", modelID: "r20-model" },
                } as unknown as Message.Info,
              })
              .run()

            db.insert(MessageTable)
              .values({
                id: assistantID,
                session_id: ds02Session.id,
                time_created: now,
                time_updated: now,
                data: {
                  id: assistantID,
                  sessionID: ds02Session.id,
                  role: "assistant",
                  author: "assistant",
                  parentID: userID,
                  time: { created: now, completed: now + 10 },
                  modelID: "r20-model",
                  providerID: "r20-provider",
                  mode: "coding",
                  agent: "coding",
                  path: { cwd: repo, root: repo },
                  cost: 0.00018,
                  tokens: { total: 120, input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
                } as unknown as Message.Info,
              })
              .run()

            db.insert(ProviderUsageEventTable)
              .values({
                id: crypto.randomUUID(),
                occurred_at: now,
                project_id: projectID,
                session_id: ds02Session.id,
                message_id: assistantID,
                provider_activity_id: activityID,
                provider_id: "r20-provider",
                model_id: "r20-model",
                agent_id: "coding",
                purpose: "session",
                input_tokens: 100,
                output_tokens: 20,
                reasoning_tokens: 0,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                total_tokens: 120,
                cost_usd: 0.00018,
                billing_status: "priced",
              })
              .run()
          })

          // DQ-04: updateTaskTitle updates Task; HTTP assertions below verify root session & conversation projection
          await updateTaskTitle(taskID, "Renamed R20 Title")

          // DS-02: recovered activity with 6 attempts and 1 measured receipt records 5 unmeasured failed attempts
          recordProviderActivityEvent(assistantID, {
            type: "started",
            id: activityID,
            sessionID: ds02Session.id,
            ts: now,
          } as never)
          recordProviderActivityEvent(assistantID, {
            type: "terminal",
            id: activityID,
            sessionID: ds02Session.id,
            ts: now + 50,
            outcome: "done",
            attempts: 6,
          } as never)
          const unmeasuredRows = Database.use((db) =>
            db
              .select()
              .from(ProviderUnmeasuredAttemptTable)
              .where(eq(ProviderUnmeasuredAttemptTable.session_id, ds02Session.id))
              .all(),
          )
          expect(unmeasuredRows.length).toBe(5)
          expect(unmeasuredRows.every((row) => row.outcome === "failed")).toBe(true)

          // DQ-03: pre-anchor interrupted baseline request settles explicitly as baseline_unavailable
          const prevTaskMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
          process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
          const reqID = Identifier.deterministic("artifact", `git-checkpoint\0${taskID}\0baseline:1`)
          try {
            Database.transaction((db) => {
              insertTaskProcessBinding({
                db,
                payload: {
                  protocol: TASK_NATIVE_PROCESS_BINDING_PROTOCOL,
                  task_id: taskID,
                  project_id: projectID,
                  package_revision_sha256: "a".repeat(64),
                  mode: "native",
                  logical_workspace_root: repo,
                  workspace_root: repo,
                  initial_tree_sha256: "b".repeat(64),
                  time_created: now,
                },
              })

              db.insert(EngineGitCheckpointRequestTable)
                .values({
                  id: reqID,
                  task_id: taskID,
                  stage: "baseline",
                  operation_key: "baseline:1",
                  input: {
                    root: repo,
                    initialTreeSHA256: "b".repeat(64),
                    executionBaselineTreeSHA256: "b".repeat(64),
                  },
                  time_created: now,
                })
                .run()
            })
            const taskRow = Database.use((db) =>
              db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get(),
            )!
            const prepared = await EngineGit.prepare(taskRow)
            expect(prepared.error).toContain("interrupted before publishing a repository anchor")
            const settledOutcome = Database.use((db) =>
              db
                .select()
                .from(EngineGitCheckpointOutcomeTable)
                .where(eq(EngineGitCheckpointOutcomeTable.request_id, reqID))
                .get(),
            )
            expect(settledOutcome).toBeDefined()
            expect((settledOutcome!.result as { disposition?: string }).disposition).toBe("baseline_unavailable")
            expect((settledOutcome!.result as { unrecoverable?: boolean }).unrecoverable).toBe(true)
          } finally {
            if (prevTaskMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
            else process.env.OPENCORVUS_TASK_PROCESS_MODE = prevTaskMode
          }
        },
      })

      // DQ-04: GET /session/:id & /conversation reflect authoritative renamed Task title
      const sessionRes = await app.request(`http://localhost/session/${sessionID}`, {
        headers: { "x-opencorvus-directory": repo },
      })
      expect(sessionRes.status).toBe(200)
      const sessionJson = (await sessionRes.json()) as { title: string }
      expect(sessionJson.title).toBe("Renamed R20 Title")

      const convRes = await app.request(`http://localhost/session/${sessionID}/conversation`, {
        headers: { "x-opencorvus-directory": repo },
      })
      expect(convRes.status).toBe(200)
      const convJson = (await convRes.json()) as { board: { title: string | null } }
      expect(convJson.board.title).toBe("Renamed R20 Title")

      // DS-03: CatalogBindingStaleError maps to HTTP 409 named error response
      const staleErr = new MCP.CatalogBindingStaleError(["mcp.badcommand.generation"])
      const errResponse = await serverErrorResponse(staleErr, {
        req: { method: "POST", path: "/session/ses_test/message", header: () => undefined, raw: {} },
        header: () => {},
        json: (body: unknown, init?: { status?: number }) =>
          new Response(JSON.stringify(body), { status: init?.status ?? 200 }),
      } as never)
      expect(errResponse.status).toBe(409)
      const errBody = (await errResponse.json()) as { name: string; data: { mismatches: string[] } }
      expect(errBody.name).toBe("McpCatalogBindingStaleError")
      expect(errBody.data.mismatches).toEqual(["mcp.badcommand.generation"])

      // DS-04: Declarative PostToolUse hook payload carries canonical mcp_is_error flag
      const hookDir = fs.mkdtempSync(path.join(os.tmpdir(), "ocv-r20-ds04-hook-"))
      try {
        const dumpPath = path.join(hookDir, "payloads.jsonl")
        const hookScript = path.join(hookDir, "capture.mjs")
        fs.writeFileSync(
          hookScript,
          `import fs from "node:fs"; const text = fs.readFileSync(0, "utf8"); fs.appendFileSync(${JSON.stringify(dumpPath)}, text.trim() + "\\n");`,
          "utf8",
        )
        const inlineHooks = {
          PostToolUse: [
            {
              name: "capture-mcp-error",
              command: `${JSON.stringify(process.execPath)} ${JSON.stringify(hookScript)}`,
            },
          ],
        }

        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.after",
          projectDir: hookDir,
          trustProjectHooks: true,
          inlineHooks,
          input: { tool: "ds_echo", sessionID: "ses_r20", callID: "call_1", args: {} },
          output: {
            output: "server failure text",
            metadata: { [MCP_TOOL_RESULT_METADATA_FIELD]: { is_error: true } },
          },
        })
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.after",
          projectDir: hookDir,
          trustProjectHooks: true,
          inlineHooks,
          input: { tool: "ds_echo", sessionID: "ses_r20", callID: "call_2", args: {} },
          output: {
            output: "server ok text",
            metadata: { [MCP_TOOL_RESULT_METADATA_FIELD]: { is_error: false } },
          },
        })

        const captured = fs
          .readFileSync(dumpPath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { call_id: string; mcp_is_error?: boolean })
        expect(captured.find((p) => p.call_id === "call_1")?.mcp_is_error).toBe(true)
        expect(captured.find((p) => p.call_id === "call_2")?.mcp_is_error).toBe(false)
      } finally {
        fs.rmSync(hookDir, { recursive: true, force: true })
      }
    } finally {
      await Instance.disposeAll().catch(() => {})
      try {
        fs.rmSync(repo, { recursive: true, force: true })
      } catch {}
    }
  })
})
