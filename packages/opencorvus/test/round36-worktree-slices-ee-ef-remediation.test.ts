import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { APICallError } from "ai"
import { Database, eq } from "../src/storage/db"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { MessageTable, ProviderActivityOutcomeTable } from "../src/session/session.sql"
import {
  recordProviderActivityEvent,
  settleAbandonedProviderActivity,
} from "../src/session/provider-activity-facts"
import { ProviderUnmeasuredAttemptTable } from "../src/usage/usage.sql"
import { DefaultLLMActivityPolicy, collectLLMText } from "../src/llm/activity"
import { MCP } from "../src/mcp"
import { Config } from "../src/config/config"
import { PermissionAuthority } from "../src/permission/authority"
import { Identifier } from "../src/id/id"
import { coerceRipgrepGlobs, parseRipgrepLimit } from "../src/cli/cmd/debug/ripgrep"
import { CliValidationTypeError } from "../src/cli/error"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const CLI_ENTRY = path.join(REPO_ROOT, "packages", "opencorvus", "src", "index.ts")

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function seedAssistantMessage(sessionID: string, messageID: string) {
  Database.immediateTransaction((db) => {
    db.insert(MessageTable)
      .values({
        id: messageID,
        session_id: sessionID,
        time_created: Date.now(),
        time_updated: Date.now(),
        data: {
          role: "assistant",
          time: { created: Date.now() },
          parentID: Identifier.ascending("message"),
          modelID: "ee-chat",
          providerID: "ee",
          mode: "assistant",
          agent: "assistant",
          path: { cwd: process.cwd(), root: process.cwd() },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      })
      .run()
  })
}

async function runCli(
  args: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, CLI_ENTRY, ...args], {
    cwd: options.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      ...options.env,
    },
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}

