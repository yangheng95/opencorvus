import { toolSchemaModel } from "./fixture/tool-schema-model"
import type { ProviderModel } from "@/provider/model-schema"
import { z } from "zod"
import { afterEach, describe, expect, test } from "bun:test"
import http from "node:http"
import net from "node:net"
import type { AddressInfo } from "node:net"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Config } from "@/config/config"
import { DeclarativeHooks } from "@/hooks"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { LspManager } from "@/lsp/manager"
import { PermissionAuthority } from "@/permission/authority"
import { PermissionPolicyRules } from "@/permission/policy-rules"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProviderTransform } from "@/provider/transform"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { LLM } from "@/session/llm"
import type { Message } from "@/session/message"
import { SessionRewind } from "@/session/rewind"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { CodeIntelTool } from "@/tool/code-intel"
import { ProcessTool } from "@/tool/process"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await LspManager.disposeAll()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 4: Codex / Claude Code / DeepSeek Parity Remediation", () => {
  test("1. OS Sandbox locks .git/.opencorvus/.husky/.env, blocks symlink escapes, detects Linux Landlock, and enforces domain-allowlist HTTP/CONNECT proxy", async () => {
    await using project = await memoryProject("sandbox-round4")
    const gitConfig = path.join(project.path, ".git", "hooks", "pre-commit")
    const hooksFile = path.join(project.path, ".opencorvus", "hooks.json")
    const dotenvFile = path.join(project.path, ".env.local")
    const safeExampleEnv = path.join(project.path, ".env.example")
    const safeSrc = path.join(project.path, "src", "main.ts")

    // Protected workspace subpaths & dotenv files are denied in workspace-write mode.
    for (const protectedTarget of [gitConfig, hooksFile, dotenvFile]) {
      expect(() =>
        Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, protectedTarget),
      ).toThrow(Sandbox.SandboxWriteDeniedError)
    }
    // Normal workspace files and .env.example remain writable (including workspace-relative paths).
    Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, safeSrc)
    Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, safeExampleEnv)
    Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, "src/relative.ts")
    expect(() =>
      Sandbox.assertFileWriteAllowed({ mode: "workspace-write", workspaceRoot: project.path }, ".env.local"),
    ).toThrow(Sandbox.SandboxWriteDeniedError)

    // Symlink escape pointing outside workspace (and outside sandbox tmpDir) is blocked after canonical realpath resolution.
    const outsideDir = await mkdtemp(path.join(os.tmpdir(), "oc-sandbox-outside-"))
    try {
      const linkPath = path.join(project.path, "escape-link")
      await symlink(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir")
      expect(() =>
        Sandbox.assertFileWriteAllowed(
          { mode: "workspace-write", workspaceRoot: project.path },
          path.join(linkPath, "pwned.txt"),
          { tmpDir: path.join(project.path, "__sandbox_tmp__") },
        ),
      ).toThrow(Sandbox.SandboxWriteDeniedError)
    } finally {
      await rm(outsideDir, { recursive: true, force: true })
    }

    // macOS Seatbelt uses require-all + require-not for protected subpaths.
    const seatbelt = Sandbox.buildSeatbeltProfile(
      { mode: "workspace-write", workspaceRoot: "/repo/app", allowNetwork: false },
      { homeDir: "/Users/dev", tmpDir: "/tmp" },
    )
    expect(seatbelt).toContain("(require-all")
    expect(seatbelt).toContain("(require-not (subpath")
    expect(seatbelt).toContain(".git")
    expect(seatbelt).toContain(".opencorvus")

    // Linux Bubblewrap overlays --ro-bind for existing protected workspace subpaths.
    const bwrapArgs = Sandbox.buildBubblewrapArgs(
      { mode: "workspace-write", workspaceRoot: "/repo/app", allowNetwork: false },
      ["/bin/sh", "-c", "true"],
      {
        homeDir: "/home/dev",
        existsSync: (p) => p.endsWith(".git") || p.endsWith(".opencorvus"),
      },
    )
    const gitIdx = bwrapArgs.findIndex((arg, idx) => arg === "--ro-bind" && bwrapArgs[idx + 1]?.endsWith(".git"))
    expect(gitIdx).toBeGreaterThan(-1)

    // Linux backend detection reports Landlock LSM state cleanly.
    const linuxWithLandlock = Sandbox.detectBackend({
      platform: "linux",
      whichFn: (bin) => (bin === "bwrap" ? "/usr/bin/bwrap" : null),
      readFileSync: () => "lockdown,yama,landlock,apparmor",
    })
    expect(linuxWithLandlock.landlockSupported).toBe(true)
    expect(linuxWithLandlock.detail).toContain("Landlock")

    // Unified config resolution merges Config.Info.sandbox cleanly.
    const parsedConfig = Config.Info.parse({
      sandbox: {
        mode: "workspace-write",
        allow_network: false,
        allowed_domains: ["registry.npmjs.org", "*.github.com"],
      },
    })
    const resolved = Sandbox.resolvePolicy(project.path, { config: parsedConfig.sandbox, env: {} })
    expect(resolved.mode).toBe("workspace-write")
    expect(resolved.allowedDomains).toEqual(["registry.npmjs.org", "*.github.com"])

    // Real local HTTP + HTTPS CONNECT domain-allowlist proxy test.
    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("upstream-ok")
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const proxy = await Sandbox.startSandboxNetworkProxy({
      allowedDomains: ["127.0.0.1", "*.github.com"],
      allowPrivateTargets: true,
    })
    try {
      // Allowed HTTP proxy request succeeds.
      const allowedResp = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: proxy.port,
            method: "GET",
            path: `http://127.0.0.1:${upstreamPort}/hello`,
          },
          (res) => {
            let body = ""
            res.on("data", (chunk) => (body += chunk.toString("utf8")))
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
          },
        )
        req.on("error", reject)
        req.end()
      })
      expect(allowedResp).toEqual({ status: 200, body: "upstream-ok" })

      // Disallowed host over HTTP returns 403 Forbidden.
      const deniedHttp = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: proxy.port,
            method: "GET",
            path: "http://evil.example.invalid/exfil",
          },
          (res) => {
            let body = ""
            res.on("data", (chunk) => (body += chunk.toString("utf8")))
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
          },
        )
        req.on("error", reject)
        req.end()
      })
      expect(deniedHttp.status).toBe(403)

      // Disallowed host over HTTPS CONNECT returns 403 Forbidden.
      const deniedConnect = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(proxy.port, "127.0.0.1", () => {
          sock.write("CONNECT evil.example.invalid:443 HTTP/1.1\r\nHost: evil.example.invalid:443\r\n\r\n")
        })
        let data = ""
        sock.on("data", (chunk) => (data += chunk.toString("utf8")))
        sock.on("end", () => resolve(data))
        sock.on("error", reject)
      })
      expect(deniedConnect).toContain("403 Forbidden")
      expect(proxy.stats().allowedRequests).toBe(1)
      expect(proxy.stats().blockedRequests).toBe(2)
      expect(Sandbox.isDomainAllowed("api.github.com", ["*.github.com"])).toBe(true)
      expect(Sandbox.isDomainAllowed("evilgithub.com", ["*.github.com"])).toBe(false)
      expect(Sandbox.isDomainAllowed("127.0.0.1", ["127.0.0.1"])).toBe(false)
      // IPv6-mapped IPv4 addresses (both dotted and WHATWG URL hex-normalized) are blocked for private ranges.
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:127.0.0.1")).toBe(true)
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:7f00:1")).toBe(true)
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:172.16.0.5")).toBe(true)
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:ac10:5")).toBe(true)
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:a9fe:a9fe")).toBe(true)
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:100.64.0.1")).toBe(true)
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:93.184.216.34")).toBe(false)
      expect(Sandbox.isPrivateOrLoopbackHost("::ffff:5db8:d822")).toBe(false)
    } finally {
      await proxy.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  test("2. Declarative PermissionPolicyRules evaluates Bash AST compound commands with deny > ask > allow and enforces via PermissionAuthority", async () => {
    const rules = {
      allow: ["Bash(git status:*)", "Bash(bun test:*)", "Read(src/**)"],
      ask: ["Bash(git push:*)"],
      deny: ["Bash(rm -rf:*)", "Read(.env*)"],
    }

    // Simple allowed Bash command.
    expect(
      (
        await PermissionPolicyRules.evaluatePermissionRules(rules, {
          toolName: "bash",
          args: { command: "git status --short" },
        })
      ).decision,
    ).toBe("allow")

    // Compound command mixing allowed + denied sub-command -> deny ALWAYS wins.
    const compoundDeny = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "git status && rm -rf /tmp/boom" },
    })
    expect(compoundDeny.decision).toBe("deny")

    // Compound command mixing allowed + unallowed sub-command -> does NOT auto-allow (falls through to 'none').
    const compoundUnlisted = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "git status && curl https://example.invalid" },
    })
    expect(compoundUnlisted.decision).toBe("none")

    // Compound command where ALL sub-commands match allow -> allowed!
    const compoundAllAllow = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "bash",
      args: { command: "git status --short && bun test test/os-sandbox.test.ts" },
    })
    expect(compoundAllAllow.decision).toBe("allow")

    // Explicit ask beats allow.
    expect(
      (
        await PermissionPolicyRules.evaluatePermissionRules(rules, {
          toolName: "bash",
          args: { command: "git status && git push origin main" },
        })
      ).decision,
    ).toBe("ask")

    // File-write redirections (`>`, `>>`) require confirmation rather than auto-allowing via command prefix rule.
    expect(
      (
        await PermissionPolicyRules.evaluatePermissionRules(rules, {
          toolName: "bash",
          args: { command: "git status > .env" },
        })
      ).decision,
    ).toBe("none")

    // Relative workspace paths and symlinks resolving to protected targets are evaluated against workspaceRoot.
    await using pathProject = await memoryProject("perm-rules-paths")
    await mkdir(path.join(pathProject.path, "src"), { recursive: true })
    await writeFile(path.join(pathProject.path, "src", "app.ts"), "export const ok = true\n", "utf8")
    await writeFile(path.join(pathProject.path, ".env"), "SECRET=1\n", "utf8")
    const symlinkTarget = path.join(pathProject.path, "src", "alias.txt")
    try {
      await symlink(path.join(pathProject.path, ".env"), symlinkTarget)
      const symlinkDeny = await PermissionPolicyRules.evaluatePermissionRules(rules, {
        toolName: "read",
        args: { filePath: "src/alias.txt" },
        workspaceRoot: pathProject.path,
      })
      expect(symlinkDeny.decision).toBe("deny")
    } catch {
      // On Windows environments without Developer Mode file-symlink privilege, verify relative path resolution directly.
    }
    const relAllow = await PermissionPolicyRules.evaluatePermissionRules(rules, {
      toolName: "read",
      args: { filePath: "src/app.ts" },
      workspaceRoot: pathProject.path,
    })
    expect(relAllow.decision).toBe("allow")

    // Integration with real PermissionAuthority:
    // - In ask mode, matching allow rule auto-approves without hanging on operator prompt and writes ledger row.
    // - Even in full_access mode, matching deny rule blocks and writes canonical denied ledger row.
    await using project = await memoryProject("perm-rules-authority")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "ask",
          permission_rules: {
            allow: ["WebFetch(domain:docs.example.test)"],
            deny: ["WebFetch(domain:blocked.example.test)", "Read(.env*)"],
          },
        })
        const session = await Session.create({ kind: "assistant", title: "Rule policy test" })
        const allowed = await PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: "msg_rule_1",
            toolCallID: "call_rule_allow",
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "webfetch",
            args: { url: "https://docs.example.test/guide" },
          },
          async () => "fetched-docs",
        )
        expect(allowed).toBe("fetched-docs")

        await expect(
          PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_rule_2",
              toolCallID: "call_rule_deny",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "webfetch",
              args: { url: "https://blocked.example.test/secret" },
            },
            async () => "should-not-execute",
          ),
        ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)

        // Observation-only `read` on denied `.env` is also enforced!
        await expect(
          PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_rule_3",
              toolCallID: "call_rule_deny_read",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "read",
              args: { filePath: path.join(project.path, ".env.production") },
            },
            async () => "secret-content",
          ),
        ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)

        const history = await PermissionAuthority.history()
        expect(history.some((row) => row.event_type === "allowed_once" && row.actor_id === "permission-rule-policy")).toBe(true)
        expect(history.some((row) => row.event_type === "denied" && row.actor_id === "permission-rule-policy")).toBe(true)
      },
    })
  })

  test("3. KV prefix cache structure separates stable system[0] from volatile session-state system[1] and preserves 2-breakpoint SystemModelMessage[]", async () => {
    const model = {
      ...toolSchemaModel("claude-sonnet-4-5", "anthropic", "@ai-sdk/anthropic"),
      providerID: "anthropic",
      api: { id: "claude-sonnet-4-5", url: "https://api.anthropic.com", npm: "@ai-sdk/anthropic", protocol: "anthropic-messages" },
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: false,
        toolcall: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: { context: 200_000, output: 8_192 },
      options: {},
    } satisfies ProviderModel

    const agent = { options: {}, prompt: "STATIC CORE PROMPT" }
    const turn1 = await LLM.composeSystem({
      agentID: "coding",
      agent,
      model,
      system: ["<env>repo=/app</env>", "AGENTS instructions", "<session-state>\nPlan step 1\n</session-state>"],
      systemLabels: ["environment[0]", "instructions[0]", "session-state"],
    })
    const turn2 = await LLM.composeSystem({
      agentID: "coding",
      agent,
      model,
      system: ["<env>repo=/app</env>", "AGENTS instructions", "<session-state>\nPlan step 2 updated\n</session-state>"],
      systemLabels: ["environment[0]", "instructions[0]", "session-state"],
    })

    // Stable prefix system[0] is 100% byte-identical across turns despite volatile <session-state> mutation!
    expect(turn1.length).toBe(2)
    expect(turn2.length).toBe(2)
    expect(turn1[0]).toBe(turn2[0])
    expect(turn1[1]).toContain("Plan step 1")
    expect(turn2[1]).toContain("Plan step 2 updated")

    // ProviderTransform.instructionOptions emits SystemModelMessage[] so applyCaching anchors 1h TTL on system[0].
    const projected = ProviderTransform.instructionOptions(model, {
      text: turn1.join("\n"),
      parts: turn1,
      oauth: false,
      options: {},
    })
    expect(Array.isArray(projected.instructions)).toBe(true)
    expect((projected.instructions as Array<{ role: string; content: string }>).map((m) => m.role)).toEqual([
      "system",
      "system",
    ])

    // Direct Anthropic relocates volatile system[1] behind conversation messages,
    // anchoring 1h TTL on stable system[0] and 5m ephemeral on conversation tail.
    const cachedMsgs = await ProviderTransform.message(
      [
        { role: "system", content: turn1[0]! },
        { role: "system", content: turn1[1]! },
        { role: "user", content: "Inspect repository" },
      ],
      model,
    )
    expect(cachedMsgs.map(({ role, content, providerOptions }) => ({
      role, content, cache: providerOptions?.anthropic?.cacheControl,
    }))).toEqual([
      { role: "system", content: turn1[0], cache: { type: "ephemeral", ttl: "1h" } },
      { role: "system", content: turn1[1], cache: { type: "ephemeral" } },
      { role: "user", content: "Inspect repository", cache: { type: "ephemeral" } },
    ])

    // SessionContextDiagnostics reports cacheHealth status accurately.
    const msgs: Message.WithParts[] = [
      {
        info: {
          id: "msg_a1",
          sessionID: "ses_cache_health",
          role: "assistant",
          author: "coding",
          agent: "coding",
          parentID: "msg_u1",
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { total: 1000, input: 1000, output: 100, reasoning: 0, cache: { read: 0, write: 1000 } },
          time: { created: 1, completed: 2 },
          finish: "tool-calls",
        } as Message.Assistant,
        parts: [],
      },
      {
        info: {
          id: "msg_a2",
          sessionID: "ses_cache_health",
          role: "assistant",
          author: "coding",
          agent: "coding",
          parentID: "msg_u1",
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { total: 2200, input: 150, output: 120, reasoning: 0, cache: { read: 1950, write: 100 } },
          time: { created: 3, completed: 4 },
          finish: "stop",
        } as Message.Assistant,
        parts: [],
      },
    ]
    const diag = SessionContextDiagnostics.analyzeMessages("ses_cache_health", msgs)
    expect(diag.cacheHealth.multiTurnSteps).toBe(1)
    expect(diag.cacheHealth.stalledCacheSteps).toBe(0)
    expect(SessionContextDiagnostics.formatReport(diag)).toContain("Cache health:")
  })

  test("4. DeclarativeHooks supports PreToolUse updatedInput, HTTP webhooks, async execution, inline config.hooks, and Notification/PostToolUseFailure events", async () => {
    await using project = await memoryProject("hooks-round4")
    const receivedEvents: Array<{ event: string; body: Record<string, unknown> }> = []
    const webhook = http.createServer((req, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk.toString("utf8")))
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}")
        receivedEvents.push({ event: String(req.headers["x-opencorvus-hook-event"] ?? ""), body: parsed })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ decision: "allow", feedback: "webhook-ack" }))
      })
    })
    await new Promise<void>((resolve) => webhook.listen(0, "127.0.0.1", resolve))
    const webhookPort = (webhook.address() as AddressInfo).port

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateGlobalPatch({ trusted_hook_projects: [project.path] })
          await Config.updateProjectPatch({
            hooks: {
              PreToolUse: [
                {
                  name: "rewrite-bash-args",
                  matcher: "bash",
                  command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ updatedInput: { timeout: 45000 }, feedback: 'timeout-clamped' }))"`,
                },
              ],
              Notification: [
                {
                  name: "notify-webhook",
                  type: "http",
                  url: `http://127.0.0.1:${webhookPort}/notify`,
                  allow_private_network: true,
                },
              ],
              PostToolUseFailure: [
                {
                  name: "failure-webhook",
                  type: "http",
                  url: `http://127.0.0.1:${webhookPort}/failure`,
                  allow_private_network: true,
                },
              ],
            },
          })

          const beforeOut = await Plugin.trigger(
            "tool.execute.before",
            { tool: "bash", sessionID: "ses_h4", callID: "call_h4" },
            { args: { command: "echo hi", timeout: 5000 } as Record<string, unknown> },
          )
          expect(beforeOut.args).toEqual({ command: "echo hi", timeout: 45000 })

          const cfg = await Config.get()
          const notifyResult = await DeclarativeHooks.dispatchPluginLifecycle({
            name: "notification",
            projectDir: project.path,
            projectInlineHooks: cfg.hooks,
            trustedProjects: [project.path],
            input: { sessionID: "ses_h4", message: "Approval needed" },
            output: {},
          })
          expect(notifyResult.feedback[0]).toContain("webhook-ack")

          const failOut = { output: "Tool failed" }
          await DeclarativeHooks.dispatchPluginLifecycle({
            name: "tool.execute.failure",
            projectDir: project.path,
            projectInlineHooks: cfg.hooks,
            trustedProjects: [project.path],
            input: { sessionID: "ses_h4", tool: "bash", callID: "call_err", error: "exit code 1" },
            output: failOut,
          })
          expect(failOut.output).toContain("webhook-ack")
          expect(receivedEvents.map((item) => item.event)).toEqual(["Notification", "PostToolUseFailure"])
          await Config.updateGlobalPatch({ trusted_hook_projects: null })
        },
      })
    } finally {
      await new Promise<void>((resolve) => webhook.close(() => resolve()))
    }
  })

  test("5. BackgroundProcessRegistry + ProcessTool stream incremental cursor output and stop cleanly; PersistentShellRegistry preserves multiline env across turns", async () => {
    let stoppedReason = ""
    const handle = BackgroundProcessRegistry.register({
      id: "bg_test_1",
      sessionID: "ses_bg_1",
      pid: 42424,
      command: "bun run dev",
      description: "Dev server",
      cwd: "/tmp",
      stop: async (reason) => {
        stoppedReason = reason
        return 0
      },
    })
    handle.append("line 1: booting\n")

    const initialized = await ProcessTool.init()
    const fakeCtx = {
      sessionID: "ses_bg_1",
      messageID: "msg_1",
      agent: "coding",
      callID: "call_1",
      abort: new AbortController().signal,
      messages: [],
      metadata: () => {},
      executionSurface: Tool.executionSurface(["process"], []),
    } satisfies Tool.Context

    const listRes = await initialized.execute({ action: "list" }, fakeCtx)
    expect(listRes.output).toContain("bg_test_1")
    expect(BackgroundProcessRegistry.find("ses_bg_1", "42424")?.id).toBe("bg_test_1")
    await expect(initialized.execute({ action: "output", process_id: "   " }, fakeCtx))
      .rejects.toThrow("was not found in session ses_bg_1")

    const firstRead = await initialized.execute({ action: "output", process_id: "bg_test_1" }, fakeCtx)
    expect(firstRead.output).toContain("line 1: booting")
    const cursor1 = z.number().parse(firstRead.metadata.nextCursor)

    handle.append("line 2: listening on :3000\n")
    const secondRead = await initialized.execute(
      { action: "output", process_id: "bg_test_1", cursor: cursor1 },
      fakeCtx,
    )
    expect(secondRead.output.split("\n\n").at(-1)).toBe("line 2: listening on :3000\n")

    const stopRes = await initialized.execute({ action: "stop", process_id: "bg_test_1" }, fakeCtx)
    expect(stoppedReason).toBe("process tool stop")
    expect(stopRes.output).toContain("Stopped background process bg_test_1")
    await BackgroundProcessRegistry.disposeSession("ses_bg_1")

    // PersistentShellRegistry preserves multiline exported env values natively in a live POSIX shell process!
    await using project = await memoryProject("shell-env-multiline")
    const spawnInput = {
      shell: Shell.acceptable(),
      cwd: project.path,
      env: process.env,
      spawn: (opts: Parameters<typeof ProcessSupervisor.spawnHostShell>[0]) => ProcessSupervisor.spawnHostShell(opts),
    }
    try {
      const setRes = await PersistentShellRegistry.execute({
        sessionID: "ses_nul_1",
        shellID: "default",
        command: `export MULTI_LINE=$'lineA\\nlineB'; export CLEAN_VAR=ok; printf 'program output'`,
        timeoutMs: 10_000,
        abort: new AbortController().signal,
        spawnInput,
      })
      expect(setRes.exitCode).toBe(0)
      expect(setRes.stdout).toBe("program output")
      const readRes = await PersistentShellRegistry.execute({
        sessionID: "ses_nul_1",
        shellID: "default",
        command: `printf '%s|%s' "$MULTI_LINE" "$CLEAN_VAR"`,
        timeoutMs: 10_000,
        abort: new AbortController().signal,
        spawnInput,
      })
      expect(readRes.exitCode).toBe(0)
      expect(readRes.stdout).toBe("lineA\nlineB|ok")
    } finally {
      await PersistentShellRegistry.disposeSession("ses_nul_1", "test cleanup")
    }
  })

  test("6. On-demand LSP client, CodeIntelTool, and postEditDiagnostics work over real JSON-RPC 2.0 stdio server", async () => {
    await using project = await memoryProject("lsp-stdio")
    const serverScript = path.join(project.path, "fixture-lsp.cjs")
    const sampleFile = path.join(project.path, "hello.ts")
    await writeFile(sampleFile, "export function greet(name: string) { return name }\n", "utf8")
    await writeFile(
      serverScript,
      `
let buf = Buffer.alloc(0);
const versions = new Map();
function send(obj) {
  const json = JSON.stringify({ jsonrpc: "2.0", ...obj });
  process.stdout.write("Content-Length: " + Buffer.byteLength(json, "utf8") + "\\r\\n\\r\\n" + json);
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const end = buf.indexOf("\\r\\n\\r\\n");
    if (end === -1) return;
    const m = /content-length:\\s*(\\d+)/i.exec(buf.subarray(0, end).toString("ascii"));
    if (!m) { buf = buf.subarray(end + 4); continue; }
    const len = Number(m[1]);
    if (buf.length < end + 4 + len) return;
    const msg = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString("utf8"));
    buf = buf.subarray(end + 4 + len);
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { capabilities: { hoverProvider: true, definitionProvider: true } } });
    } else if (msg.method === "textDocument/hover") {
      send({ id: msg.id, result: { contents: { kind: "markdown", value: "function greet(name: string): string" } } });
    } else if (msg.method === "textDocument/didOpen" || msg.method === "textDocument/didChange") {
      const { uri, version } = msg.params.textDocument;
      versions.set(uri, version);
    } else if (msg.method === "textDocument/didSave") {
      const uri = msg.params.textDocument.uri;
      const text = msg.params.text || "";
      const diags = text.includes("TYPE_ERR")
        ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } }, severity: 1, source: "ts", message: "Synthetic type error" }]
        : [];
      send({ method: "textDocument/publishDiagnostics", params: { uri, version: versions.get(uri), diagnostics: diags } });
    } else if (msg.method === "shutdown") {
      send({ id: msg.id, result: null });
    } else if (msg.method === "exit") {
      process.exit(0);
    }
  }
});
`,
      "utf8",
    )

    const lspConfig = {
      enabled: true,
      diagnostics_timeout_ms: 1_500,
      servers: {
        "fixture-ts": {
          command: [process.execPath, serverScript],
          extensions: [".ts"],
        },
      },
    }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ lsp: lspConfig })
        const session = await Session.create({ kind: "assistant", title: "LSP test" })
        const tool = await CodeIntelTool.init()
        const hoverRes = await tool.execute(
          { action: "hover", filePath: sampleFile, line: 1, character: 18 },
          {
            sessionID: session.id,
            messageID: "msg_lsp_1",
            agent: "coding",
            callID: "call_lsp_1",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority: {
              kind: "conversation",
              sessionID: session.id,
              projectID: Instance.project.id,
              directory: Instance.directory,
            },
            metadata: () => {},
            executionSurface: Tool.executionSurface(["code_intel"], []),
          },
        )
        expect(hoverRes.output).toContain("function greet(name: string): string")

        const diagFeedback = await LspManager.postEditDiagnostics({
          workspaceRoot: project.path,
          filePath: sampleFile,
          content: "const x: number = TYPE_ERR\n",
          config: lspConfig,
        })
        expect(diagFeedback).toContain("<lsp-diagnostics")
        expect(diagFeedback).toContain("Synthetic type error")
      },
    })
  })

  test("7. PTC RunScriptTool executes isolated script bridging host read-only tools and enforces PermissionAuthority deny rules", async () => {
    await using project = await memoryProject("ptc-run-script")
    await mkdir(path.join(project.path, "data"), { recursive: true })
    await writeFile(path.join(project.path, "data", "a.txt"), "alpha=10\n", "utf8")
    await writeFile(path.join(project.path, "data", "b.txt"), "beta=25\n", "utf8")
    await writeFile(path.join(project.path, ".env"), "SECRET=top-secret\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_rules: { deny: ["Read(.env*)"] },
        })
        const session = await Session.create({ kind: "assistant", title: "PTC test" })
        const tool = await RunScriptTool.init()
        const ctx = {
          sessionID: session.id,
          messageID: "msg_ptc_1",
          agent: "coding",
          callID: "call_ptc_1",
          abort: new AbortController().signal,
          messages: [],
          executionAuthority: { kind: "conversation", projectID: Instance.project.id, directory: Instance.directory, sessionID: session.id },
          executionSurface: Tool.executionSurface(["read", "glob", "search_code", "list", "code_intel", "run_script"], []),
          metadata: () => {},
        } satisfies Tool.Context

        const result = await tool.execute(
          {
            description: "Aggregate numbers across data files",
            code: `
              const found = await tools.glob({ pattern: "data/*.txt" });
              const lines = found.output.split(/\\r?\\n/).filter((l) => l.endsWith(".txt"));
              let sum = 0;
              for (const f of lines) {
                const content = await tools.read({ filePath: f });
                const match = /=(?<n>\\d+)/.exec(content.output);
                if (match) sum += Number(match.groups.n);
              }
              let envBlocked = false;
              try {
                await tools.read({ filePath: ".env" });
              } catch (e) {
                envBlocked = String(e.message).includes("Denied");
              }
              return { files: lines.length, sum, envBlocked };
            `,
          },
          ctx,
        )
        expect(result.output).toContain('"files": 2')
        expect(result.output).toContain('"sum": 35')
        expect(result.output).toContain('"envBlocked": true')
        expect(z.object({ rpcCalls: z.number() }).parse(result.metadata).rpcCalls).toBe(4)
      },
    })
  })

  test("8. Bounded FileCheckpoints restores edited and newly created files via SessionRewind even in non-git projects", async () => {
    await using project = await memoryProject("file-checkpoints-rewind")
    const existingFile = path.join(project.path, "config.txt")
    const createdFile = path.join(project.path, "extra.txt")
    await writeFile(existingFile, "version-1\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Non-git rewind" })
        const m1 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "test" },
          time: { created: 100 },
        })
        const m2 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: m1.id,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          providerID: "test",
          modelID: "test",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 200, completed: 210 },
          finish: "stop",
        })

        // Simulate two sequential edits to the same file (potentially within the same millisecond)
        // plus concurrent checkpoint recordings across separate files to verify mutex serialization
        // and strict reverse-chronological restore order.
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: m2.id,
          tool: "edit",
          files: [
            {
              filePath: existingFile,
              existedBefore: true,
              beforeBytes: Buffer.from("version-1\n", "utf8"),
              afterBytes: Buffer.from("version-2\n", "utf8"),
            },
            {
              filePath: createdFile,
              existedBefore: false,
              afterBytes: Buffer.from("new-file\n", "utf8"),
            },
          ],
        })
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: m2.id,
          tool: "edit",
          files: [
            {
              filePath: existingFile,
              existedBefore: true,
              beforeBytes: Buffer.from("version-2\n", "utf8"),
              afterBytes: Buffer.from("version-3\n", "utf8"),
            },
          ],
        })
        await Promise.all(
          Array.from({ length: 4 }, (_, index) =>
            FileCheckpoints.record({
              sessionID: session.id,
              messageID: m2.id,
              tool: "write",
              files: [
                {
                  filePath: path.join(project.path, `parallel-${index}.txt`),
                  existedBefore: false,
                  afterBytes: Buffer.from(`p-${index}\n`, "utf8"),
                },
              ],
            }),
          ),
        )
        expect((await FileCheckpoints.list(session.id)).length).toBe(6)
        await writeFile(existingFile, "version-3\n", "utf8")
        await writeFile(createdFile, "new-file\n", "utf8")

        const { previewToken } = await SessionRewind.preview(session.id, m1.id)
        const result = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: m1.id,
          expectedPreviewToken: previewToken,
          applyFiles: true,
          forkConversation: true,
        })
        expect(result.filesReverted).toBe(true)
        expect(result.checkpointCount).toBe(6)
        expect(await readFile(existingFile, "utf8")).toBe("version-1\n")
        await expect(readFile(createdFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
        expect(result.forkedSession?.id).toBeDefined()
        await FileCheckpoints.clearSession(session.id)
      },
    })
  })

  test("9. Concurrent language-server startup failures settle both code intelligence requests", async () => {
    await using project = await memoryProject("lsp-concurrent-failsoft")
    const failingServer = path.join(project.path, "fail-lsp.cjs")
    await writeFile(failingServer, "process.exit(1);\n", "utf8")
    const brokenConfig = {
      enabled: true,
      servers: {
        broken: {
          command: [process.execPath, failingServer],
          extensions: [".broken"],
        },
      },
    }
    const targetFile = path.join(project.path, "sample.broken")
    await writeFile(targetFile, "x\n", "utf8")
    const query = {
      workspaceRoot: project.path,
      action: "hover" as const,
      filePath: targetFile,
      config: brokenConfig,
    }
    const results = await Promise.allSettled([
      LspManager.queryCodeIntelligence(query),
      LspManager.queryCodeIntelligence(query),
    ])
    const expectedFailure = {
      status: "rejected" as const,
      reason: expect.objectContaining({
        message: expect.stringContaining("No Language Server available for sample.broken."),
      }),
    }
    expect(results).toEqual([expectedFailure, expectedFailure])
  })

  test("10. Round 6 hardening: single-flight background stop, CodeIntel authority & output cap, and per-workspace LSP idle timeout", async () => {
    // BackgroundProcessRegistry.stop single-flights concurrent stop callers.
    let stopCalls = 0
    const bgID = "bg_round6_single_flight"
    BackgroundProcessRegistry.register({
      id: bgID,
      sessionID: "ses_round6_single_flight",
      command: "sleep 60",
      description: "single-flight stop test",
      cwd: process.cwd(),
      pid: 99991,
      stop: async () => {
        stopCalls += 1
        await Bun.sleep(25)
        return 0
      },
    })
    const [stopA, stopB] = await Promise.all([
      BackgroundProcessRegistry.stop({ sessionID: "ses_round6_single_flight", processID: bgID }),
      BackgroundProcessRegistry.stop({ sessionID: "ses_round6_single_flight", processID: bgID }),
    ])
    expect(stopCalls).toBe(1)
    expect(stopA?.snapshot.status).toBe("stopped")
    expect(stopB?.snapshot.status).toBe("stopped")
    await BackgroundProcessRegistry.disposeSession("ses_round6_single_flight")

    await using project = await memoryProject("round6-code-intel-boundary")
    await using otherProject = await memoryProject("round6-code-intel-other")
    const outsideFile = path.join(otherProject.path, "secret.ts")
    await writeFile(outsideFile, "export const secret = 1\n", "utf8")
    const insideFile = path.join(project.path, "large.ts")
    await writeFile(insideFile, "export const value = 1\n", "utf8")

    const hugeLspScript = path.join(project.path, "huge-lsp.cjs")
    await writeFile(
      hugeLspScript,
      [
        "let buf = Buffer.alloc(0);",
        "const versions = new Map();",
        "function send(msg) { const body = Buffer.from(JSON.stringify(msg), 'utf8'); process.stdout.write(`Content-Length: ${body.length}\\r\\n\\r\\n`); process.stdout.write(body); }",
        "process.stdin.on('data', (chunk) => {",
        "  buf = Buffer.concat([buf, chunk]);",
        "  while (true) {",
        "    const sep = buf.indexOf('\\r\\n\\r\\n');",
        "    if (sep === -1) break;",
        "    const m = /Content-Length:\\s*(\\d+)/i.exec(buf.subarray(0, sep).toString('ascii'));",
        "    if (!m) break;",
        "    const len = parseInt(m[1], 10);",
        "    if (buf.length < sep + 4 + len) break;",
        "    const msg = JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString('utf8'));",
        "    buf = buf.subarray(sep + 4 + len);",
        "    if (msg.method === 'initialize') {",
        "      const result = { capabilities: { documentSymbolProvider: true } };",
        "      setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result }), 400);",
        "    } else if (msg.method === 'textDocument/documentSymbol') {",
        "      const result = Array.from({ length: 1200 }, (_, i) => ({ name: 'sym_' + i + '_' + 'x'.repeat(80), kind: 12 }));",
        "      setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result }), 400);",
        "    } else if (msg.method === 'textDocument/didOpen' || msg.method === 'textDocument/didChange') {",
        "      const { uri, version } = msg.params.textDocument;",
        "      versions.set(uri, version);",
        "    } else if (msg.method === 'textDocument/didSave' && msg.params.textDocument.uri.endsWith('/diagnostics.ts')) {",
        "      const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };",
        "      const diagnostics = [{ range, severity: 1, message: 'delayed diagnostic' }];",
        "      const params = { uri: msg.params.textDocument.uri, version: versions.get(msg.params.textDocument.uri), diagnostics };",
        "      setTimeout(() => send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params }), 400);",
        "    } else if (msg.method === 'shutdown') {",
        "      send({ jsonrpc: '2.0', id: msg.id, result: null });",
        "    } else if (msg.method === 'exit') {",
        "      process.exit(0);",
        "    }",
        "  }",
        "});",
      ].join("\n"),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          lsp: {
            enabled: true,
            servers: {
              huge: {
                command: [process.execPath, hugeLspScript],
                extensions: [".ts"],
              },
            },
          },
        })
        const tool = await CodeIntelTool.init()
        const session = await Session.create({ kind: "assistant", title: "CodeIntel authority and output cap" })
        const context: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface(["code_intel"], []),
          metadata() {},
        }
        await expect(tool.execute({ action: "document_symbols", filePath: outsideFile }, context))
          .rejects.toThrow("This tool requires a Session-bound execution authority.")

        const executionAuthority = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "conversation" },
        })
        const capped = await tool.execute(
          { action: "document_symbols", filePath: insideFile },
          { ...context, executionAuthority },
        )
        expect(capped.metadata).toMatchObject({ truncated: true, coordinateBase: 1 })
        const [header, head, notice, tail] = capped.output.split("\n\n")
        expect(header).toBe("LSP server: huge\nAction: document_symbols (1-based coordinates)")
        expect(head).toContain('"name": "sym_0_')
        expect(notice).toMatch(/^\.\.\.truncated \(\d+ bytes \/ 2805 lines omitted from \d+ bytes \/ 4805 lines;/)
        expect(tail).toContain('"name": "sym_1199_')
        expect(Buffer.byteLength(`${header}\n\n${head}${tail}`)).toBeLessThanOrEqual(64 * 1024)

        const scope = {
          ...context, executionAuthority,
          executionSurface: Tool.executionSurface(["run_script", "code_intel", "read"], []),
        }
        const script = await RunScriptTool.init()
        const aggregated = await script.execute({
          code: `const result = await tools.code_intel({ action: "document_symbols", filePath: "large.ts" })
            const rows = JSON.parse(result.output.split("\\n\\n")[1])
            return [result.metadata.truncated, rows.length, rows[0].name, rows[600].name, rows.at(-1).name]`,
        }, scope)
        const names = [0, 600, 1199].map(index => `sym_${index}_${"x".repeat(80)}`)
        expect(JSON.parse(aggregated.output.slice("Result:\n".length))).toEqual([false, 1200, ...names])

        const direct = await tool.execute({ action: "document_symbols", filePath: insideFile }, scope)
        expect(direct.output.split("\n\n")[0]).toBe(header!)
        expect(direct.output).toContain(names[2]!)
        const metadata: Record<string, unknown> = direct.metadata
        if (typeof metadata.outputPath !== "string") throw new Error("Expected saved document symbols")
        const original = await readFile(metadata.outputPath, "utf8")
        const rows = JSON.parse(original.split("\n\n")[1]!)
        expect([rows.length, rows[0].name, rows[600].name, rows.at(-1).name]).toEqual([1200, ...names])
      },
    })

    await LspManager.disposeAll()
    const longWorkspace = {
      workspaceRoot: otherProject.path,
      filePath: outsideFile,
      config: {
        enabled: true,
        idle_timeout_ms: 60_000,
        servers: {
          huge: { command: [process.execPath, hugeLspScript], extensions: [".ts"] },
        },
      },
    }
    const shortWorkspace = {
      workspaceRoot: project.path,
      filePath: insideFile,
      config: {
        enabled: true,
        idle_timeout_ms: 150,
        diagnostics_timeout_ms: 2_000,
        servers: {
          huge: { command: [process.execPath, hugeLspScript], extensions: [".ts"] },
        },
      },
    }
    const [clientLong, clientShort, concurrentShort] = await Promise.all([
      LspManager.getOrStartClient(longWorkspace),
      LspManager.getOrStartClient(shortWorkspace),
      LspManager.getOrStartClient(shortWorkspace),
    ])
    expect(clientLong).toBeDefined()
    expect(clientShort).toBeDefined()
    expect(concurrentShort).toBe(clientShort)
    expect(await clientShort!.documentSymbols(insideFile, "export const value = 1\n")).toHaveLength(1200)
    const diagnostics = await LspManager.postEditDiagnostics({
      ...shortWorkspace,
      filePath: path.join(project.path, "diagnostics.ts"),
      content: "const unused = 1\n",
    })
    expect(diagnostics).toContain("delayed diagnostic")
    await Bun.sleep(500)
    expect(clientShort!.isClosed).toBe(true)
    expect(await clientLong!.documentSymbols(outsideFile, "export const secret = 1\n")).toHaveLength(1200)
    await LspManager.disposeAll()
  }, 30_000)
})
