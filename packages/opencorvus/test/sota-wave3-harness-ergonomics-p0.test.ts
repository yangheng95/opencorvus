import { ProviderPacket } from "./fixture/provider-packet"
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tool } from "ai"
import z from "zod"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { FileIgnore } from "@/file/ignore"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { Provider as ProviderRuntime } from "@/provider/provider"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { ContextBudget } from "@/session/context-budget"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { GlobTool } from "@/tool/glob"
import { SearchCodeTool } from "@/tool/grep"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SOTA Wave 3 P0 — Harness Ergonomics & Intuitiveness", () => {
  test("P0-1: cross-step advisory lets flaky/polling calls succeed on the 4th attempt and tracks default output & error progress", async () => {
    const target = { providerID: "wave3-p01", modelID: "flaky" }
    const sseChunk = (id: string, delta: unknown, finish: string | null) =>
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created: 1,
        model: target.modelID,
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
      })}\n\n`

    let step = 0
    const requests: ProviderPacket[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        requests.push(ProviderPacket.parse(await request.json()))
        step += 1
        if (step <= 4) {
          return new Response(
            sseChunk(
              `poll-${step}`,
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `health_${step}`,
                    type: "function",
                    function: { name: "check_health", arguments: JSON.stringify({ url: "http://127.0.0.1:8080/health" }) },
                  },
                ],
              },
              null,
            ) +
              sseChunk(`poll-${step}-end`, {}, "tool_calls") +
              "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          )
        }
        return new Response(
          sseChunk("done", { role: "assistant", content: "Health check succeeded on attempt 4." }, null) +
            sseChunk("done-end", {}, "stop") +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })

    try {
      await using project = await memoryProject("wave3-p01-flaky")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            provider: {
              [target.providerID]: {
                name: "Wave3 P0-1",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Flaky",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 8_192 },
                  },
                },
              },
            },
          })
          const model = await ProviderRuntime.getModel(target.providerID, target.modelID)
          const session = await Session.create({ kind: "assistant", title: "Wave3 P0-1 flaky retry" })
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: target,
            time: { created: Date.now() },
          })
          if (user.role !== "user") throw new Error("Expected user message")
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: user.id,
            type: "text",
            text: "Wait until service is healthy.",
          })
          const assistant = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: user.id,
            agent: "chat",
            modelID: target.modelID,
            providerID: target.providerID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.now() },
          })
          if (assistant.role !== "assistant") throw new Error("Expected assistant message")

          let attempts = 0
          const healthTool = tool({
            description: "Poll service health endpoint.",
            inputSchema: z.object({ url: z.string() }),
            execute: async () => {
              attempts += 1
              if (attempts < 4) {
                return { title: "Health", output: "503 starting", metadata: {} }
              }
              return { title: "Health", output: "200 ready", metadata: {} }
            },
          })
          const processor = SessionProcessor.create({
            assistantMessage: assistant,
            sessionID: session.id,
            model,
            abort: AbortSignal.timeout(30_000),
            retainAssistantOnToolContinuation: true,
            retainAssistantForNextProviderStep: () => true,
          })
          const chatAgent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat"))
          let outcome: Awaited<ReturnType<typeof processor.process>> = "continue"
          for (let step = 0; step < 8; step++) {
            const stepMessages = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), model)
            outcome = await processor.process({
              user,
              sessionID: session.id,
              model,
              agentID: "chat",
              agent: chatAgent,
              system: [],
              messages: stepMessages,
              tools: { check_health: healthTool },
              abort: AbortSignal.timeout(30_000),
            })
            if (outcome !== "continue" || processor.message.finish !== "tool-calls") break
          }
          expect(outcome).toBe("continue")
          expect(attempts).toBe(4)
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          expect(persisted.info).toMatchObject({ role: "assistant", finish: "stop" })
          const fourthPart = persisted.parts.find((part) => part.type === "tool" && part.callID === "health_4")
          expect(fourthPart?.type === "tool" && fourthPart.state).toMatchObject({
            status: "completed",
            output: "200 ready",
          })
          // Because attempt 4 transitioned from "503 starting" to "200 ready", the tool receipt passes verbatim.
          const lastToolMsg = (requests.at(-1)?.messages ?? []).findLast((m: { role?: string }) => m.role === "tool")
          expect(lastToolMsg?.content).toBe("200 ready")
        },
      })
    } finally {
      await server.stop(true)
    }

    // Also verify default error-change progress tracking on tools without custom repeatCallPolicy.
    const { evaluateRepeatedToolCall } = SessionProcessor.RepeatedCallTestHooks
    const run = SessionProcessor.createToolLoopState("ses_error_progress")
    const observedActions: string[] = []
    for (let i = 1; i <= 6; i++) {
      const decision = evaluateRepeatedToolCall(run, "custom_mcp_query", { q: "status" }, Date.now(), `s:${i}`)
      const advisory = decision.recordFailure?.(new Error(`Distinct error #${i}`))
      observedActions.push(advisory ? "advisory" : decision.action)
    }
    expect(observedActions).toEqual(["allow", "allow", "allow", "allow", "allow", "allow"])
  }, 30_000)

  test("P0-2: provider-authoritative overflow lets requests over rough estimate reach the Provider when no explicit max_context_tokens cap is set", async () => {
    const target = { providerID: "wave3-p02", modelID: "tight-window" }
    const receivedRequests: unknown[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        receivedRequests.push(await request.json())
        const chunk = (delta: unknown, finish: string | null) =>
          `data: ${JSON.stringify({
            id: "p02-resp",
            object: "chat.completion.chunk",
            created: 1,
            model: target.modelID,
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`
        return new Response(
          chunk({ role: "assistant", content: "Accepted by real provider tokenizer." }, null) +
            chunk({}, "stop") +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })
    try {
      await using project = await memoryProject("wave3-p02-provider-authority")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          // Small catalog context where the default system prompt + tools + Chinese text exceed rough local estimates,
          // yet NO explicit `compaction.max_context_tokens` ceiling is configured.
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            provider: {
              [target.providerID]: {
                name: "Wave3 P0-2",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Tight",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 8_000, output: 8_000 },
                  },
                },
              },
            },
          })
          // 8k context + 8k max output retains 6k usable prompt space instead of collapsing to 0.
          const cap = ContextBudget.capacity({
            config: await Config.get(),
            model: { limit: { context: 8_000, output: 8_000 } } as Provider.Model,
          })
          expect(cap).toEqual({ status: "known", tokens: 6_000, hasExplicitCap: false })

          const session = await Session.create({ kind: "assistant", title: "Wave3 P0-2 passthrough" })
          const reply = await SessionPrompt.prompt({
            sessionID: session.id,
            agent: "chat",
            author: "user",
            model: target,
            parts: [{ type: "text", text: "请确认请求可以直达服务端并由真实分词器裁决。" }],
          })
          expect(receivedRequests).toHaveLength(1)
          expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
          expect(reply.parts.filter((p) => p.type === "text").map((p) => p.text).join("")).toBe(
            "Accepted by real provider tokenizer.",
          )
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 30_000)

  test("P0-3: unified security_preset aligns permission + sandbox axes, Sandbox.describeEnforcement reports honest Windows shell status, and default workspace-write escalation requires approval", async () => {
    // 1. Unified security_preset mapping & Sandbox.describeEnforcement across all three OS backends
    expect(Config.resolveSecurityPreset("read-only")).toEqual({
      permission_mode: "ask",
      sandbox: { mode: "read-only", allow_network: false },
    })
    expect(Config.resolveSecurityPreset("auto")).toEqual({
      permission_mode: "workspace_auto",
      sandbox: { mode: "workspace-write", allow_network: false },
    })
    expect(Config.resolveSecurityPreset("full-access")).toEqual({
      permission_mode: "full_access",
      sandbox: { mode: "full-access", allow_network: true },
    })

    const winBackend = Sandbox.detectBackend({ platform: "win32" })
    const macBackend = Sandbox.detectBackend({ platform: "darwin", existsSync: (p) => p === "/usr/bin/sandbox-exec" })

    const winAutoPolicy = Sandbox.resolvePolicy("/repo/app", {
      securityPreset: "auto",
      env: {},
      backend: winBackend,
    })
    expect(winAutoPolicy).toMatchObject({ mode: "workspace-write", modeSource: "default", allowNetwork: false })
    const winReport = Sandbox.describeEnforcement(winAutoPolicy, winBackend)
    expect(winReport).toMatchObject({
      requestedMode: "workspace-write",
      fileWriteEnforcement: "workspace-write",
      shellFilesystemEnforcement: "unconfined",
      networkEnforcement: "proxy-enforced",
      degradedShellOnHost: true,
    })
    expect(winReport.warning).toContain("bash shell filesystem writes are NOT kernel-isolated")

    const macAutoPolicy = Sandbox.resolvePolicy("/repo/app", {
      securityPreset: "auto",
      env: {},
      backend: macBackend,
    })
    expect(Sandbox.describeEnforcement(macAutoPolicy, macBackend)).toMatchObject({
      fileWriteEnforcement: "workspace-write",
      shellFilesystemEnforcement: "kernel-workspace-write",
      networkEnforcement: "kernel-isolated",
      degradedShellOnHost: false,
    })

    const fullAccessPolicy = Sandbox.resolvePolicy("/repo/app", {
      securityPreset: "full-access",
      env: {},
      backend: macBackend,
    })
    expect(fullAccessPolicy).toMatchObject({ mode: "full-access", modeSource: "explicit", allowNetwork: true })
    expect(Sandbox.describeEnforcement(fullAccessPolicy, macBackend)).toMatchObject({
      fileWriteEnforcement: "unconfined",
      shellFilesystemEnforcement: "unconfined",
      networkEnforcement: "unconfined",
      degradedShellOnHost: false,
    })

    // 2. Config layer merge: security_preset expands effective permission_mode while keeping project file sparse,
    //    and default workspace-write escalation pauses for explicit approval even in full_access mode.
    await using project = await memoryProject("wave3-p03-preset-escalation")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ security_preset: "auto" })
        const autoConfig = await Config.get()
        expect(autoConfig.security_preset).toBe("auto")
        expect(autoConfig.permission_mode).toBe("workspace_auto")

        // Default full_access without explicit sandbox.mode allows escalated commands immediately.
        await Config.updateProjectPatch({ security_preset: null, permission_mode: "full_access" })
        const defaultConfig = await Config.get()
        expect(defaultConfig.permission_mode).toBe("full_access")
        const session = await Session.create({ kind: "assistant", title: "Wave3 P0-3 sandbox escalation" })
        const fullAccessResult = await PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            toolCallID: "call_full_access_escalate",
            providerKind: "builtin",
            providerID: "opencorvus.builtin",
            toolName: "bash",
            args: {
              command: "git status",
              description: "Run escalated git status under full_access",
              sandbox_permissions: "require_escalated",
              justification: "Inspect git index",
            },
          },
          async () => ({ output: "full_access ok" }),
        )
        expect(fullAccessResult).toEqual({ output: "full_access ok" })

        // Explicit workspace-write sandbox pauses for operator approval even when permission_mode is full_access.
        await Config.updateProjectPatch({ sandbox: { mode: "workspace-write" } })
        const order: string[] = []
        let pendingRequestID: string | undefined
        const pendingRun = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            toolCallID: "call_default_escalate",
            providerKind: "builtin",
            providerID: "opencorvus.builtin",
            toolName: "bash",
            args: {
              command: "git status",
              description: "Run escalated git status",
              sandbox_permissions: "require_escalated",
              justification: "Inspect git index outside workspace-write protection",
            },
          },
          async () => {
            order.push("execute")
            return { output: "escalated ok" }
          },
        )
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline) {
          const pending = await PermissionAuthority.list()
          if (pending.length > 0) {
            pendingRequestID = pending[0]!.id
            expect(pending[0]!.mode).toBe("ask")
            order.push("ask")
            break
          }
          await Bun.sleep(20)
        }
        expect(pendingRequestID).toBeDefined()
        order.push("allow_once")
        await PermissionAuthority.reply({
          requestID: pendingRequestID!,
          decision: "allow_once",
          actorID: "operator",
        })
        const result = await pendingRun
        expect(result).toEqual({ output: "escalated ok" })
        expect(order).toEqual(["ask", "allow_once", "execute"])
      },
    })
  }, 30_000)

  test("P0-4: ambient glob and search_code exclude .opencorvus/.r and .opencorvus-worktrees while explicit paths remain searchable", async () => {
    expect(FileIgnore.shouldExcludeInternalRuntimePaths("/repo/app")).toBe(true)
    expect(FileIgnore.shouldExcludeInternalRuntimePaths("/repo/app/.opencorvus/.r/tasks/t1")).toBe(false)
    expect(FileIgnore.shouldExcludeInternalRuntimePaths("/repo/app/.opencorvus-worktrees/w1")).toBe(false)
    expect(FileIgnore.shouldExcludeInternalRuntimePaths("/repo/app", [".opencorvus/.r/**/*.md"])).toBe(false)

    await using project = await memoryProject("wave3-p04-runtime-ignore")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await fs.writeFile(path.join(project.path, ".gitattributes"), "* text=auto\n")
        await fs.writeFile(path.join(project.path, ".gitignore"), "node_modules/\n")
        await fs.mkdir(path.join(project.path, "src"), { recursive: true })
        await fs.mkdir(path.join(project.path, ".opencorvus", ".r", "tasks", "task_1"), { recursive: true })
        await fs.mkdir(path.join(project.path, ".opencorvus-worktrees", "wt_1"), { recursive: true })
        await fs.writeFile(path.join(project.path, "src", "app.ts"), "export const SENTINEL_WAVE3 = 'visible'\n")
        await fs.writeFile(
          path.join(project.path, ".opencorvus", ".r", "tasks", "task_1", "state.txt"),
          "SENTINEL_WAVE3 internal runtime state\n",
        )
        await fs.writeFile(
          path.join(project.path, ".opencorvus-worktrees", "wt_1", "copy.ts"),
          "export const SENTINEL_WAVE3 = 'worktree'\n",
        )
        await fs.writeFile(
          path.join(project.path, ".opencorvus-meta.json"),
          JSON.stringify({ marker: "SENTINEL_WAVE3" }),
        )

        const session = await Session.create({ kind: "assistant", title: "Wave3 P0-4 search ignore" })
        const makeCtx = (callID: string): Tool.Context => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID,
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: {
            kind: "conversation",
            sessionID: session.id,
            projectID: Instance.project.id,
            directory: project.path,
          },
          executionSurface: Tool.executionSurface(["glob", "search_code"], []),
        })

        const globTool = await GlobTool.init()
        const ambientGlob = await globTool.execute({ pattern: "**/*" }, makeCtx("glob_ambient"))
        const relativePaths = ambientGlob.output
          .trim()
          .split("\n")
          .map((line) => path.relative(project.path, line).replace(/\\/g, "/"))
          .sort()
        expect(relativePaths).toEqual([
          ".gitattributes",
          ".gitignore",
          ".opencorvus-test-project-identity",
          "src/app.ts",
        ])

        const grepTool = await SearchCodeTool.init()
        const ambientGrep = await grepTool.execute({ pattern: "SENTINEL_WAVE3" }, makeCtx("grep_ambient"))
        expect(ambientGrep.metadata.matches).toBe(1)
        expect(ambientGrep.output).toContain("app.ts")

        // Explicitly targeting `.opencorvus/.r/tasks/task_1` remains searchable for task-directed reads.
        const explicitGrep = await grepTool.execute(
          { pattern: "SENTINEL_WAVE3", path: path.join(project.path, ".opencorvus", ".r", "tasks", "task_1") },
          makeCtx("grep_explicit"),
        )
        expect(explicitGrep.metadata.matches).toBe(1)
        expect(explicitGrep.output).toContain("state.txt")
      },
    })
  }, 30_000)
})
