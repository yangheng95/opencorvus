import { conversationAuthority } from "./fixture/conversation-authority"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { tool, type Tool as AITool } from "ai"
import z from "zod"
import { Config } from "@/config/config"
import { DeclarativeHooks } from "@/hooks"
import { Identifier } from "@/id/id"
import { Plugin } from "@/plugin"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { AgentLoop, type TurnCycleAdapter } from "@/runtime/agent-loop"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { LLM } from "@/session/llm"
import type { Message } from "@/session/message"
import { SessionPrompt } from "@/session/prompt"
import { SessionWakeHub } from "@/session/wake-hub"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { AttachmentStore } from "@/storage/attachment-store"
import { BashTool } from "@/tool/bash"
import { finalizeStandardToolResult, triggerToolBeforeHook } from "@/tool/dispatcher"
import {
  bindToolDecisionDeclaration,
  bindToolExecutionMode,
  bindToolRepeatCallPolicy,
  copyToolCoordinationBindings,
  ToolTurnExecutionConflictError,
  ToolTurnExecutionCoordinator,
  toolDecisionDeclarationOf,
  toolExecutionModeOf,
  toolRepeatCallPolicyOf,
} from "@/tool/execution-mode"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { mockPreparedStream } from "./fixture/mock-prepared-stream"

afterEach(async () => {
  DeclarativeHooks.clearCache()
  await PersistentShellRegistry.disposeAll("test cleanup")
  await resetMemoryDatabase()
})

function makeModel(overrides?: Partial<ProviderType.Model>): ProviderType.Model {
  return {
    id: "gpt-test",
    providerID: "openai",
    name: "GPT Test",
    api: { id: "gpt-test", url: "https://api.openai.com/v1", npm: "@ai-sdk/openai" },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, output: 8_192 },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
    ...overrides,
  } as ProviderType.Model
}

