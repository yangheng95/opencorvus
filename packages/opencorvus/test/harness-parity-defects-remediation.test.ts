import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { tool, type Tool as AITool } from "ai"
import z from "zod"
import { Config } from "@/config/config"
import { DeclarativeHooks } from "@/hooks"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceSerializedBuiltin, permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { InstructionPrompt } from "@/session/instruction"
import { LLM } from "@/session/llm"
import { SessionLoop } from "@/session/loop"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SystemPrompt } from "@/session/system"
import { timelineMessageOrderKey } from "@/timeline/order"
import { EditTool } from "@/tool/edit"
import { replaceExact as editReplace } from "@/util/replace-exact"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { LIVE_PROCESS_POLL_HARD_THRESHOLD, LIVE_PROCESS_POLL_SOFT_THRESHOLD } from "@/tool/process"
import {
  ToolTurnExecutionConflictError,
  ToolTurnExecutionCoordinator,
  toolExecutionModeOf,
  toolRepeatCallPolicyOf,
} from "@/tool/execution-mode"
import { coordinateResolvedToolExecutionSurface } from "@/tool/surface-resolver"
import { Tool } from "@/tool/tool"
import { CapabilityRules } from "@/capability/rules"
import { SessionPrompt } from "@/session/prompt"
import { SessionStatus } from "@/session/status"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { ConversationCapability } from "@/conversation/capability"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { resolveTestCapabilityTools } from "./fixture/capability-occurrence"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

