import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Hono } from "hono"
import { tmpdir } from "./fixture/fixture"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { UsageLedger } from "@/usage"
import {
  captureContinuousGoalUsage,
  createContinuousGoal,
  goalContinuationIdentity,
  readContinuousGoal,
  requestGoalContinuation,
  resolveGoalOwner,
  updateContinuousGoal,
} from "@/continuous-goal/store"
import { DeclarativeHooks } from "@/hooks"
import { serverErrorResponse } from "@/server/error-handler"
import { resolvePromptParts } from "@/session/prompt/parts"
import { EntryNotFoundError } from "@/file/contracts"
import { readSessionStats } from "@/usage/session-stats"
import { executionInvocation, isJsonRun } from "@/cli/run-error"

const packageRoot = path.resolve(import.meta.dir, "..")

function recordTestUsage(sessionID: string, totalTokens: number, onRecorded?: (usageID: string) => void) {
  UsageLedger.record({
    providerID: "deepseek",
    modelID: "deepseek-flash",
    purpose: "session",
    sessionID,
    tokens: {
      input: totalTokens,
      output: 0,
      reasoning: 0,
      total: totalTokens,
      cache: { read: 0, write: 0 },
    },
    costUSD: 0.001,
    billing: { status: "priced" },
    onRecorded,
  })
}