describe("Harness Convergence & Subtraction Refactor Contracts", () => {
  test("Pillar 1: TurnCycleAdapter executes multi-step cycles cleanly without throwing stubs and SessionWakeHub coalesces multi-source wakes", async () => {
    const userMsg: Message.WithParts = {
      info: {
        id: "msg_u_cycle",
        sessionID: "ses_cycle_clean",
        role: "user",
        author: "user",
        agent: "coding",
        model: { providerID: "openai", modelID: "gpt-test" },
        time: { created: Date.now() },
      } as Message.User,
      parts: [],
    }
    const executedSteps: number[] = []
    const adapter: TurnCycleAdapter<{ settledSteps: number }> = {
      async beforeStep({ step }) {
        if (step >= 2) {
          return { kind: "break", result: { settledSteps: step } }
        }
        return {
          kind: "execute",
          msgs: [userMsg],
          lastUser: userMsg.info as Message.User,
          lastFinished: undefined,
          acceptedInputMessageIDs: [userMsg.info.id],
        }
      },
      async executeStep(stepInput) {
        executedSteps.push(stepInput.step)
        return "continue"
      },
    }

    const cycle = await AgentLoop.runTurnCycle({
      sessionID: "ses_cycle_clean",
      abort: new AbortController().signal,
      adapter,
    })
    expect(executedSteps).toEqual([1, 2])
    expect(cycle).toEqual({ steps: 2, outcome: "stop", result: { settledSteps: 2 } })

    // Verify SessionWakeHub waitUntil + edge-latched createSignalWaiter
    await using project = await memoryProject("wake-hub-contract")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "WakeHub test" })
        const seenSources: string[] = []
        let ready = false

        const waiting = SessionWakeHub.waitUntil({
          sessionID: session.id,
          sources: ["event_log", "inbox"],
          isReady(notification) {
            if (notification) seenSources.push(notification.source)
            return ready
          },
        })

        // Emit a real SessionEventLog append after subscribing and flip ready
        ready = true
        SessionEventLog.append({
          sessionID: session.id,
          kind: "user_input",
          refID: Identifier.ascending("message"),
          payload: { agent: "coding" },
        })
        await waiting
        expect(seenSources).toEqual(["event_log"])

        // Edge-latched waiter retains wakes that arrive before waitNext() is awaited
        const waiter = SessionWakeHub.createSignalWaiter({
          sessionID: session.id,
          sources: ["event_log"],
          fallbackIntervalMs: 5_000,
        })
        try {
          SessionEventLog.append({
            sessionID: session.id,
            kind: "assistant_turn",
            refID: Identifier.ascending("message"),
            payload: { finish: "stop" },
          })
          const startedAt = Date.now()
          await waiter.waitNext()
          expect(Date.now() - startedAt).toBeLessThan(500)
        } finally {
          waiter.dispose()
        }
      },
    })
  }, 30_000)

  test("Pillar 2: ToolDispatcher materializes inline attachments once, ToolTurnExecutionCoordinator honors declarative allowMultipleSameCommand, and LLM.resolveTools enforces wildcard switches", async () => {
    await using project = await memoryProject("tool-dispatcher-and-coordinator")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const host = await Plugin.extensionHost()
        const hookTrace: string[] = []
        await host.register({
          id: "test:dispatcher-hooks",
          kind: "js-plugin",
          register(ctx) {
            ctx.registerHook("tool.execute.before", (_event, _input, output: any) => {
              hookTrace.push("before")
              output.args = { ...output.args, tagged: true }
            })
            ctx.registerHook("tool.execute.after", (_event, _input, output: any) => {
              hookTrace.push("after")
              output.metadata = { ...(output.metadata ?? {}), observedByHook: true }
            })
          },
        })

        const effectiveArgs = await triggerToolBeforeHook({
          tool: "demo_tool",
          sessionID: "ses_disp_1",
          callID: "call_disp_1",
          args: { query: "abc" },
        })
        expect(effectiveArgs).toEqual({ query: "abc", tagged: true })

        const writeSpy = spyOn(AttachmentStore, "write")
        try {
          const payloadBytes = Buffer.from("hello-inline-attachment", "utf8")
          const dataUrl = `data:text/plain;base64,${payloadBytes.toString("base64")}`
          const finalized = await finalizeStandardToolResult({
            projectID: Instance.project.id,
            sessionID: "ses_disp_1",
            messageID: "msg_disp_1",
            tool: "demo_tool",
            callID: "call_disp_1",
            args: effectiveArgs,
            rawResult: {
              title: "Demo",
              output: `inline=${dataUrl}`,
              metadata: { source: "demo" },
              attachments: [{ type: "file", mime: "text/plain", filename: "note.txt", url: dataUrl }],
            },
            runAfterHook: true,
          })

          expect(hookTrace).toEqual(["before", "after"])
          // Identical inline payload in output + attachment is content-addressed in one pass (1 write)
          expect(writeSpy).toHaveBeenCalledTimes(1)
          expect(finalized.metadata).toMatchObject({ source: "demo", observedByHook: true })
          const attachments = finalized.attachments as Array<Record<string, unknown>>
          expect(attachments).toHaveLength(1)
          expect(attachments[0]).toMatchObject({
            sessionID: "ses_disp_1",
            messageID: "msg_disp_1",
            mime: "text/plain",
          })
          expect(String(attachments[0]!.url)).toStartWith(`/attachment/${Instance.project.id}/`)
        } finally {
          writeSpy.mockRestore()
        }

        // Single-WeakMap ToolCoordinationMeta atomic copy
        const baseObj = { id: "custom_fanout" }
        bindToolExecutionMode(baseObj, "serialized")
        bindToolDecisionDeclaration(baseObj, {
          command: "custom_fanout",
          allowMultipleSameCommand: true,
          commits: () => true,
        })
        bindToolRepeatCallPolicy(baseObj, () => ({ softThreshold: 5, hardThreshold: 10 }))
        const copiedObj = copyToolCoordinationBindings(baseObj, { id: "custom_fanout_wrapped" })
        expect(toolExecutionModeOf(copiedObj)).toBe("serialized")
        expect(toolDecisionDeclarationOf(copiedObj)?.allowMultipleSameCommand).toBe(true)
        expect(
          toolRepeatCallPolicyOf(copiedObj, { sessionID: "s", toolName: "custom_fanout", args: {} }),
        ).toEqual({ softThreshold: 5, hardThreshold: 10 })

        // Declarative fan-out works for ANY command name without hardcoded domain strings
        const coordinator = new ToolTurnExecutionCoordinator()
        const fan1 = await coordinator.run("ordinary", async () => "ok-1", {
          command: "custom_fanout",
          commits: true,
          allowMultipleSameCommand: true,
        })
        const fan2 = await coordinator.run("ordinary", async () => "ok-2", {
          command: "custom_fanout",
          commits: true,
          allowMultipleSameCommand: true,
        })
        expect([fan1, fan2]).toEqual(["ok-1", "ok-2"])
        expect(coordinator.committedDecision).toBe("custom_fanout")
        await expect(
          coordinator.run("ordinary", async () => "mixed", {
            command: "other_decision",
            commits: true,
          }),
        ).rejects.toBeInstanceOf(ToolTurnExecutionConflictError)

        // LLM.resolveTools honors wildcard `"*": false` switches and preserves insertion order
        const makeDummyTool = (name: string): AITool =>
          tool({
            description: name,
            inputSchema: z.object({}),
          })
        const toolTable: Record<string, AITool> = {
          read: makeDummyTool("read"),
          glob: makeDummyTool("glob"),
          bash: makeDummyTool("bash"),
          write: makeDummyTool("write"),
        }
        const filtered = await LLM.resolveTools({
          tools: toolTable,
          agent: { permission: [{ permission: "edit", pattern: "*", action: "deny" }] } as never,
          user: {
            tools: { "*": false, read: true, write: true },
          } as Message.User,
        })
        // Wildcard `"*": false` blocks `glob` & `bash`; `edit` deny covers `write` via CapabilityRules -> only `read` survives
        expect(Object.keys(filtered)).toEqual(["read"])
      },
    })
  }, 30_000)

  test("Pillar 3: BashTool reuses persistent shell_id without sandbox proxy re-allocation or stateless cwd leakage, and executes real PTY via bash-pty", async () => {
    await using project = await memoryProject("bash-single-track-persistent-shell")
    const subDir = path.join(project.path, "nested-dir")
    await mkdir(subDir, { recursive: true })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Bash single-track test" })
        const initialized = await BashTool.init()
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          callID: Identifier.ascending("part"),
          abort: new AbortController().signal,
          messages: [],
          metadata: () => {},
          ask: async () => {},
          executionAuthority: await conversationAuthority(session.id),
          extra: {},
        } as unknown as Tool.Context

        const wrapSpy = spyOn(Sandbox, "wrapShellCommand")
        try {
          // 1. Spawn persistent shell_id and `cd nested-dir` + export variable
          const first = await initialized.execute(
            {
              command: `cd nested-dir && export PERSIST_TOKEN=live_123 && pwd`,
              description: "cd into nested-dir inside persistent shell",
              shell_id: "work",
            },
            ctx,
          )
          expect(first.metadata.exit).toBe(0)
          expect(first.metadata.shell_id).toBe("work")
          const wrapsAfterSpawn = wrapSpy.mock.calls.length

          // 2. Reuse the same persistent shell_id: state persists AND zero extra Sandbox.wrapShellCommand calls occur
          const second = await initialized.execute(
            {
              command: `printf '%s|%s' "$(basename "$PWD")" "$PERSIST_TOKEN"`,
              description: "verify persistent shell state on reuse",
              shell_id: "work",
            },
            ctx,
          )
          expect(second.metadata.exit).toBe(0)
          expect(second.output).toContain("nested-dir|live_123")
          expect(wrapSpy.mock.calls.length).toBe(wrapsAfterSpawn)

          // 3. Subsequent stateless bash call runs in clean project root (zero cross-call cwd pollution)
          const stateless = await initialized.execute(
            {
              command: `printf '%s|%s' "$(basename "$PWD")" "\${PERSIST_TOKEN:-CLEAN}"`,
              description: "verify stateless bash stays rooted in workspace",
            },
            ctx,
          )
          expect(stateless.metadata.exit).toBe(0)
          expect(stateless.output).toContain(`${path.basename(project.path)}|CLEAN`)

          // 4. Extracted PTY driver executes real `tty: true` command cleanly
          const ptyRes = await initialized.execute(
            {
              command: `printf 'PTY_DRIVER_OK'`,
              description: "verify extracted bash-pty execution",
              tty: true,
            },
            ctx,
          )
          expect(ptyRes.metadata.tty).toBe(true)
          expect(ptyRes.metadata.exit).toBe(0)
          expect(ptyRes.output).toContain("PTY_DRIVER_OK")
        } finally {
          wrapSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("Pillar 4: Per-message prompt input.tools preserves existing session.permission deny boundaries", async () => {
    await using project = await memoryProject("session-permission-orthogonal")
    const testModel = makeModel()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({
          kind: "assistant",
          title: "Read-only permission guard",
          permission: [
            { permission: "bash", pattern: "*", action: "deny" },
            { permission: "edit", pattern: "*", action: "deny" },
          ],
        })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const observedToolNames: string[][] = []
        const streamSpy = mockPreparedStream(async (request) => {
          observedToolNames.push(Object.keys(request.tools))
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "t1" }
              yield { type: "text-delta", id: "t1", text: "Done." }
              yield { type: "text-end", id: "t1" }
              const usage = { inputTokens: 10, outputTokens: 4, totalTokens: 14 }
              yield { type: "finish-step", finishReason: "stop", usage }
              yield { type: "finish", finishReason: "stop", totalUsage: usage }
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })
        try {
          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            tools: { read: true, bash: true },
            parts: [{ type: "text", text: "Read only check" }],
          })
          // Durable session.permission stays intact despite per-message `tools`
          const reloaded = await Session.get(session.id)
          expect(reloaded.permission).toEqual([
            { permission: "bash", pattern: "*", action: "deny" },
            { permission: "edit", pattern: "*", action: "deny" },
          ])
          // Effective tool surface keeps `read` while honoring session-level deny on `bash`/`edit`/`write`
          expect(observedToolNames).toHaveLength(1)
          expect(observedToolNames[0]).toContain("read")
          expect(observedToolNames[0]!.filter((name) => name === "bash" || name === "edit" || name === "write")).toEqual(
            [],
          )
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("Pillar 5: ExtensionHost mounts real builtin service handles & studio:* subsystems, and SessionHarnessDriver converges interrupt/clearInbox & side-chat fork", async () => {
    await using project = await memoryProject("extension-host-and-harness-port")
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const host = await Plugin.extensionHost()
        expect(host.profile.id).toBe("studio-full")

        // Real builtin services (callable methods, not `{ enabled: true }` stubs)
        const harnessSvc = host.getService<{ open: (id: string) => Promise<unknown> }>("builtin:harness-protocol")
        const mcpSvc = host.getService<{
          status: () => Promise<unknown>
          observedCatalogSnapshot: () => Promise<unknown>
        }>("builtin:mcp-connector")
        const skillSvc = host.getService<{ all: () => Promise<unknown>; get: (name: string) => Promise<unknown> }>(
          "builtin:skill-source",
        )
        expect(typeof harnessSvc?.open).toBe("function")
        expect(typeof mcpSvc?.status).toBe("function")
        expect(typeof mcpSvc?.observedCatalogSnapshot).toBe("function")
        expect(typeof skillSvc?.all).toBe("function")
        expect(typeof skillSvc?.get).toBe("function")

        // Studio subsystems are first-class ExtensionHost extensions under studio-full
        expect(host.hasExtension("studio:file-watcher")).toBe(true)
        expect(host.hasExtension("studio:vcs")).toBe(true)
        expect(host.hasExtension("studio:project-gc")).toBe(true)
        expect(host.hasExtension("studio:worktree-gc")).toBe(true)
        expect(host.hasExtension("studio:schedulers")).toBe(true)
        expect(host.hasExtension("studio:continuous-goals")).toBe(true)
        expect(host.hasExtension("studio:memory-organizer")).toBe(true)

        // SessionHarnessDriver converges interrupt(clearInbox) & fork(purpose: "side-chat")
        const session = await Session.create({ kind: "assistant", title: "Driver convergence test" })
        const port = SessionHarnessDriver.open(session.id)

        const steer = await port.submit({
          type: "steer",
          submissionID: "sub_conv_steer_1",
          text: "Queued follow-up",
          lane: "next_turn",
        })
        expect(steer.opType).toBe("steer")
        expect(SessionInbox.view(session.id).nextTurn).toHaveLength(1)

        const interrupted = await port.submit({
          type: "interrupt",
          submissionID: "sub_conv_abort_1",
          clearInbox: true,
          surface: "session",
        })
        expect(interrupted.opType).toBe("interrupt")
        expect(interrupted.detail).toMatchObject({ aborted: true })
        expect(SessionInbox.view(session.id).nextTurn).toEqual([])

        const sideChat = await port.submit({
          type: "fork",
          submissionID: "sub_conv_side_1",
          purpose: "side-chat",
        })
        expect(sideChat.opType).toBe("fork")
        const forkedInfo = sideChat.detail?.session as Session.Info | undefined
        expect(forkedInfo?.id).toBe(sideChat.detail?.forkedSessionID as string)
        expect(forkedInfo?.metadata?.sideChat).toMatchObject({ sourceSessionID: session.id })
      },
    })
  }, 30_000)
})
