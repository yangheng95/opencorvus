import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Global } from "../src/global"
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

  test("FileCheckpoints rejects traversal sessionIDs and non-SHA256 blob hashes, and deduplicates case-variant paths on Windows", async () => {
    for (const invalidSessionID of ["..", ".", "", "   "]) {
      await expect(FileCheckpoints.list(invalidSessionID)).rejects.toThrow("Invalid checkpoint sessionID")
      await expect(FileCheckpoints.forMessages(invalidSessionID, new Set(["m1"]))).rejects.toThrow(
        "Invalid checkpoint sessionID",
      )
      await expect(FileCheckpoints.revert(invalidSessionID, [])).rejects.toThrow("Invalid checkpoint sessionID")
      await expect(FileCheckpoints.clearSession(invalidSessionID)).rejects.toThrow("Invalid checkpoint sessionID")
    }
    expect((await stat(Global.Path.data)).isDirectory()).toBe(true)

    const dir = await mkdtemp(path.join(os.tmpdir(), "opencorvus-chk-r32-"))
    const sessionID = `ses_r32_chk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    try {
      const target = path.join(dir, "Sample.txt")
      await writeFile(target, "v2-latest", "utf8")

      await expect(
        FileCheckpoints.revert(sessionID, [
          {
            id: "chk_bad_hash",
            sessionID,
            messageID: "m1",
            tool: "edit",
            createdAt: 100,
            files: [{ filePath: target, existedBefore: true, beforeHash: "../../opencorvus.db" }],
          },
        ]),
      ).rejects.toThrow("Invalid checkpoint blob hash")

      const first = await FileCheckpoints.record({
        sessionID,
        messageID: "m1",
        tool: "edit",
        files: [
          {
            filePath: target,
            existedBefore: true,
            beforeBytes: Buffer.from("v0-earliest", "utf8"),
            afterBytes: Buffer.from("v1-middle", "utf8"),
          },
        ],
      })
      const variantPath = process.platform === "win32" ? path.join(dir, "sample.txt") : target
      const second = await FileCheckpoints.record({
        sessionID,
        messageID: "m2",
        tool: "edit",
        files: [
          {
            filePath: variantPath,
            existedBefore: true,
            beforeBytes: Buffer.from("v1-middle", "utf8"),
            afterBytes: Buffer.from("v2-latest", "utf8"),
          },
        ],
      })

      const reverted = await FileCheckpoints.revert(sessionID, [first!, second!])
      expect(reverted.revertedFiles).toEqual([path.resolve(target)])
      expect(await readFile(target, "utf8")).toBe("v0-earliest")
    } finally {
      await FileCheckpoints.clearSession(sessionID)
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("SessionContextDiagnostics handles BigInt, cyclic, and non-JSON tool inputs without crashing", () => {
    const cyclic: Record<string, unknown> = { count: 42n }
    cyclic.self = cyclic
    const messages = [
      {
        info: {
          id: "m_edge",
          sessionID: "s_edge",
          role: "assistant",
          providerID: "openai",
          modelID: "gpt-5",
          finish: "stop",
          tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1 },
        },
        parts: [
          {
            id: "p_cyclic",
            sessionID: "s_edge",
            messageID: "m_edge",
            type: "tool",
            callID: "c1",
            tool: "inspect",
            state: { status: "completed", input: cyclic, output: "ok", title: "ok", metadata: {}, time: { start: 1, end: 2 } },
          },
          {
            id: "p_symbol",
            sessionID: "s_edge",
            messageID: "m_edge",
            type: "tool",
            callID: "c2",
            tool: "inspect",
            state: {
              status: "completed",
              input: Symbol("non-json") as unknown as Record<string, unknown>,
              output: "done",
              title: "done",
              metadata: {},
              time: { start: 2, end: 3 },
            },
          },
        ],
      },
    ] as unknown as Message.WithParts[]

    const report = SessionContextDiagnostics.analyzeMessages("s_edge", messages)
    const parsed = SessionContextDiagnostics.ReportSchema.parse(report)
    expect(parsed.payloadChars.totalToolCalls).toBe(2)
    expect(parsed.payloadChars.toolInputChars).toBeGreaterThan(0)
    expect(parsed.payloadChars.toolOutputChars).toBe(6)
  })

  test("PermissionPolicyRules enforces ApplyPatch Move to targets, trailing-dot FQDN domains, prototype tool names, and cyclic/BigInt args", async () => {
    const moveRules: PermissionRulesConfig = {
      deny: ["ApplyPatch(.env)", "WebFetch(domain:evil.example.com)", "WebFetch(domain:*.corp.local)"],
      allow: ["custom_tool(*9n*)"],
    }

    const moveDenied = await PermissionPolicyRules.evaluatePermissionRules(moveRules, {
      toolName: "apply_patch",
      workspaceRoot: process.cwd(),
      args: {
        patchText: "*** Begin Patch\n*** Update File: safe.txt\n*** Move to: .env\n@@\n-a\n+b\n*** End Patch",
      },
    })
    expect(moveDenied.decision).toBe("deny")

    const fqdnExact = await PermissionPolicyRules.evaluatePermissionRules(moveRules, {
      toolName: "webfetch",
      args: { url: "https://evil.example.com./secret" },
    })
    expect(fqdnExact.decision).toBe("deny")

    const fqdnSubdomain = await PermissionPolicyRules.evaluatePermissionRules(moveRules, {
      toolName: "webfetch",
      args: { url: "https://api.corp.local./v1" },
    })
    expect(fqdnSubdomain.decision).toBe("deny")

    const protoTool = await PermissionPolicyRules.evaluatePermissionRules(moveRules, {
      toolName: "constructor",
      args: {},
    })
    expect(protoTool.decision).toBe("none")

    const cyclicArgs: Record<string, unknown> = { count: 9n }
    cyclicArgs.self = cyclicArgs
    const customAllowed = await PermissionPolicyRules.evaluatePermissionRules(moveRules, {
      toolName: "custom_tool",
      args: cyclicArgs,
    })
    expect(customAllowed.decision).toBe("allow")

    const repeatedStars = await PermissionPolicyRules.evaluatePermissionRules(
      { deny: ["Read(a/***b***c)"] },
      { toolName: "read", workspaceRoot: process.cwd(), args: { filePath: "a/x/b/y/c" } },
    )
    expect(repeatedStars.decision).toBe("deny")
  })
})