describe("Harness Slices O–P backend & CLI positive contract regressions", () => {
  test("O-02: CLI session context rejects missing and foreign-project sessions with structured JSON error and exit 1", async () => {
    await using projA = await tmpdir({ git: true })
    await using projB = await tmpdir({ git: true })
    let sessionInA = ""
    await Instance.provide({
      directory: projA.path,
      fn: async () => {
        const created = await Session.create({ kind: "assistant" })
        sessionInA = created.id
      },
    })

    const missing = Bun.spawnSync(
      [process.execPath, "src/index.ts", "session", "context", "ses_missing_o02", "--dir", projA.path, "--json"],
      { cwd: packageRoot, env: currentTestChildEnvironment(), stdin: "ignore", timeout: 30_000 },
    )
    expect(missing.exitCode).toBe(1)
    const missingBody = JSON.parse(missing.stdout.toString().trim())
    expect(missingBody).toMatchObject({
      type: "error",
      error: { name: "NotFoundError" },
    })

    const foreign = Bun.spawnSync(
      [process.execPath, "src/index.ts", "session", "context", sessionInA, "--dir", projB.path, "--json"],
      { cwd: packageRoot, env: currentTestChildEnvironment(), stdin: "ignore", timeout: 30_000 },
    )
    expect(foreign.exitCode).toBe(1)
    const foreignBody = JSON.parse(foreign.stdout.toString().trim())
    expect(foreignBody).toMatchObject({
      type: "error",
      error: { name: "NotFoundError" },
    })
  }, 90_000)

  test("O-06: completing a continuous goal attributes the closing step of that same turn while keeping later human turns separate", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(
          owner,
          { requestID: "o06-create", objective: "Complete and report", turnBudget: 1, tokenBudget: 500 },
          "user",
        )
        const continuation = requestGoalContinuation(owner, goal, "frontier-0")
        const ids = goalContinuationIdentity(continuation)
        const turnStart = Date.now()
        await Session.updateMessage({
          id: ids.messageID,
          sessionID: session.id,
          role: "user",
          author: "goal-controller",
          time: { created: turnStart },
          agent: "chat",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
          extra: {
            wake_reason: {
              source: "continuous_goal",
              goalID: goal.id,
              revision: continuation.revision,
              requestID: continuation.id,
            },
          },
        })

        // Step 1: tool-call step before completion
        const step1Hook = captureContinuousGoalUsage(session.id)
        expect(step1Hook).toBeDefined()
        recordTestUsage(session.id, 14_500, step1Hook)

        // Agent completes goal mid-turn
        updateContinuousGoal(
          owner,
          {
            requestID: "o06-complete",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "complete",
            reason: "Objective met",
          },
          session.id,
        )

        // Step 2: closing assistant reply of the SAME admitted turn must still be attributed!
        const closingHook = captureContinuousGoalUsage(session.id)
        expect(closingHook).toBeDefined()
        recordTestUsage(session.id, 15_070, closingHook)
        expect(readContinuousGoal(owner)).toMatchObject({
          status: "complete",
          tokensUsed: 29_570,
        })

        // Once the turn settles and a subsequent human prompt arrives, usage stays unattributed.
        const settledAt = Date.now() + 10
        await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "agent",
          parentID: ids.messageID,
          time: { created: settledAt - 5, completed: settledAt },
          modelID: "deepseek-flash",
          providerID: "deepseek",
          agent: "chat",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        })
        await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: settledAt + 20 },
          agent: "chat",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
        })
        const nextHumanHook = captureContinuousGoalUsage(session.id)
        recordTestUsage(session.id, 9_999, nextHumanHook)
        expect(readContinuousGoal(owner)).toMatchObject({
          status: "complete",
          tokensUsed: 29_570,
        })
      },
    })
  }, 30_000)

  test("O-08: DeclarativeHookBlockedError serializes as sanitized HTTP 403 NamedError without exposing raw command or paths", async () => {
    const app = new Hono()
    app.onError(serverErrorResponse)
    app.post("/hook-config", () => {
      throw new DeclarativeHooks.DeclarativeHookBlockedError(
        "UserPromptSubmit",
        "configuration",
        "Invalid hook config at C:\\secret\\path\\.opencorvus\\hooks.json",
        "configuration",
      )
    })
    app.post("/hook-cmd", () => {
      throw new DeclarativeHooks.DeclarativeHookBlockedError(
        "UserPromptSubmit",
        "guard-cmd",
        "STDERR_SECRET_TOKEN exit 7",
        "command",
      )
    })

    const cfgRes = await app.request("/hook-config", { method: "POST" })
    expect(cfgRes.status).toBe(403)
    const cfgBody = await cfgRes.json()
    expect(cfgBody).toEqual({
      name: "DeclarativeHookBlockedError",
      data: {
        event: "UserPromptSubmit",
        causeClass: "configuration",
        message: "Request blocked by invalid hook configuration on UserPromptSubmit.",
      },
    })

    const cmdRes = await app.request("/hook-cmd", { method: "POST" })
    expect(cmdRes.status).toBe(403)
    const cmdBody = await cmdRes.json()
    expect(cmdBody).toEqual({
      name: "DeclarativeHookBlockedError",
      data: {
        event: "UserPromptSubmit",
        causeClass: "command",
        message: "Request blocked because a fail-closed declarative hook failed on UserPromptSubmit.",
      },
    })
  })

  test("O-09: resolvePromptParts throws typed HTTP 404 FileNotFoundError with workspace-relative reference only", async () => {
    await using project = await tmpdir({ git: true })
    const app = new Hono()
    app.onError(serverErrorResponse)
    app.post("/cmd-ref", async () => {
      await Instance.provide({
        directory: project.path,
        fn: () => resolvePromptParts("Use @missing-o09.txt", ["missing-o09.txt"]),
      })
      return new Response("ok")
    })

    const res = await app.request("/cmd-ref", { method: "POST" })
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(body).toEqual({
      name: "FileNotFoundError",
      data: {
        path: "missing-o09.txt",
        message: 'Prompt file reference "missing-o09.txt" does not exist',
      },
    })
    expect(EntryNotFoundError.isInstance(new EntryNotFoundError({ path: "a", message: "m" }))).toBe(true)
  }, 30_000)

  test("O-10: stats rejects malformed --days, --tools, and --models values instead of returning silent zeroes", () => {
    expect(() => readSessionStats({ days: -1 })).toThrow(RangeError)
    expect(() => readSessionStats({ days: Number.NaN })).toThrow(RangeError)
    expect(() => readSessionStats({ days: 1.5 })).toThrow(RangeError)

    for (const args of [
      ["stats", "--days", "oops"],
      ["stats", "--days", "-1"],
      ["stats", "--models", "bogus"],
      ["stats", "--tools", "-2"],
    ]) {
      const child = Bun.spawnSync([process.execPath, "src/index.ts", ...args], {
        cwd: packageRoot,
        env: currentTestChildEnvironment(),
        stdin: "ignore",
        timeout: 30_000,
      })
      expect(child.exitCode, args.join(" ")).toBe(1)
      expect(child.stderr.toString(), args.join(" ")).toMatch(/non-negative integer/)
    }
  }, 45_000)

  test("O-11: executionInvocation enables unified JSON error serialization across all machine-readable CLI subcommands", () => {
    const jsonCases: string[][] = [
      ["session", "fork", "ses_missing", "--json"],
      ["session", "context", "ses_missing", "--json"],
      ["session", "rewind", "ses_missing", "--to", "msg_1", "--apply", "--json"],
      ["task", "status", "tsk_missing", "--format", "json"],
      ["mission", "status", "mis_missing", "--format=json"],
      ["question", "reject", "que_missing", "--format", "json"],
      ["permission", "revoke", "prm_missing", "--format", "json"],
      ["ledger", "list", "--format=json"],
      ["sandbox", "check", "--workspace", "missing", "--json"],
      ["status", "--json"],
      ["doctor", "--json"],
      ["config", "validate", "--json"],
      ["db", "doctor", "--json"],
    ]
    for (const args of jsonCases) {
      expect(executionInvocation(args).json, args.join(" ")).toBe(true)
      expect(isJsonRun(args), args.join(" ")).toBe(true)
    }
  })

  test("O-12: status exits non-zero when --dir targets a nonexistent workspace", () => {
    const missingDir = path.join(packageRoot, "__definitely_missing_workspace_o12__")
    const child = Bun.spawnSync(
      [process.execPath, "src/index.ts", "status", "--dir", missingDir, "--json"],
      {
        cwd: packageRoot,
        env: currentTestChildEnvironment(),
        stdin: "ignore",
        timeout: 30_000,
      },
    )
    expect(child.exitCode).toBe(1)
    const body = JSON.parse(child.stdout.toString().trim())
    expect(body).toMatchObject({
      type: "error",
      error: { name: "Error", data: { message: `Failed to change directory to ${missingDir}` } },
    })
  }, 30_000)
})
