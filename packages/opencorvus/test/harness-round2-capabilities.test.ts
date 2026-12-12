import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { DeclarativeHooks } from "../src/hooks"
import { Identifier } from "../src/id/id"
import { MemoryInjection } from "../src/memory/injection"
import { Instance } from "../src/project/instance"
import { ProviderTransform } from "../src/provider/transform"
import { Sandbox } from "../src/sandbox"
import { Session } from "../src/session"
import { SessionContextDiagnostics } from "../src/session/context-diagnostics"
import type { Message } from "../src/session/message"
import { SessionRewind } from "../src/session/rewind"
import { ShellSessionState } from "../src/shell/session-env"
import { Snapshot } from "../src/snapshot"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  DeclarativeHooks.clearCache()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 2: hardening and feature completeness", () => {
  test("B1 hardening: Sandbox defers to active Execution Capsule instead of double-wrapping", () => {
    const wrapped = Sandbox.wrapShellCommand({
      shell: "/bin/bash",
      command: "echo capsule",
      policy: Sandbox.SandboxPolicySchema.parse({ mode: "workspace-write", workspaceRoot: "/work/app" }),
      executionCapsuleActive: true,
    })
    expect(wrapped).toEqual({
      executable: "/bin/bash",
      args: ["-c", "echo capsule"],
      sandboxed: true,
      backend: "execution-capsule",
    })
  })

  test("B2 hardening: DeclarativeHooks dispatches SubagentStop lifecycle event", async () => {
    await using project = await memoryProject("hooks-subagent-stop")
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    const markerFile = path.join(project.path, "subagent-stop-receipt.txt")
    await writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify({
        hooks: {
          SubagentStop: [
            {
              name: "record-subagent-stop",
              command: `${JSON.stringify(process.execPath)} -e "const fs=require('fs'),p=require('path'); const chunks=[]; process.stdin.on('data',c=>chunks.push(c)); process.stdin.on('end',()=>{ const d=JSON.parse(Buffer.concat(chunks).toString()); fs.writeFileSync(p.join(process.env.OPENCORVUS_PROJECT_DIR,'subagent-stop-receipt.txt'), d.event + ':' + d.session_id); });"`,
            },
          ],
        },
      }),
    )
    await DeclarativeHooks.dispatchPluginLifecycle({
      name: "subagent.stop",
      projectDir: project.path,
      trustedProjects: [project.path],
      input: { sessionID: "ses_sub_99" },
      output: {},
    })
    expect(await readFile(markerFile, "utf8")).toBe("SubagentStop:ses_sub_99")
  })

  test("A4: ProviderTransform enables promptCacheKey across openai, opencorvus, and @ai-sdk/azure (including GPT-6.x) unless explicitly disabled", () => {
    const baseModel = {
      id: "gpt-6.2-sol",
      providerID: "opencorvus",
      api: { id: "gpt-6.2-sol", url: "https://api.example.invalid/v1", npm: "@ai-sdk/openai" },
      capabilities: {
        temperature: true,
        reasoning: true,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image: true, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      limit: { context: 256_000, output: 16_000 },
      options: {},
    } as any

    const enabled = ProviderTransform.options({
      model: baseModel,
      sessionID: "ses_cache_1",
      providerOptions: {},
    })
    expect(enabled.promptCacheKey).toBe("ses_cache_1")

    const azureEnabled = ProviderTransform.options({
      model: { ...baseModel, providerID: "azure-prod", api: { ...baseModel.api, npm: "@ai-sdk/azure" } },
      sessionID: "ses_cache_2",
      providerOptions: {},
    })
    expect(azureEnabled.promptCacheKey).toBe("ses_cache_2")

    const optedOut = ProviderTransform.options({
      model: baseModel,
      sessionID: "ses_cache_3",
      providerOptions: { setCacheKey: false },
    })
    expect(optedOut.promptCacheKey).toBeUndefined()
  })

  test("A4: SessionContextDiagnostics computes cache hit rate and top tool output breakdown", () => {
    const messages: Message.WithParts[] = [
      {
        info: {
          id: "msg_u1",
          sessionID: "ses_diag",
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-6.2-sol" },
          time: { created: 1 },
        } as Message.User,
        parts: [{ id: "prt_u1", sessionID: "ses_diag", messageID: "msg_u1", type: "text", text: "Build game" }],
      },
      {
        info: {
          id: "msg_a1",
          sessionID: "ses_diag",
          role: "assistant",
          author: "coding",
          agent: "coding",
          parentID: "msg_u1",
          providerID: "openai",
          modelID: "gpt-6.2-sol",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { total: 1200, input: 200, output: 150, reasoning: 50, cache: { read: 800, write: 0 } },
          time: { created: 2, completed: 3 },
          finish: "stop",
        } as Message.Assistant,
        parts: [
          {
            id: "prt_t1",
            sessionID: "ses_diag",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_1",
            tool: "read_agent_message",
            state: {
              status: "completed",
              input: { sources: [] },
              output: "A".repeat(800),
              title: "Read",
              metadata: {},
              time: { start: 2, end: 3 },
            },
          },
          {
            id: "prt_t2",
            sessionID: "ses_diag",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_2",
            tool: "bash",
            state: {
              status: "completed",
              input: { command: "bun test" },
              output: "B".repeat(200),
              title: "Test",
              metadata: {},
              time: { start: 2, end: 3 },
            },
          },
        ],
      },
    ]

    const report = SessionContextDiagnostics.analyzeMessages("ses_diag", messages)
    expect(report.tokens.totalPromptTokens).toBe(1000)
    expect(report.tokens.cacheHitRatePct).toBe(80)
    expect(report.topToolsByOutputChars[0]).toEqual({
      tool: "read_agent_message",
      calls: 1,
      errors: 0,
      outputChars: 800,
      sharePct: 80,
    })
    const formatted = SessionContextDiagnostics.formatReport(report)
    expect(formatted).toContain("hit_rate=80%")
    expect(formatted).toContain("read_agent_message: 800 chars (80%)")

    const assistant = messages[1]!.info
    if (assistant.role !== "assistant") throw new Error("Expected an assistant step")
    for (const [input, rate] of [[0, "unavailable"], [100, "0%"]] as const) {
      const current = SessionContextDiagnostics.analyzeMessages("ses_diag", [{
        info: {
          ...assistant,
          finish: undefined,
          time: { created: 4 },
          tokens: { input, total: input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [],
      }])
      const text = SessionContextDiagnostics.formatReport(current)
      expect(text).toContain(`cache_write=0, hit_rate=${rate})`)
      expect(text).toContain(`finish=open, prompt=${input}, hit_rate=${rate})`)
    }

    const failed = (id: string, tool: string, kind: string, name: string): Message.ToolPart => ({
      id,
      sessionID: "ses_diag",
      messageID: "msg_a1",
      type: "tool",
      callID: id,
      tool,
      state: {
        status: "error",
        input: {},
        failure: { kind, name, message: "interrupted", originSite: "session.processor", classification: "tool-execution" },
        time: { start: 2, end: 3 },
      },
    })
    const mixed = SessionContextDiagnostics.analyzeMessages("ses_diag", [{
      info: messages[1]!.info,
      parts: [
        failed("prt_stop1", "bash", "MessageAbortedError", "MessageAbortedError"),
        failed("prt_stop2", "bash", "MessageAbortedError", "MessageAbortedError"),
        failed("prt_skip", "bash", "repeated-tool-call-warning", "RepeatedToolCallSoftWarningError"),
        failed("prt_break", "process", "repeated-tool-call-hard-break", "RepeatedToolCallHardBreakerError"),
        failed("prt_interrupt", "process", "process-execution-interrupted", "Error"),
        failed("prt_error", "read", "tool-execution", "FileNotFoundError"),
        {
          id: "prt_mcp",
          sessionID: "ses_diag",
          messageID: "msg_a1",
          type: "tool",
          callID: "call_mcp",
          tool: "mcp",
          state: {
            status: "completed",
            input: {},
            title: "Lookup",
            output: "failed",
            metadata: { mcp_tool_result: { is_error: true } },
            time: { start: 2, end: 3 },
          },
        },
      ],
    }])
    expect(mixed.payloadChars).toMatchObject({ totalToolCalls: 7, failedToolCalls: 4, toolOutputChars: 6 })
    expect(Object.fromEntries(mixed.topToolsByOutputChars.map(({ tool, calls, errors }) => [tool, { calls, errors }]))).toEqual({
      bash: { calls: 3, errors: 0 },
      process: { calls: 2, errors: 2 },
      read: { calls: 1, errors: 1 },
      mcp: { calls: 1, errors: 1 },
    })
  })

  test("B3: ShellSessionState captures safe cwd and non-secret env delta while filtering secrets and stripping markers", async () => {
    await using project = await memoryProject("shell-session-env")
    const subDir = path.join(project.path, "packages", "app")
    await mkdir(subDir, { recursive: true })
    const marker = "testmarker123"
    const stdout = [
      "hello world",
      `___OC_SHELL_STATE_${marker}_START___`,
      `CWD=${subDir}`,
      "APP_ENV=staging",
      "OPENAI_API_KEY=sk-should-never-persist",
      "AUTH_TOKEN=tok-should-never-persist",
      "LD_PRELOAD=/tmp/evil.so",
      `___OC_SHELL_STATE_${marker}_END___`,
    ].join("\n")

    const result = ShellSessionState.extractAndApply({
      sessionID: "ses_shell_1",
      stdout,
      marker,
      baselineEnv: { EXISTING: "1" },
      projectRoot: project.path,
    })

    expect(result.cleanStdout).toBe("hello world")
    expect(result.capturedCwd).toBe(path.resolve(subDir))
    expect(result.envDeltaCount).toBe(1)
    expect(ShellSessionState.getEnv("ses_shell_1")).toEqual({ APP_ENV: "staging" })
    expect(ShellSessionState.resolveCwd("ses_shell_1", project.path)).toBe(path.resolve(subDir))
    ShellSessionState.clear("ses_shell_1")
  })

  test("D1: SessionRewind previews and restores workspace files modified after target message", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises")
    const os = await import("node:os")
    const { execFileSync } = await import("node:child_process")
    const gitRepo = await mkdtemp(path.join(os.tmpdir(), "oc-rewind-test-"))
    try {
      execFileSync("git", ["init"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@opencorvus.invalid"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenCorvus Test"], { cwd: gitRepo, stdio: "ignore" })
      const targetFile = path.join(gitRepo, "notes.txt")
      await writeFile(targetFile, "original-v1\n", "utf8")
      execFileSync("git", ["add", "notes.txt"], { cwd: gitRepo, stdio: "ignore" })
      execFileSync("git", ["commit", "-m", "initial"], { cwd: gitRepo, stdio: "ignore" })
      await Instance.provide({
        directory: gitRepo,
        fn: async () => {
          const baseHash = await Snapshot.trackRequired()

          await writeFile(targetFile, "mutated-v2\n", "utf8")
          const patch = await Snapshot.patch(baseHash)
          expect(patch.files.length).toBeGreaterThan(0)

          const session = await Session.create({ kind: "assistant", title: "Rewind test" })
          const msg1 = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "test" },
            time: { created: 100 },
          })
          const msg2 = await Session.updateMessage({
            id: Identifier.ascending("message"),
            parentID: msg1.id,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            providerID: "test",
            modelID: "test",
            path: { cwd: gitRepo, root: gitRepo },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 200 },
            finish: "stop",
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: msg2.id,
            type: "patch",
            hash: patch.hash,
            files: patch.files,
          })
          await Session.updateMessage({ ...msg2, time: { created: 200, completed: 210 } })

          const plan = await SessionRewind.preview(session.id, msg1.id)
          expect(plan.patchCount).toBe(1)
          expect(plan.affectedFiles).toEqual(patch.files.sort())

          const applied = await SessionRewind.rewindFiles(session.id, msg1.id)
          expect(applied.applied).toBe(true)
          expect(await readFile(targetFile, "utf8")).toBe("original-v1\n")
        },
      })
    } finally {
      await Instance.disposeAll()
      await rm(gitRepo, { recursive: true, force: true })
    }
  })

  test("D2: MemoryInjection loads workspace .opencorvus/MEMORY.md with redaction and 200-line cap", async () => {
    await using project = await memoryProject("workspace-memory-md")
    const ocDir = path.join(project.path, ".opencorvus")
    await mkdir(ocDir, { recursive: true })
    const lines = [
      "# Workspace Lessons",
      "- Always run bun --cwd packages/opencorvus typecheck",
      "- Authorization: Bearer SYNTHETIC_MEMORY_SECRET_12345",
      ...Array.from({ length: 210 }, (_, idx) => `- note-${idx + 1}`),
    ]
    await writeFile(path.join(ocDir, "MEMORY.md"), lines.join("\n"), "utf8")

    const section = await MemoryInjection.readWorkspaceMemoryMarkdown(project.path)
    expect(section).toContain("## Workspace .opencorvus/MEMORY.md")
    expect(section).toContain("Always run bun --cwd packages/opencorvus typecheck")
    expect(section).toContain("Authorization: <redacted>")
    expect(section).toContain("[Truncated to first 200 lines")
  })
})