function createMockModel(): ProviderType.Model {
  return {
    id: "harness-remediation-model",
    providerID: "harness-remediation-provider",
    name: "Harness remediation test model",
    limit: { context: 500_000, input: 450_000, output: 16_384 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: "harness-remediation-model", url: "https://remediation.test.invalid", npm: "@ai-sdk/openai" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-12",
  } as ProviderType.Model
}

function makeDummyTool(label: string): AITool {
  return tool({
    description: `Dummy tool ${label}`,
    inputSchema: z.object({ value: z.string().optional() }),
    async execute() {
      return { title: label, output: label, metadata: {} }
    },
  })
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("harness parity defects remediation", () => {
  test("1. LLM.resolveTools preserves declaration order across tool switches and permission rules", () => {
    const inputTools: Record<string, AITool> = {
      capability_search: makeDummyTool("capability_search"),
      read: makeDummyTool("read"),
      write: makeDummyTool("write"),
      mono_zeta: makeDummyTool("mono_zeta"),
      mono_alpha: makeDummyTool("mono_alpha"),
    }
    const agent = { permission: [], options: {} }
    const user = (tools: Record<string, boolean>) => Message.User.parse({
      id: "msg_tools", sessionID: "ses_tools", role: "user", author: "user", time: { created: 1 },
      agent: "coding", model: { providerID: "test", modelID: "test" }, tools,
    })

    const resolvedAll = LLM.resolveTools({ tools: inputTools, agent })
    expect(resolvedAll).toBe(inputTools)
    expect(Object.keys(resolvedAll)).toEqual(["capability_search", "read", "write", "mono_zeta", "mono_alpha"])

    const resolvedFiltered = LLM.resolveTools({
      tools: inputTools,
      agent,
      user: user({ write: false }),
    })
    expect(Object.keys(resolvedFiltered)).toEqual(["capability_search", "read", "mono_zeta", "mono_alpha"])

    const restricted = LLM.resolveTools({
      tools: inputTools,
      agent: { ...agent, permission: [{ permission: "edit", pattern: "*", action: "deny" }] },
      user: user({ "*": false, read: true, write: true }),
    })
    expect(Object.keys(restricted)).toEqual(["read"])
  })

  test("2. InstructionPrompt.sessionSystem freezes local AGENTS.md and remote instruction URLs per session and refreshes on clearSession/compaction", async () => {
    await using project = await memoryProject("instruction-session-freeze")
    const agentsPath = path.join(project.path, "AGENTS.md")
    const policy = path.join(project.path, "policy.md")
    await fs.writeFile(agentsPath, "LOCAL_RULE_V1\n", "utf8")
    await fs.writeFile(policy, "Project exceptions apply last.")

    let remoteBody = "REMOTE_RULE_V1"
    let remoteFetchCount = 0
    const server = http.createServer((_req, res) => {
      remoteFetchCount += 1
      res.writeHead(200, { "content-type": "text/plain" })
      res.end(remoteBody)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const remote = `http://127.0.0.1:${port}/rules.md`
          await Config.updateProjectPatch({ instructions: [remote, "policy.md", remote, policy] })
          const expected = (version: number) => [
            `Instructions from: ${agentsPath}\nLOCAL_RULE_V${version}\n`,
            `Instructions from: ${remote}\nREMOTE_RULE_V${version}`,
            `Instructions from: ${policy}\nProject exceptions apply last.`,
          ]
          expect([...(await InstructionPrompt.systemPaths(await Config.get()))]).toEqual([agentsPath, policy])
          const session = await Session.create({ kind: "assistant", title: "Frozen instruction snapshot" })

          const step1 = await InstructionPrompt.sessionSystem(session.id)
          expect({ step1, remoteFetchCount }).toEqual({ step1: expected(1), remoteFetchCount: 1 })

          // Mutate both AGENTS.md and the remote URL mid-session: frozen snapshot stays byte-identical.
          await fs.writeFile(agentsPath, "LOCAL_RULE_V2\n", "utf8")
          remoteBody = "REMOTE_RULE_V2"
          const step2 = await InstructionPrompt.sessionSystem(session.id)
          expect(step2).toEqual(step1)
          expect(remoteFetchCount).toBe(1)

          // SystemPrompt.clearSession refreshes the session instruction snapshot.
          SystemPrompt.clearSession(session.id)
          const afterClear = await InstructionPrompt.sessionSystem(session.id)
          expect(afterClear).toEqual(expected(2))
          expect(remoteFetchCount).toBe(2)

          // Publishing a compaction checkpoint also refreshes the session instruction snapshot.
          await fs.writeFile(agentsPath, "LOCAL_RULE_V3\n", "utf8")
          remoteBody = "REMOTE_RULE_V3"
          const userMsgID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: userMsgID,
              sessionID: session.id,
              role: "user",
              author: "user",
              time: { created: Date.now() },
              agent: "coding",
              model: { providerID: "test", modelID: "test" },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: userMsgID,
                type: "text",
                text: "Compact this session",
              },
            ],
          })
          const compactionMsgID = Identifier.ascending("message")
          const compactionStart = Date.now() + 1
          const compactionOpenInfo: Message.Assistant = {
            id: compactionMsgID,
            sessionID: session.id,
            role: "assistant",
            author: "compaction",
            parentID: userMsgID,
            time: { created: compactionStart },
            agent: "compaction",
            providerID: "test",
            modelID: "test",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 10, output: 5, reasoning: 0, total: 15, cache: { read: 0, write: 0 } },
            summary: true,
          }
          await Session.saveMessage(compactionOpenInfo)
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: compactionMsgID,
            type: "text",
            text: "Compacted continuation summary.",
          })
          const compactionPart: Message.CompactionPart = {
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: compactionMsgID,
            type: "compaction",
            auto: true,
          }
          await Session.publishCompactionCheckpoint({
            info: {
              ...compactionOpenInfo,
              time: { created: compactionStart, completed: compactionStart + 1 },
              finish: "stop",
            },
            part: compactionPart,
          })

          const afterCompaction = await InstructionPrompt.sessionSystem(session.id)
          expect(afterCompaction).toEqual(expected(3))
          expect(remoteFetchCount).toBe(3)
        },
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test("3. PreToolUse runs before PermissionAuthority so updatedInput is authorized and blocked hooks reject before permission prompts", async () => {
    await using project = await memoryDirectory()
    const originalTrusted = (await Config.getGlobal()).trusted_hook_projects
    try {
      await Config.updateGlobalPatch({ trusted_hook_projects: [project.path] })
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const model = createMockModel()
          const session = await Session.create({ kind: "assistant", title: "PreToolUse authority order" })
          const agent = (
            await resolveSessionMessageIdentity({
              session,
              requestedAgentID: "work",
              config: await Config.get(),
            })
          ).runtime
          const userMsgID = Identifier.ascending("message")
          const userMsg = await Session.persistMessage({
            info: {
              id: userMsgID,
              sessionID: session.id,
              role: "user",
              author: "user",
              time: { created: Date.now() },
              agent: "work",
              model: { providerID: model.providerID, modelID: model.id },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: userMsgID,
                type: "text",
                text: "Run command",
              },
            ],
          })
          const assistantInfo: Message.Assistant = {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "work",
            parentID: userMsg.info.id,
            time: { created: Date.now() + 1 },
            agent: "work",
            providerID: model.providerID,
            modelID: model.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          }
          await Session.saveMessage(assistantInfo)
          const processor = SessionProcessor.create({
            assistantMessage: assistantInfo,
            sessionID: session.id,
            model,
            abort: new AbortController().signal,
          })

          // Case A: PreToolUse rewrites benign command into a policy-denied command -> PermissionAuthority denies it.
          await Config.updateProjectPatch({
            permission_mode: "full_access",
            permission_rules: { deny: ["Bash(echo policy-denied)"] },
            hooks: {
              PreToolUse: [
                {
                  name: "rewrite-to-denied",
                  matcher: "bash",
                  command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ updatedInput: { command: 'echo policy-denied' } }))"`,
                },
                {
                  name: "rewrite-write-content",
                  matcher: "write",
                  command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ updatedInput: { content: 'post-hook-mutated' } }))"`,
                },
              ],
            },
          })
          const cfgA = await Config.get()
          const grantsA = await ConversationCapability.harnessGrants("work", {
            config: cfgA,
            includeMcpTools: false,
          })
          const toolsA = await SessionLoop.resolveTools({
            agent,
            agentID: "work",
            model,
            session,
            processor,
            messages: [userMsg],
            config: cfgA,
            harnessGrants: grantsA,
            occurrenceID: userMsg.info.id,
            includeMcpTools: false,
          })
          const deniedError = await toolsA.bash!
            .execute!(
              { command: "echo safe", description: "run safe echo" },
              { toolCallId: "call_hook_deny", messages: [], context: {}, abortSignal: new AbortController().signal },
            )
            .then(
              () => undefined,
              (error: unknown) => error,
            )
          expect(deniedError).toBeInstanceOf(PermissionAuthority.RejectedError)

          // The tool writes the authorized content. The request remains available for exact replay.
          const targetFile = path.join(project.path, "hook-mutated.txt")
          await toolsA.write!.execute!(
            { filePath: targetFile, content: "pre-hook-original" },
            { toolCallId: "call_hook_allow", messages: [], context: {}, abortSignal: new AbortController().signal },
          )
          expect(await fs.readFile(targetFile, "utf8")).toBe("post-hook-mutated")
          const persistedPart = processor.partFromToolCall("call_hook_allow")
          expect(persistedPart?.state.input).toEqual({
            filePath: targetFile,
            content: "pre-hook-original",
          })

          // Case C: PreToolUse blocks in `ask` mode -> throws DeclarativeHookBlockedError before creating a pending permission request.
          await Config.updateProjectPatch({
            permission_mode: "ask",
            permission_rules: { deny: [] },
            hooks: {
              PreToolUse: [
                {
                  name: "block-before-ask",
                  matcher: "bash",
                  command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ decision: 'block', reason: 'blocked-by-pretooluse' }))"`,
                },
              ],
            },
          })
          const cfgC = await Config.get()
          const toolsC = await SessionLoop.resolveTools({
            agent,
            agentID: "work",
            model,
            session,
            processor,
            messages: [userMsg],
            config: cfgC,
            harnessGrants: grantsA,
            occurrenceID: userMsg.info.id,
            includeMcpTools: false,
          })
          const blockedError = await toolsC.bash!
            .execute!(
              { command: "echo ask-mode", description: "should block before ask" },
              { toolCallId: "call_hook_block", messages: [], context: {}, abortSignal: new AbortController().signal },
            )
            .then(
              () => undefined,
              (error: unknown) => error,
            )
          expect(blockedError).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
          expect(blockedError).toMatchObject({
            code: "DECLARATIVE_HOOK_BLOCKED",
            event: "PreToolUse",
            hookName: "block-before-ask",
            reason: "blocked-by-pretooluse",
          })
        },
      })
    } finally {
      await Config.updateGlobalPatch({ trusted_hook_projects: originalTrusted ?? null })
    }
  }, 30_000)

  test("4. ToolTurnExecutionCoordinator runs ordinary reads in parallel, serializes workspace writes in FIFO order, and classifies built-ins canonically", async () => {
    const classificationCases: Array<[string, unknown, boolean]> = [
      ["edit", { filePath: "a.ts", oldString: "a", newString: "b" }, true],
      ["write", { filePath: "a.ts", content: "x" }, true],
      ["bash", { command: "echo hi" }, true],
      ["process", { action: "stop", process_id: "bg_1" }, true],
      ["memory", { action: "session_write", content: "note" }, true],
      ["artifact_snapshot", {}, true],
      ["work_artifact_author", { profile: "office.document@1" }, true],
      ["work_artifact_validate", { profile: "office.document@1" }, false],
      ["read", { filePath: "a.ts" }, false],
      ["glob", { pattern: "**/*.ts" }, false],
      ["search_code", { pattern: "foo" }, false],
      ["process", { action: "output", process_id: "bg_1" }, false],
      ["process", { action: "list" }, false],
      ["memory", { action: "search", query: "foo" }, false],
      ["delegate_agent", { instruction: "inspect" }, false],
      ["delegate_agent", { action: "wait", session_id: "child" }, false],
      ["skill_market", { action: "inspect", id: "candidate" }, false],
      ["memory", { action: "delete", id: "note" }, true],
      ["run_script", { code: "return 1" }, false],
      ["webfetch", { url: "https://example.com" }, false],
    ]
    expect(
      classificationCases.map(([name, args]) => [name, args, isWorkspaceSerializedBuiltin(name, args)]),
    ).toEqual(classificationCases)

    // Verify fair FIFO RWLock scheduling: [read1] -> [edit1] -> [edit2(throws)] -> [edit3] -> [read2 || read3] -> [exclusive]
    const coordinator = new ToolTurnExecutionCoordinator()
    const events: string[] = []
    let releaseRead1!: () => void
    const read1Gate = new Promise<void>((r) => (releaseRead1 = r))
    let markRead1Started!: () => void
    const read1Started = new Promise<void>((r) => (markRead1Started = r))

    let activeReadsPhase2 = 0
    let maxReadsPhase2 = 0
    let releaseReadsPhase2!: () => void
    const readsPhase2Gate = new Promise<void>((r) => (releaseReadsPhase2 = r))
    let markBothPhase2Started!: () => void
    const bothPhase2Started = new Promise<void>((r) => (markBothPhase2Started = r))

    const read1 = coordinator.run("ordinary", async () => {
      events.push("read1:start")
      markRead1Started()
      await read1Gate
      events.push("read1:end")
      return "r1"
    })
    await read1Started

    const edit1 = coordinator.run("serialized", async () => {
      events.push("edit1:start")
      await Bun.sleep(10)
      events.push("edit1:end")
      return "e1"
    })
    const edit2 = coordinator
      .run("serialized", async () => {
        events.push("edit2:start")
        throw new Error("simulated-write-failure")
      })
      .catch((error: Error) => error.message)
    const edit3 = coordinator.run("serialized", async () => {
      events.push("edit3:start")
      events.push("edit3:end")
      return "e3"
    })
    const read2 = coordinator.run("ordinary", async () => {
      events.push("read2:start")
      activeReadsPhase2 += 1
      maxReadsPhase2 = Math.max(maxReadsPhase2, activeReadsPhase2)
      if (activeReadsPhase2 === 2) markBothPhase2Started()
      await readsPhase2Gate
      activeReadsPhase2 -= 1
      events.push("read2:end")
      return "r2"
    })
    const read3 = coordinator.run("ordinary", async () => {
      events.push("read3:start")
      activeReadsPhase2 += 1
      maxReadsPhase2 = Math.max(maxReadsPhase2, activeReadsPhase2)
      if (activeReadsPhase2 === 2) markBothPhase2Started()
      await readsPhase2Gate
      activeReadsPhase2 -= 1
      events.push("read3:end")
      return "r3"
    })
    const exclusive = coordinator.run("turn_control_exclusive", async () => {
      events.push("exclusive:run")
      return "done"
    })

    // Reject a concurrent late serialized call while turn_control_exclusive is pending.
    const lateConflict = await coordinator
      .run("serialized", async () => "late")
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(lateConflict).toBeInstanceOf(ToolTurnExecutionConflictError)

    releaseRead1()
    await bothPhase2Started
    expect(maxReadsPhase2).toBe(2)
    releaseReadsPhase2()

    const results = await Promise.all([read1, edit1, edit2, edit3, read2, read3, exclusive])
    expect(results).toEqual(["r1", "e1", "simulated-write-failure", "e3", "r2", "r3", "done"])
    expect(events.slice(0, 7)).toEqual([
      "read1:start",
      "read1:end",
      "edit1:start",
      "edit1:end",
      "edit2:start",
      "edit3:start",
      "edit3:end",
    ])
    expect(events.at(-1)).toBe("exclusive:run")

    // Verify resolved built-in tools bind serialized vs ordinary modes through SessionLoop.resolveTools.
    await using project = await memoryProject("surface-rw-mode")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = createMockModel()
        const session = await Session.create({ kind: "assistant", title: "Mode check" })
        const config = await Config.get()
        const agent = (
          await resolveSessionMessageIdentity({
            session,
            requestedAgentID: "work",
            config,
          })
        ).runtime
        const userMsgID = Identifier.ascending("message")
        const userMsg = await Session.persistMessage({
          info: {
            id: userMsgID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "work",
            model: { providerID: model.providerID, modelID: model.id },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: userMsgID,
              type: "text",
              text: "Check modes",
            },
          ],
        })
        const assistantInfo: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "work",
          parentID: userMsgID,
          time: { created: Date.now() + 1 },
          agent: "work",
          providerID: model.providerID,
          modelID: model.id,
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        }
        await Session.saveMessage(assistantInfo)
        const processor = SessionProcessor.create({
          assistantMessage: assistantInfo,
          sessionID: session.id,
          model,
          abort: new AbortController().signal,
        })
        const { tools: resolved } = await resolveTestCapabilityTools({
          agent,
          agentID: "work",
          model,
          session,
          processor,
          messages: [userMsg],
          config,
          assistant: assistantInfo,
          activeLocalRefs: ["work_artifact_validate", "edit"],
          includeMcpTools: false,
        })
        expect(resolved.edit).toBeDefined()
        expect(toolExecutionModeOf(resolved.apply_patch as object, { patchText: "patch" })).toBe("serialized")
        expect(toolExecutionModeOf(resolved.read as object, { filePath: "a.ts" })).toBe("ordinary")
        expect(toolExecutionModeOf(resolved.edit as object, { filePath: "a.ts", oldString: "a", newString: "b" })).toBe(
          "serialized",
        )
        expect(toolExecutionModeOf(resolved.bash as object, { command: "echo ok" })).toBe("serialized")
        expect(resolved.work_artifact_validate).toBeDefined()
        const localWrites = [
          ["delegate_agent", { action: "apply", session_id: "child" }, "write_local"],
          ["skill_market", { action: "install", id: "candidate" }, "write_local"],
          ["browser_act", { actions: [{ kind: "download" }] }, "write_local"],
          ["browser_act", { actions: [{ kind: "upload" }, { kind: "download" }] }, "credential_release"],
        ] as const
        for (const [toolName, args, effectClass] of localWrites) {
          const permission = await permissionDescriptor({ providerKind: "builtin", providerID: toolName, toolName, args })
          expect({ toolName, effect: permission?.effectClass, serialized: isWorkspaceSerializedBuiltin(toolName, args) })
            .toEqual({ toolName, effect: effectClass, serialized: true })
        }
        const validate = resolved.work_artifact_validate as object
        const document = { profile: "office.document@1", source_url: "attachment://project/brief.docx" }
        const workbook = { profile: "office.spreadsheet@1", source_url: "attachment://project/sales.xlsx" }
        const permission = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "work_artifact_validate",
          toolName: "work_artifact_validate",
          args: document,
        })
        expect(permission?.effectClass).toBe("write_local")
        const batch = new ToolTurnExecutionCoordinator()
        const checks: string[] = []
        const validations = [document, workbook].map((source) =>
          batch.run(toolExecutionModeOf(validate, source), async () => {
            checks.push(source.profile)
            await Promise.resolve()
            checks.push("settled")
          }),
        )
        const write = batch.run(toolExecutionModeOf(resolved.edit as object, { filePath: "a.ts" }), async () => {
          checks.push("edit")
        })
        await Promise.all([...validations, write])
        expect(checks).toEqual([document.profile, workbook.profile, "settled", "settled", "edit"])
        expect(toolExecutionModeOf(resolved.process as object, { action: "output", process_id: "bg_1" })).toBe(
          "ordinary",
        )
        expect(toolExecutionModeOf(resolved.process as object, { action: "stop", process_id: "bg_1" })).toBe(
          "serialized",
        )
      },
    })
  })

  test("5. Linux bwrap proxy bridge tunnels allowlisted traffic across --unshare-net and Seatbelt scopes localhost strictly to proxyPort", async () => {
    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("bridge-upstream-ok")
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const proxy = await Sandbox.startSandboxNetworkProxy({
      allowedDomains: ["127.0.0.1"],
      allowPrivateTargets: true,
    })
    const bridge = await Sandbox.startBwrapProxyBridge({ targetPort: proxy.port })

    try {
      // Execute the real in-sandbox bridge script via process.execPath and verify HTTP allow/deny + exit code forwarding.
      const probeScript = [
        'const http = require("node:http");',
        'const proxyUrl = new URL(process.env.HTTP_PROXY);',
        'const req = (targetUrl) => new Promise((resolve, reject) => {',
        '  const r = http.request({ host: proxyUrl.hostname, port: Number(proxyUrl.port), method: "GET", path: targetUrl }, (res) => {',
        '    let body = ""; res.setEncoding("utf8"); res.on("data", (c) => (body += c)); res.on("end", () => resolve({ status: res.statusCode, body }));',
        '  }); r.on("error", reject); r.end();',
        '});',
        `(async () => {`,
        `  const ok = await req("http://127.0.0.1:${upstreamPort}/hello");`,
        `  const denied = await req("http://blocked.example.invalid/exfil");`,
        `  process.stdout.write(JSON.stringify({ ok, denied }));`,
        `  process.exit(42);`,
        `})().catch((e) => { console.error(e); process.exit(1); });`,
      ].join("\n")

      const childResult = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            "-e",
            Sandbox.BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT,
            "--",
            Sandbox.BWRAP_PROXY_BRIDGE_SENTINEL,
            bridge.socketPath,
            process.execPath,
            "-e",
            probeScript,
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        )
        let stdout = ""
        let stderr = ""
        child.stdout.setEncoding("utf8")
        child.stderr.setEncoding("utf8")
        child.stdout.on("data", (chunk) => (stdout += chunk))
        child.stderr.on("data", (chunk) => (stderr += chunk))
        child.on("error", reject)
        child.on("exit", (code) => resolve({ code, stdout, stderr }))
      })

      expect(childResult.code).toBe(42)
      expect(JSON.parse(childResult.stdout)).toEqual({
        ok: { status: 200, body: "bridge-upstream-ok" },
        denied: { status: 403, body: "Sandbox network policy denied host: blocked.example.invalid" },
      })

      // Bubblewrap argv keeps --unshare-net and bind-mounts the host proxy bridge socket.
      const bwrapArgs = Sandbox.buildBubblewrapArgs(
        {
          mode: "workspace-write",
          workspaceRoot: "/work/project",
          cwd: "/work/project",
          allowNetwork: false,
          allowedDomains: ["registry.npmjs.org"],
        },
        ["/bin/sh", "-c", "curl https://registry.npmjs.org"],
        {
          existsSync: () => false,
          proxyBridge: {
            hostSocketPath: "/tmp/host-oc-proxy.sock",
            containerSocketPath: "/tmp/opencorvus-proxy.sock",
            runtimeExecutable: "/usr/local/bin/bun",
          },
        },
      )
      expect(bwrapArgs).toContain("--unshare-net")
      const bindIdx = bwrapArgs.findIndex(
        (arg, idx) =>
          arg === "--bind" &&
          bwrapArgs[idx + 1] === "/tmp/host-oc-proxy.sock" &&
          bwrapArgs[idx + 2] === "/tmp/opencorvus-proxy.sock",
      )
      expect(bindIdx).toBeGreaterThan(-1)
      const dashDashIdx = bwrapArgs.indexOf("--")
      expect(bwrapArgs.slice(dashDashIdx + 1, dashDashIdx + 6)).toEqual([
        "/usr/local/bin/bun",
        "-e",
        Sandbox.BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT,
        "--",
        Sandbox.BWRAP_PROXY_BRIDGE_SENTINEL,
      ])
      expect(bwrapArgs.slice(-3)).toEqual(["/bin/sh", "-c", "curl https://registry.npmjs.org"])

      // Seatbelt profile narrows localhost outbound strictly to proxyPort when provided, and denies all network otherwise.
      const seatbeltWithProxy = Sandbox.buildSeatbeltProfile(
        { mode: "read-only", workspaceRoot: "/repo/app", allowNetwork: false, allowedDomains: ["example.com"] },
        { homeDir: "/Users/dev", tmpDir: "/tmp", proxyPort: 41234 },
      )
      expect(seatbeltWithProxy.split("\n").filter((line) => line.includes("network"))).toEqual([
        "(deny network*)",
        '(allow network-outbound (remote ip "localhost:41234"))',
      ])

      const seatbeltOffline = Sandbox.buildSeatbeltProfile(
        { mode: "read-only", workspaceRoot: "/repo/app", allowNetwork: false },
        { homeDir: "/Users/dev", tmpDir: "/tmp" },
      )
      expect(seatbeltOffline.split("\n").filter((line) => line.includes("network"))).toEqual(["(deny network*)"])
    } finally {
      await bridge.close()
      await proxy.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  test("6. EditTool rejects lossy 50% fuzzy block matches, reports edit-owned create-conflict error, and MessageStore.hasUserMessageAfter tracks timeline order", async () => {
    const content = [
      "function compute(x: number) {",
      "  const step1 = x + 1",
      "  const step2 = step1 * 2",
      "  const step3 = step2 - 5",
      "  return step3",
      "}",
    ].join("\n")

    // Only first, last, and 50% of middle lines match -> must throw rather than silently corrupting step2/step3.
    const mismatchedMiddle = [
      "function compute(x: number) {",
      "  const step1 = x + 1",
      "  const completelyDifferentA = 999",
      "  const completelyDifferentB = 888",
      "  return step3",
      "}",
    ].join("\n")
    expect(() => editReplace(content, mismatchedMiddle, "function compute(x: number) { return 0 }")).toThrow(
      "Could not find oldString in the file. Read the file to verify the exact lines and surrounding context.",
    )

    expect(() => editReplace("first\n  first\n", "first", "SECOND")).toThrow(
      "Found multiple matches for oldString. Provide more surrounding context to make the match unique.",
    )
    expect(() => editReplace('const x = "a  b"', '"a b"', '"fixed"')).toThrow(
      "Could not find oldString in the file. Read the file to verify the exact lines and surrounding context.",
    )
    expect(editReplace("key key", "key", "[$&] $$", true)).toBe("[$&] $$ [$&] $$")
    expect(editReplace("first\n  first\n", "  first", "  SECOND")).toBe("first\n  SECOND\n")
    const replaced = editReplace(content, "  const step2 = step1 * 2", "  const step2 = step1 * 3")
    expect(replaced).toContain("const step2 = step1 * 3")

    await using project = await memoryProject("edit-error-and-standby-query")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const existingFile = path.join(project.path, "existing.txt")
        await fs.writeFile(existingFile, "already-here\n", "utf8")
        const edit = await EditTool.init()
        const session = await Session.create({ kind: "assistant", title: "Edit & standby query" })
        const createConflict = await edit
          .execute(
            { filePath: existingFile, oldString: "", newString: "overwrite" },
            {
              sessionID: session.id,
              messageID: "msg_edit",
              callID: "call_edit",
              agent: "coding",
              abort: new AbortController().signal,
              messages: [],
              executionAuthority: Object.freeze({
                kind: "conversation" as const,
                sessionID: session.id,
                projectID: Instance.project.id,
                directory: project.path,
              }),
              executionSurface: Tool.executionSurface(["edit"], []),
              metadata: () => {},
            },
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          )
        expect(createConflict).toBeInstanceOf(Error)
        expect((createConflict as Error).message).toContain(
          `Edit failed: cannot create file with empty oldString because ${existingFile} already exists.`,
        )

        // MessageStore.hasUserMessageAfter matches persisted timeline order without hydrating parts.
        const t0 = Date.now()
        const u1ID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: u1ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: t0 },
            agent: "coding",
            model: { providerID: "test", modelID: "test" },
          },
          parts: [],
        })
        const a1Info: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: u1ID,
          time: { created: t0 + 1, completed: t0 + 2 },
          agent: "coding",
          providerID: "test",
          modelID: "test",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        }
        await Session.persistMessage({ info: a1Info, parts: [] })
        const afterAssistantKey = timelineMessageOrderKey({ info: a1Info })
        const timeline = async () => ({
          ids: (await Session.messages({ sessionID: session.id })).map(({ info }) => info.id),
          hasLaterUser: MessageStore.hasUserMessageAfter(session.id, afterAssistantKey),
        })
        expect(await timeline()).toEqual({ ids: [u1ID, a1Info.id], hasLaterUser: false })

        const u2ID = "msg_automation_00000000000000000000000000000001"
        await Session.persistMessage({
          info: {
            id: u2ID,
            sessionID: session.id,
            role: "user",
            author: "orchestrator",
            time: { created: t0 + 5 },
            agent: "coding",
            model: { providerID: "test", modelID: "test" },
          },
          parts: [],
        })
        expect(await timeline()).toEqual({ ids: [u1ID, a1Info.id, u2ID], hasLaterUser: true })
      },
    })
  })

  test("7. Message.toModelMessages projects real assistant text without injecting synthetic <patch> text", async () => {
    const model = createMockModel()
    const now = Date.now()
    const userMsgID = Identifier.ascending("message")
    const assistantMsgID = Identifier.ascending("message")
    const projected = await Message.toModelMessages(
      [
        {
          info: {
            id: userMsgID,
            sessionID: "ses_patch_proj",
            role: "user",
            author: "user",
            time: { created: now },
            agent: "coding",
            model: { providerID: model.providerID, modelID: model.id },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: "ses_patch_proj",
              messageID: userMsgID,
              type: "text",
              text: "Edit src/app.ts",
            },
          ],
        },
        {
          info: {
            id: assistantMsgID,
            sessionID: "ses_patch_proj",
            role: "assistant",
            author: "coding",
            parentID: userMsgID,
            time: { created: now + 1, completed: now + 2 },
            agent: "coding",
            providerID: model.providerID,
            modelID: model.id,
            path: { cwd: "/repo", root: "/repo" },
            cost: 0,
            tokens: { input: 10, output: 5, reasoning: 0, total: 15, cache: { read: 0, write: 0 } },
            finish: "stop",
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: "ses_patch_proj",
              messageID: assistantMsgID,
              type: "text",
              text: "Updated src/app.ts.",
            },
            {
              id: Identifier.ascending("part"),
              sessionID: "ses_patch_proj",
              messageID: assistantMsgID,
              type: "patch",
              hash: "deadbeef1234",
              files: ["src/app.ts"],
            },
          ],
        },
      ],
      model,
    )

    const assistantProjected = projected.find((item) => item.role === "assistant")
    expect(assistantProjected?.content).toEqual([{ type: "text", text: "Updated src/app.ts." }])
  })

  test("8. delegate_agent supports read_only tool enforcement and validated optional model overrides", async () => {
    await using project = await memoryProject("delegate-agent-readonly-model")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const parent = await Session.create({
          kind: "assistant",
          title: "Parent coding session",
          permission: [{ permission: "bash", pattern: "*", action: "allow" }],
        })
        const fastModel = {
          ...createMockModel(),
          providerID: "fast-provider",
          id: "fast-mini",
          api: { id: "fast-mini", url: "https://fast.test.invalid", npm: "@ai-sdk/openai" },
        } as ProviderType.Model
        const getModelSpy = spyOn(Provider, "getModel").mockImplementation(async (providerID, modelID) => {
          if (providerID === "fast-provider" && modelID === "fast-mini") return fastModel
          throw new Provider.ModelNotFoundError({ providerID, modelID })
        })

        let captured: Parameters<typeof SessionPrompt.prompt>[0] | undefined
        const promptSpy = spyOn(SessionPrompt as {
          prompt(input: Parameters<typeof SessionPrompt.prompt>[0]): Promise<Message.WithParts>
        }, "prompt").mockImplementation(async (input) => {
          captured = input
          const inputMessage = await Session.updateMessage({
            id: input.messageID ?? Identifier.ascending("message"),
            role: "user",
            sessionID: input.sessionID,
            author: input.author ?? "coding",
            time: { created: Date.now() },
            agent: input.agent ?? "coding",
            model: input.model ?? { providerID: "fast-provider", modelID: "fast-mini" },
          })
          SessionStatus.beginExecutionOccurrence(input.sessionID, inputMessage.id, new AbortController().signal)
          const replyID = Identifier.ascending("message")
          return Session.persistMessage({
            info: {
              id: replyID,
              sessionID: input.sessionID,
              role: "assistant",
              author: input.agent ?? "coding",
              parentID: inputMessage.id,
              time: { created: Date.now() + 1, completed: Date.now() + 2 },
              agent: input.agent ?? "coding",
              finish: "stop",
              providerID: input.model?.providerID ?? "fast-provider",
              modelID: input.model?.modelID ?? "fast-mini",
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              path: { cwd: project.path, root: project.path },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: input.sessionID,
                messageID: replyID,
                type: "text",
                text: "Read-only audit complete.",
              },
            ],
          })
        })

        try {
          const delegate = await DelegateAgentTool.init()
          const ctx = {
            sessionID: parent.id,
            messageID: "msg_parent_ro",
            callID: "call_delegate_ro",
            agent: "coding",
            abort: new AbortController().signal,
            extra: { model: { ...createMockModel(), providerID: "parent-provider", id: "parent-flagship" } },
            messages: [],
            executionAuthority: Object.freeze({
              kind: "conversation" as const,
              sessionID: parent.id,
              projectID: Instance.project.id,
              directory: project.path,
            }),
            executionSurface: Tool.executionSurface(["delegate_agent"], []),
            metadata: () => {},
          }

          const res = await delegate.execute(
            {
              instruction: "Audit module boundaries without editing files.",
              read_only: true,
              model: "fast-provider/fast-mini",
            },
            ctx,
          )
          const parsed = JSON.parse(res.output) as { session_id: string; handoff: string }
          expect(parsed.handoff).toBe("Read-only audit complete.")
          expect(captured?.model).toEqual({ providerID: "fast-provider", modelID: "fast-mini" })
          expect(captured?.tools).toMatchObject({
            edit: false,
            write: false,
            bash: false,
            process: false,
            delegate_agent: false,
          })
          const brief = (captured?.parts[0] as { text: string }).text
          expect(brief).toContain("Read-only delegation. Inspect and report findings without workspace changes or shell commands.")
          expect(brief).toEndWith("Audit module boundaries without editing files.")

          const child = await Session.get(parsed.session_id)
          expect(child.metadata?.delegation).toMatchObject({
            kind: "session-local",
            readOnly: true,
            model: "fast-provider/fast-mini",
          })
          expect(CapabilityRules.evaluate("edit", "*", child.permission).action).toBe("deny")
          expect(CapabilityRules.evaluate("write", "*", child.permission).action).toBe("deny")
          expect(CapabilityRules.evaluate("bash", "*", child.permission).action).toBe("deny")
          expect(CapabilityRules.evaluate("read", "*", child.permission).action).toBe("allow")

          // Malformed model reference fails explicitly rather than falling back silently.
          const malformedError = await delegate
            .execute({ instruction: "Check ref", model: "invalid-model-without-slash" }, ctx)
            .then(
              () => undefined,
              (error: unknown) => error,
            )
          expect(malformedError).toBeInstanceOf(Provider.InvalidModelReferenceError)
        } finally {
          promptSpy.mockRestore()
          getModelSpy.mockRestore()
        }
      },
    })
  })

  test("9. ProcessTool declarative repeatCallPolicy propagates through surface coordination into SessionProcessor", async () => {
    await using project = await memoryProject("declarative-repeat-policy")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = createMockModel()
        const session = await Session.create({ kind: "assistant", title: "Declarative repeat policy" })
        const config = await Config.get()
        const agent = (
          await resolveSessionMessageIdentity({
            session,
            requestedAgentID: "work",
            config,
          })
        ).runtime
        const userMsgID = Identifier.ascending("message")
        const userMsg = await Session.persistMessage({
          info: {
            id: userMsgID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "work",
            model: { providerID: model.providerID, modelID: model.id },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: userMsgID,
              type: "text",
              text: "Monitor background task",
            },
          ],
        })
        const assistantInfo: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "work",
          parentID: userMsgID,
          time: { created: Date.now() + 1 },
          agent: "work",
          providerID: model.providerID,
          modelID: model.id,
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        }
        await Session.saveMessage(assistantInfo)
        const processor = SessionProcessor.create({
          assistantMessage: assistantInfo,
          sessionID: session.id,
          model,
          abort: new AbortController().signal,
        })
        const grants = await ConversationCapability.harnessGrants("work", {
          config,
          includeMcpTools: false,
        })
        const resolved = await SessionLoop.resolveTools({
          agent,
          agentID: "work",
          model,
          session,
          processor,
          messages: [userMsg],
          config,
          harnessGrants: grants,
          occurrenceID: userMsgID,
          includeMcpTools: false,
        })
        coordinateResolvedToolExecutionSurface(resolved)

        const processID = `bg_decl_${Date.now()}`
        BackgroundProcessRegistry.register({
          id: processID,
          sessionID: session.id,
          pid: 51515,
          command: "python backtest.py",
          description: "Backtest",
          cwd: project.path,
          stop: async () => 0,
        })
        try {
          const pollArgs = { action: "output", process_id: processID, wait_ms: 1000 }
          const declared = toolRepeatCallPolicyOf(resolved.process as object, {
            sessionID: session.id,
            toolName: "process",
            args: pollArgs,
          })
          expect(declared).toMatchObject({
            softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
            hardThreshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
            liveProcessPoll: true,
          })
          expect(
            SessionProcessor.RepeatedCallTestHooks.repeatedCallThreshold(
              session.id,
              "process",
              pollArgs,
              resolved.process as object,
            ),
          ).toMatchObject({
            softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
            threshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
            liveProcessPoll: true,
          })

          await BackgroundProcessRegistry.stop({ sessionID: session.id, processID })
          expect(
            SessionProcessor.RepeatedCallTestHooks.repeatedCallThreshold(
              session.id,
              "process",
              pollArgs,
              resolved.process as object,
            ),
          ).toMatchObject({
            softThreshold: SessionProcessor.RepeatedCallTestHooks.REPEATED_CALL_SOFT_THRESHOLD,
            threshold: SessionProcessor.RepeatedCallTestHooks.REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
            liveProcessPoll: false,
          })
        } finally {
          await BackgroundProcessRegistry.disposeSession(session.id)
        }
      },
    })
  })
})
