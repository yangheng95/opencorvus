import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { shellCommandAnalysis } from "../src/permission/shell-scope"
import { PermissionPolicyRules, type PermissionRulesConfig } from "../src/permission/policy-rules"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { FileWatcher } from "../src/file/watcher"
import { ModelsDev } from "../src/provider/models"
import { SessionContextDiagnostics } from "../src/session/context-diagnostics"
import type { Message } from "../src/session/message"

describe("Round 6 disjoint hardening contracts", () => {
  test("shellCommandAnalysis preserves numeric/expansion arguments and unwraps env/command wrappers", async () => {
    const kill = await shellCommandAnalysis("kill -9 1234")
    expect(kill.invocations).toEqual([{ executable: "kill", arguments: ["-9", "1234"] }])

    const expanded = await shellCommandAnalysis("git status $EXTRA ${MORE}")
    expect(expanded.invocations).toEqual([{ executable: "git", arguments: ["status", "$EXTRA", "${MORE}"] }])

    const envUnset = await shellCommandAnalysis("env -u PATH rm -rf /tmp/x")
    expect(envUnset.invocations).toEqual([{ executable: "rm", arguments: ["-rf", "/tmp/x"] }])

    const envChdir = await shellCommandAnalysis("env -C /tmp rm -rf x")
    expect(envChdir.invocations).toEqual([{ executable: "rm", arguments: ["-rf", "x"] }])

    const chainedWrapper = await shellCommandAnalysis("env -u PATH command -p -- rm -rf /tmp/x")
    expect(chainedWrapper.invocations).toEqual([{ executable: "rm", arguments: ["-rf", "/tmp/x"] }])

    const commandQuery = await shellCommandAnalysis("command -v rm")
    expect(commandQuery.invocations).toEqual([{ executable: "command", arguments: ["-v", "rm"] }])
  })

  test("PermissionPolicyRules blocks wrapped/compound numeric commands, whitespace runs, unallowed expansions, and path-scoped tools", async () => {
    const rules: PermissionRulesConfig = {
      deny: [
        "Bash(kill -9:*)",
        "Bash(rm -rf:*)",
        "Grep(.env)",
        "Glob(secrets/**)",
        "List(secrets/**)",
        "CodeIntel(secrets/**)",
      ],
      allow: ["Bash(git status)"],
    }

    const compoundKill = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "echo ok && kill -9 1234" },
    })
    expect(compoundKill.decision).toBe("deny")

    const wrappedEnv = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "true && env -u PATH rm -rf /tmp/x" },
    })
    expect(wrappedEnv.decision).toBe("deny")

    const wrappedCmd = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "true && command -p rm -rf /tmp/x" },
    })
    expect(wrappedCmd.decision).toBe("deny")

    const whitespaceDeny = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "rm  -rf\n/tmp/x" },
    })
    expect(whitespaceDeny.decision).toBe("deny")

    const exactAllow = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "git status" },
    })
    expect(exactAllow.decision).toBe("allow")

    const extraExpansion = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "git status $EXTRA" },
    })
    expect(extraExpansion.decision).toBe("none")

    const workspace = path.resolve("workspace-policy-test")
    for (const [toolName, args] of [
      ["search_code", { path: path.join(workspace, ".env") }],
      ["glob", { path: path.join(workspace, "secrets/keys") }],
      ["list", { path: path.join(workspace, "secrets/tokens") }],
      ["code_intel", { filePath: path.join(workspace, "secrets/auth.ts") }],
    ] as const) {
      const outcome = await PermissionPolicyRules.evaluatePermissionRules(rules, {
        toolName,
        args,
        workspaceRoot: workspace,
      })
      expect(outcome.decision).toBe("deny")
    }
  })

  test("FileCheckpoints serializes blob persistence with pruning and replays intra-record duplicates in reverse", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "opencorvus-chk-r6-"))
    const sessionID = `ses_r6_chk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    try {
      const target = path.join(dir, "sample.txt")
      const original = Buffer.from("v0-original", "utf8")
      const middle = Buffer.from("v1-middle", "utf8")
      const latest = Buffer.from("v2-latest", "utf8")
      await writeFile(target, latest)

      // Exercise concurrent record + overflow pruning across MAX_CHECKPOINTS_PER_SESSION
      const total = FileCheckpoints.MAX_CHECKPOINTS_PER_SESSION + 5
      await Promise.all(
        Array.from({ length: total }, (_, idx) =>
          FileCheckpoints.record({
            sessionID,
            messageID: `msg_${idx}`,
            tool: "edit",
            files: [
              {
                filePath: target,
                existedBefore: true,
                beforeBytes: Buffer.from(`before-${idx}`, "utf8"),
                afterBytes: Buffer.from(`after-${idx}`, "utf8"),
              },
            ],
          }),
        ),
      )

      const duplicateRecord = await FileCheckpoints.record({
        sessionID,
        messageID: "msg_dup",
        tool: "apply_patch",
        files: [
          { filePath: target, existedBefore: true, beforeBytes: original, afterBytes: middle },
          { filePath: target, existedBefore: true, beforeBytes: middle, afterBytes: latest },
        ],
      })
      expect(duplicateRecord).toBeDefined()

      const reverted = await FileCheckpoints.revert(sessionID, [duplicateRecord!])
      expect(reverted.revertedFiles).toEqual([path.resolve(target)])
      expect(await readFile(target, "utf8")).toBe("v0-original")

      const listed = await FileCheckpoints.list(sessionID)
      expect(listed.length).toBe(FileCheckpoints.MAX_CHECKPOINTS_PER_SESSION)
    } finally {
      await FileCheckpoints.clearSession(sessionID)
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("FileWatcher.createSubscriptionController delivers terminal failure once and notifies late listeners", () => {
    const controller = FileWatcher.createSubscriptionController(() => undefined)
    const seen: string[] = []
    controller.subscription.onFailure((err) => seen.push(`early:${err.message}`))
    controller.fail(new Error("watcher crashed"))
    controller.fail(new Error("second error ignored"))
    controller.subscription.onFailure((err) => seen.push(`late:${err.message}`))

    expect(seen).toEqual(["early:watcher crashed", "late:watcher crashed"])
    expect(controller.subscription.failureReason()?.message).toBe("watcher crashed")
  })

  test("ModelsDev.refresh cancels unread body on non-2xx HTTP status", async () => {
    const originalFetch = globalThis.fetch
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("upstream unavailable"))
      },
      cancel() {
        cancelled = true
      },
    })
    globalThis.fetch = (async () =>
      new Response(body, { status: 503, statusText: "Service Unavailable" })) as unknown as typeof fetch
    try {
      const outcome = await ModelsDev.refresh()
      expect(outcome).toEqual({ ok: false, error: "503 Service Unavailable" })
      expect(cancelled).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("SessionContextDiagnostics report validates cleanly against schema-inferred contract", () => {
    const messages = [
      {
        info: { id: "m1", sessionID: "s1", role: "user", time: { created: 1 } },
        parts: [{ id: "p1", sessionID: "s1", messageID: "m1", type: "text", text: "inspect" }],
      },
      {
        info: {
          id: "m2",
          sessionID: "s1",
          role: "assistant",
          providerID: "openai",
          modelID: "gpt-5",
          finish: "stop",
          tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 400, write: 0 } },
          time: { created: 2 },
        },
        parts: [{ id: "p2", sessionID: "s1", messageID: "m2", type: "text", text: "done" }],
      },
    ] as unknown as Message.WithParts[]

    const report = SessionContextDiagnostics.analyzeMessages("s1", messages)
    const parsed = SessionContextDiagnostics.ReportSchema.parse(report)
    expect(parsed.tokens.totalPromptTokens).toBe(500)
    expect(parsed.tokens.cacheHitRatePct).toBe(80)
  })
})