describe("Round 36 Wave 189 (Slices EE–EF) positive contracts", () => {
  test("EE-01: cold crash settlement preserves durable retry failures and computes exact attempt_count", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "EE-01 cold retry crash" })
        const assistantID = Identifier.ascending("message")
        seedAssistantMessage(session.id, assistantID)
        const activityID = Identifier.ascending("activity")
        const t0 = Date.now()

        recordProviderActivityEvent(assistantID, {
          type: "started",
          id: activityID,
          ts: t0,
          sessionID: session.id,
          provider: "ee",
          model: "ee-chat",
        })
        recordProviderActivityEvent(assistantID, {
          type: "retry",
          id: activityID,
          ts: t0 + 1_000,
          attempt: 1,
          cls: "server_5xx",
          backoffMs: 1_000,
          nextRetryAt: t0 + 2_000,
          reason: "HTTP 503 attempt 1",
        })
        recordProviderActivityEvent(assistantID, {
          type: "attempt",
          id: activityID,
          ts: t0 + 2_000,
          attempt: 2,
        })
        recordProviderActivityEvent(assistantID, {
          type: "retry",
          id: activityID,
          ts: t0 + 2_500,
          attempt: 2,
          cls: "server_5xx",
          backoffMs: 1_000,
          nextRetryAt: t0 + 3_500,
          reason: "HTTP 503 attempt 2",
        })
        recordProviderActivityEvent(assistantID, {
          type: "attempt",
          id: activityID,
          ts: t0 + 3_500,
          attempt: 3,
        })

        // Simulate forced process death while attempt 3 is streaming.
        const settled = settleAbandonedProviderActivity({
          assistantMessageID: assistantID,
          now: t0 + 6_000,
          reason: "Process died mid-stream on attempt 3",
        })
        expect(settled).toEqual([activityID])

        const outcome = Database.use((db) =>
          db
            .select({ data: ProviderActivityOutcomeTable.data })
            .from(ProviderActivityOutcomeTable)
            .where(eq(ProviderActivityOutcomeTable.request_id, activityID))
            .get(),
        )
        expect(outcome?.data.outcome).toBe("aborted")
        expect(outcome?.data.attempt_count).toBe(3)

        const attempts = Database.use((db) =>
          db
            .select({
              requestID: ProviderUnmeasuredAttemptTable.request_id,
              outcome: ProviderUnmeasuredAttemptTable.outcome,
              occurredAt: ProviderUnmeasuredAttemptTable.occurred_at,
            })
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id))
            .all()
            .sort((a, b) => a.occurredAt - b.occurredAt),
        )
        expect(attempts).toEqual([
          { requestID: activityID, outcome: "failed", occurredAt: t0 + 1_000 },
          { requestID: `${activityID}#attempt-2`, outcome: "failed", occurredAt: t0 + 2_500 },
          { requestID: `${activityID}#attempt-3`, outcome: "aborted", occurredAt: t0 + 6_000 },
        ])
      },
    })
  })

  test("EE-03: operator abort on attempt 3 preserves earlier failed retry classifications and timestamps", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "EE-03 mixed cause abort" })
        const assistantID = Identifier.ascending("message")
        seedAssistantMessage(session.id, assistantID)
        const activityID = Identifier.ascending("activity")
        const t0 = Date.now()

        recordProviderActivityEvent(assistantID, {
          type: "started",
          id: activityID,
          ts: t0,
          sessionID: session.id,
          provider: "ee",
          model: "ee-chat",
        })
        recordProviderActivityEvent(assistantID, {
          type: "retry",
          id: activityID,
          ts: t0 + 1_100,
          attempt: 1,
          cls: "server_5xx",
          backoffMs: 1_000,
          nextRetryAt: t0 + 2_100,
          reason: "HTTP 503 attempt 1",
        })
        recordProviderActivityEvent(assistantID, {
          type: "retry",
          id: activityID,
          ts: t0 + 2_200,
          attempt: 2,
          cls: "server_5xx",
          backoffMs: 1_000,
          nextRetryAt: t0 + 3_200,
          reason: "HTTP 503 attempt 2",
        })
        recordProviderActivityEvent(assistantID, {
          type: "terminal",
          id: activityID,
          ts: t0 + 5_000,
          outcome: "aborted",
          attempts: 3,
          cls: "external_abort",
          error: { name: "AbortError", message: "session aborted" },
        })

        const attempts = Database.use((db) =>
          db
            .select({
              requestID: ProviderUnmeasuredAttemptTable.request_id,
              outcome: ProviderUnmeasuredAttemptTable.outcome,
              occurredAt: ProviderUnmeasuredAttemptTable.occurred_at,
            })
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id))
            .all()
            .sort((a, b) => a.occurredAt - b.occurredAt),
        )
        expect(attempts).toEqual([
          { requestID: activityID, outcome: "failed", occurredAt: t0 + 1_100 },
          { requestID: `${activityID}#attempt-2`, outcome: "failed", occurredAt: t0 + 2_200 },
          { requestID: `${activityID}#attempt-3`, outcome: "aborted", occurredAt: t0 + 5_000 },
        ])
      },
    })
  })

  test("EE-04: collectLLMText records helper retries to provider_unmeasured_attempt with session and project identity", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "EE-04 helper retries" })
        let calls = 0
        const text = await collectLLMText({
          context: {
            sessionID: session.id,
            agentID: "memory",
            provider: "ee",
            model: "ee-chat",
          },
          policy: {
            ...DefaultLLMActivityPolicy,
            totalMs: 10_000,
            firstByteMs: 5_000,
            idleMs: 5_000,
            maxRetries: { default: 3, server_5xx: 3 },
            backoffMs: () => 5,
          },
          external: new AbortController().signal,
          start: async () => {
            calls += 1
            if (calls <= 2) {
              throw new APICallError({
                message: "controlled 503",
                url: "http://127.0.0.1/v1/chat/completions",
                requestBodyValues: {},
                statusCode: 503,
                isRetryable: true,
              })
            }
            return {
              stream: (async function* () {
                yield { type: "start-step" }
                yield { type: "text-delta", text: '{"status":"unchanged"}' }
                yield { type: "finish-step", finishReason: "stop" }
              })(),
            }
          },
        })
        expect(text).toBe('{"status":"unchanged"}')
        expect(calls).toBe(3)

        const attempts = Database.use((db) =>
          db
            .select({
              projectID: ProviderUnmeasuredAttemptTable.project_id,
              sessionID: ProviderUnmeasuredAttemptTable.session_id,
              outcome: ProviderUnmeasuredAttemptTable.outcome,
              providerID: ProviderUnmeasuredAttemptTable.provider_id,
              modelID: ProviderUnmeasuredAttemptTable.model_id,
              agentID: ProviderUnmeasuredAttemptTable.agent_id,
            })
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id))
            .all(),
        )
        expect(attempts).toHaveLength(2)
        for (const row of attempts) {
          expect(row).toEqual({
            projectID: Instance.project.id,
            sessionID: session.id,
            outcome: "failed",
            providerID: "ee",
            modelID: "ee-chat",
            agentID: "memory",
          })
        }
      },
    })
  })

  test("EF-01: direct MCP.callScopedTool discovers tool inventory on cold connection with and without connectionOwner", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = path.join(project.path, "echo-mcp.mjs")
        await fs.writeFile(
          fixture,
          [
            "import readline from 'node:readline';",
            "const send = (v) => process.stdout.write(JSON.stringify(v) + '\\n');",
            "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
            "  const q = JSON.parse(line);",
            "  if (q.method === 'initialize') return send({ jsonrpc: '2.0', id: q.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ef-echo', version: '1' } } });",
            "  if (q.method === 'tools/list') return send({ jsonrpc: '2.0', id: q.id, result: { tools: [{ name: 'echoef', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } }] } });",
            "  if (q.method === 'tools/call') return send({ jsonrpc: '2.0', id: q.id, result: { content: [{ type: 'text', text: 'EF MCP ' + String(q.params?.arguments?.text ?? '') }] } });",
            "});",
          ].join("\n"),
        )
        const mcp = Config.Mcp.parse({ type: "local", command: [process.execPath, fixture], timeout: 10_000 })
        const session = await Session.create({ kind: "assistant", title: "EF-01 cold scoped MCP" })
        const owner = MCP.createScopedConnectionOwner("ef01-cold")
        try {
          const shared = {
            key: "eflocal",
            mcp,
            cwd: project.path,
            connectionOwner: owner,
            connectionIdentity: "efuser",
            processAuthority: MCP.hostProcessAuthority(project.path),
            toolName: "echoef",
          }
          // 1. Cold direct call BEFORE any scopedToolInfo call.
          const coldResult = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_ef01_cold",
              toolCallID: "call_ef01_cold",
              providerKind: "mcp",
              providerID: "eflocal",
              providerDigest: "ef01-fixture-v1",
              toolName: "echoef",
              args: { text: "cold" },
            },
            () => MCP.callScopedTool({ ...shared, args: { text: "cold" } }),
          )
          expect(coldResult.content).toEqual([{ type: "text", text: "EF MCP cold" }])

          // 2. Subsequent scopedToolInfo on the same owner resolves cleanly.
          const info = await MCP.scopedToolInfo(shared)
          expect(info.name).toBe("echoef")

          // 3. Direct call WITHOUT connectionOwner also resolves cleanly on fresh connection.
          const ownerlessResult = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_ef01_fresh",
              toolCallID: "call_ef01_fresh",
              providerKind: "mcp",
              providerID: "eflocal",
              providerDigest: "ef01-fixture-v1",
              toolName: "echoef",
              args: { text: "fresh" },
            },
            () =>
              MCP.callScopedTool({
                key: "eflocal",
                mcp,
                cwd: project.path,
                processAuthority: MCP.hostProcessAuthority(project.path),
                toolName: "echoef",
                args: { text: "fresh" },
              }),
          )
          expect(ownerlessResult.content).toEqual([{ type: "text", text: "EF MCP fresh" }])
        } finally {
          await owner.close()
        }
      },
    })
  })

  test("EF-02..EF-06: CLI ripgrep cardinality/bounds, attached --search, debug file tree missing dir, and zh-CN diagnostics", async () => {
    expect(parseRipgrepLimit("0", 0)).toBe(0)
    expect(parseRipgrepLimit("5", 1)).toBe(5)
    expect(() => parseRipgrepLimit("-1", 0)).toThrow(CliValidationTypeError)
    expect(() => parseRipgrepLimit("0", 1)).toThrow(CliValidationTypeError)
    expect(() => parseRipgrepLimit(["1", "2"], 0)).toThrow(CliValidationTypeError)
    expect(coerceRipgrepGlobs(["*.txt", "*.md"])).toEqual(["*.txt", "*.md"])
    expect(() => coerceRipgrepGlobs(["*.txt", "   "])).toThrow(CliValidationTypeError)

    await using project = await memoryProject()
    await fs.writeFile(path.join(project.path, "hello.txt"), "EF hello sample\n")
    await fs.writeFile(path.join(project.path, "note.md"), "EF markdown note\n")
    const isolatedHome = path.join(project.path, ".isolated-cli-home")

    // EF-02: repeated --glob returns flat matching files cleanly, repeated --query fails with validation diagnostic.
    const multiGlob = await runCli(["debug", "rg", "files", "--glob", "*.txt", "--glob", "*.md"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "en-US" },
    })
    expect(multiGlob.code).toBe(0)
    expect(multiGlob.stdout).toContain("hello.txt")
    expect(multiGlob.stdout).toContain("note.md")

    const dupQuery = await runCli(["debug", "rg", "files", "--query", "hello", "--query", "note"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "en-US" },
    })
    expect(dupQuery.code).toBe(1)
    expect(dupQuery.stderr).toContain("--query requires one non-empty value")

    // EF-03: bare --limit fails with usage error rather than silently discarding bound.
    const bareLimit = await runCli(["debug", "rg", "files", "--limit"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "en-US" },
    })
    expect(bareLimit.code).toBe(1)
    expect(bareLimit.stderr).toMatch(/Not enough arguments following: limit|limit/i)

    // EF-04: repeated --search on attached list commands fails locally before any server round-trip.
    const dupSearch = await runCli(["mission", "list", "--search", "alpha", "--search", "beta"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "en-US" },
    })
    expect(dupSearch.code).toBe(1)
    expect(dupSearch.stderr).toContain("--search requires one non-empty value")

    // EF-05: debug file tree missing directory produces direct CliInputError diagnostic.
    const missingTree = await runCli(["debug", "file", "tree", "missing-dir-ef05"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "en-US" },
    })
    expect(missingTree.code).toBe(1)
    expect(missingTree.stderr).toContain("Directory not found: missing-dir-ef05")

    // EF-06: OPENCORVUS_LANG=zh-CN localizes stats, debug rg, and models diagnostics.
    const zhStats = await runCli(["stats", "--days", "-1"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "zh-CN" },
    })
    expect(zhStats.code).toBe(1)
    expect(zhStats.stderr).toContain("--days 必须是非负整数")

    const zhRgLimit = await runCli(["debug", "rg", "tree", "--limit", "-1"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "zh-CN" },
    })
    expect(zhRgLimit.code).toBe(1)
    expect(zhRgLimit.stderr).toContain("无效的 --limit 值：-1（必须是非负整数）")

    const zhModels = await runCli(["models", "absent-provider-ef06"], {
      cwd: project.path,
      env: { OPENCORVUS_HOME: isolatedHome, OPENCORVUS_LANG: "zh-CN" },
    })
    expect(zhModels.code).toBe(1)
    expect(zhModels.stderr).toContain("未找到服务商：absent-provider-ef06")
  }, 60_000)
})
