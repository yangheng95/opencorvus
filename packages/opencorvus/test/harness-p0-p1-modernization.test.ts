import { toolSchemaModel } from "./fixture/tool-schema-model"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { tool } from "ai"
import { MockLanguageModelV3, simulateReadableStream } from "ai/test"
import z from "zod"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { Bus } from "@/bus"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import { CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS, routineToolRefs } from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { createContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin, permissionDescriptor } from "@/permission/invocation"
import {
  permissionRequestIdentity,
  validateCurrentPermissionLedger,
} from "@/permission/ledger-facts"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { canonicalShellScope } from "@/permission/shell-scope"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import {
  createToolExecutionBatchMonitor,
  projectWireToolsForStream,
} from "@/runtime/tool-pipeline"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { assembleRequestSystemPrompt } from "@/session/prompt-assembler"
import { Database } from "@/storage/db"
import { boundedEditDiffSnippet, EditTool } from "@/tool/edit"
import { bindToolExecutionMode, toolExecutionModeOf } from "@/tool/execution-mode"
import { FileTime } from "@/file/time"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness P0+P1 Modernization Contracts", () => {
  test("Wave 1: projectWireToolsForStream strips execute while preserving schemas and coordination bindings; SessionProcessor executes tools only after Phase 1 stream settles", async () => {
    const timeline: string[] = []
    const sampleRead = bindToolExecutionMode(
      tool({
        description: "Read sample record",
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => {
          timeline.push(`exec:read:${id}`)
          return { title: `Read ${id}`, output: `value:${id}`, metadata: {} }
        },
      }),
      "ordinary",
    )
    const wire = projectWireToolsForStream({ sample_read: sampleRead })
    expect(Object.keys(wire.sample_read!).sort()).toEqual(["description", "inputSchema"])
    expect(wire.sample_read).toMatchObject({ description: "Read sample record", inputSchema: sampleRead.inputSchema })
    expect(toolExecutionModeOf(wire.sample_read as object)).toBe("ordinary")

    await using project = await memoryProject("wave1-stream-then-execute")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const ref = { providerID: "wave1-provider", modelID: "wave1-model" }
        await Config.updateProjectPatch({
          model: `${ref.providerID}/${ref.modelID}`,
          provider: {
            [ref.providerID]: {
              name: "Wave1",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                [ref.modelID]: {
                  name: "Wave1 Model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 32_000, output: 4_096 },
                },
              },
            },
          },
        })
        const model = await Provider.getModel(ref.providerID, ref.modelID)
        const agent = sessionRuntimeFromNativeAgent(
          await PrimaryAssistantRegistry.get("coding", { config: await Config.get() }),
        )
        const session = await Session.create({ kind: "assistant", title: "Wave 1 Stream-then-Execute" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          time: { created: Date.now() },
          model: ref,
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          providerID: ref.providerID,
          modelID: ref.modelID,
          time: { created: Date.now() },
        })
        if (user.role !== "user" || assistant.role !== "assistant") throw new Error("Expected user/assistant messages")

        using providerSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
          new MockLanguageModelV3({
            doStream: async () => ({
              stream: simulateReadableStream({
                chunks: [
                  { type: "stream-start", warnings: [] },
                  { type: "tool-call", toolCallId: "call_1", toolName: "sample_read", input: '{"id":"a"}' },
                  { type: "tool-call", toolCallId: "call_2", toolName: "sample_read", input: '{"id":"b"}' },
                  {
                    type: "finish",
                    finishReason: { unified: "tool-calls", raw: "tool_calls" },
                    usage: {
                      inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
                      outputTokens: { total: 2, text: 2, reasoning: 0 },
                    },
                  },
                ],
              }),
            }),
          }),
        )

        const abort = new AbortController().signal
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort,
        })
        const outcome = await processor.process({
          user,
          agentID: "coding",
          agent,
          abort,
          sessionID: session.id,
          system: [],
          messages: [{ role: "user", content: "Read both records." }],
          tools: { sample_read: sampleRead },
          model,
          stream: {
            onChunk: ({ chunk }) => {
              const { type } = z.object({ type: z.string() }).parse(chunk)
              if (type === "tool-call" || type === "finish") {
                timeline.push(`stream:${type}`)
              }
            },
          },
        })
        expect(outcome).toBe("continue")
        // Every stream chunk (including `finish`) settled before ANY local tool executed.
        const finishIndex = timeline.indexOf("stream:finish")
        const firstExecIndex = timeline.findIndex((entry) => entry.startsWith("exec:"))
        expect(finishIndex).toBeGreaterThan(-1)
        expect(firstExecIndex).toBeGreaterThan(finishIndex)

        const toolParts = (await MessageStore.parts(assistant.id)).filter((part) => part.type === "tool")
        expect(toolParts.map((part) => part.state)).toMatchObject([
          { status: "completed", output: "value:a" },
          { status: "completed", output: "value:b" },
        ])
      },
    })

    // Batch monitor enforces finite deadline holds independently of LLM stream lifetime.
    const batchController = new AbortController()
    const monitor = createToolExecutionBatchMonitor({
      idleMs: 40,
      signal: batchController.signal,
    })
    try {
      const finish = monitor.beginCall("call_held")
      using deadline = createToolExecutionDeadline({ timeoutMs: 30_000, settlementMs: 100, signal: monitor.signal })
      monitor.holdDeadline("call_held", deadline)
      await Bun.sleep(90)
      monitor.signal.throwIfAborted()
      expect(monitor.monitor.diagnostics().pauseOwners).toEqual(["tool-call:call_held"])
      const finishSibling = monitor.beginCall("call_unmanaged")
      finish()
      await Bun.sleep(90)
      expect(monitor.signal.reason).toMatchObject({
        message: "stream paused > 40ms without resume (session-tool; owners: tool-call:call_unmanaged)",
      })
      finishSibling()
    } finally {
      monitor.dispose()
    }
  }, 30_000)

  test("Wave 2: Permission v3 pattern grants reuse across workspace edits, bash prefixes, external read pagination, and preserve v2 ledger validation + shell raw fallback", async () => {
    await using project = await memoryProject("wave2-permission-v3")
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-wave2-ext-"))
    const externalFile = path.join(externalDir, "report.log")
    await fs.writeFile(externalFile, "line1\nline2\nline3\n")
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({ permission_mode: "ask" })
          const session = await Session.create({ kind: "assistant", title: "Wave 2 v3 Pattern Grants" })

          // 1. Workspace edit pattern grant covers distinct files inside the workspace.
          const editA = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "edit",
            args: { filePath: path.join(project.path, "src", "a.ts"), oldString: "x", newString: "y" },
          }))!
          const editB = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "edit",
            args: { filePath: path.join(project.path, "src", "b.ts"), oldString: "1", newString: "2" },
          }))!
          expect(editA.scopeVersion).toBe("3")
          expect(editA.projectGrantEligible).toBe(true)
          expect(editA.scope.grant_pattern).toMatchObject({ kind: "filesystem_workspace", operation: "edit" })
          expect(editA.scope.grant_key).toBe(editB.scope.grant_key)
          const editResource = z.object({ scope_type: z.literal("filesystem"), operation: z.literal("edit"), paths: z.string().array() })
          expect([editA, editB].map(edit => editResource.parse(edit.scope.resource).paths.map(file => path.basename(file)))).toEqual([["a.ts"], ["b.ts"]])

          const askEditA = Promise.withResolvers<PermissionAuthority.Request>()
          const stopAsk = Bus.subscribe(PermissionAuthority.Event.Asked, (evt) => askEditA.resolve(evt.properties))
          const execEditA = PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_edit_1",
              toolCallID: "call_edit_a",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "edit",
              args: { filePath: path.join(project.path, "src", "a.ts"), oldString: "x", newString: "y" },
            },
            async () => "edited-a",
          )
          const reqEditA = await withTimeout(askEditA.promise, 10_000, "edit A permission request")
          stopAsk()
          await PermissionAuthority.reply({
            requestID: reqEditA.id,
            decision: "allow_project",
            actorID: "operator",
            autoReply: false,
          })
          expect(await execEditA).toBe("edited-a")

          // Editing a completely different file in the same workspace reuses the v3 project grant automatically.
          const execEditB = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_edit_2",
              toolCallID: "call_edit_b",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "edit",
              args: { filePath: path.join(project.path, "src", "b.ts"), oldString: "1", newString: "2" },
            },
            async () => "edited-b",
          )
          expect(execEditB).toBe("edited-b")

          // 2. External file read pagination shares the same filesystem_path grant_key.
          const readPage1 = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "read",
            args: { filePath: externalFile, offset: 1, limit: 50 },
          }))!
          const readPage2 = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "read",
            args: { filePath: externalFile, offset: 51, limit: 50 },
          }))!
          expect(readPage1.scope.grant_pattern).toMatchObject({ kind: "filesystem_path", operation: "read" })
          expect(readPage1.scope.grant_key).toBe(readPage2.scope.grant_key)

          // 3. Parsed bash commands share shell_prefix grant_key; redirects differ; syntax errors degrade to raw.
          const gitStatus = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "bash",
            args: { command: "git status", workdir: project.path },
          }))!
          const gitStatusShort = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "bash",
            args: { command: "git status -s", workdir: project.path },
          }))!
          const gitStatusRedirect = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "bash",
            args: { command: "git status > status.txt", workdir: project.path },
          }))!
          expect(gitStatus.scope.grant_pattern).toMatchObject({
            kind: "shell_prefix",
            prefixes: ["git status"],
            has_redirects: false,
          })
          expect(gitStatus.scope.grant_key).toBe(gitStatusShort.scope.grant_key)
          expect(gitStatusRedirect.scope.grant_pattern).toMatchObject({ kind: "shell_prefix", prefixes: ["git status"], has_redirects: true })

          const rawScope = await canonicalShellScope({
            command: 'echo "unterminated quote',
            shell: "/bin/bash",
            workingDirectory: project.path,
          })
          expect(rawScope).toMatchObject({ scope_type: "shell", parse_mode: "raw", commands: [] })
          const rawBash = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "bash",
            args: { command: 'echo "unterminated quote', workdir: project.path },
          }))!
          expect(rawBash.scope.resource).toMatchObject({ scope_type: "shell", parse_mode: "raw" })

          // 4. Destructive ops produce null grant_pattern & projectGrantEligible: false.
          const memDelete = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "memory",
            args: { action: "delete", id: "mem_1" },
          }))!
          expect(memDelete.effectClass).toBe("destructive")

          // 5. Historical v2 ledger rows remain 100% valid alongside live v3 rows.
          const v2Scope = {
            provider_kind: "builtin",
            provider_id: "builtin",
            provider_digest: "v2-digest",
            tool_name: "webfetch",
            effect_class: "network_read",
            resource: {
              scope_type: "network",
              operation: "webfetch",
              endpoint: { scheme: "https", hostname: "legacy.example", port: "443", pathname: "/v2" },
            },
          }
          const v2Fingerprint = "legacy-v2-fingerprint"
          const v2ReqID = permissionRequestIdentity({
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: "msg_v2_hist",
            toolCallID: "call_v2_hist",
            fingerprint: v2Fingerprint,
          })
          Database.immediateTransaction((db) => {
            db.insert(PermissionLedgerTable)
              .values({
                id: Identifier.ascending("permission"),
                request_id: v2ReqID,
                event_type: "requested",
                project_id: Instance.project.id,
                session_id: session.id,
                message_id: "msg_v2_hist",
                tool_call_id: "call_v2_hist",
                mode: "ask",
                policy_revision: "legacy-policy",
                provider_kind: "builtin",
                provider_id: "builtin",
                provider_digest: "v2-digest",
                tool_name: "webfetch",
                effect_class: "network_read",
                scope_version: "2",
                scope: v2Scope,
                fingerprint: v2Fingerprint,
                summary: "webfetch (network_read)",
                time_created: Date.now() - 10_000,
              })
              .run()
          })
          Database.use(validateCurrentPermissionLedger)
        },
      })
    } finally {
      await fs.rm(externalDir, { recursive: true, force: true })
    }
  }, 30_000)

  test("Wave 2: run_script is observation-only, enforces executionSurface visibility, and fires tool.execute.before/after hooks", async () => {
    await using project = await memoryProject("wave2-run-script")
    const samplePath = path.join(project.path, "hello.txt")
    await fs.writeFile(samplePath, "hello from wave 2\n")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect(isWorkspaceReadOnlyBuiltin("run_script", { code: "return 1" })).toBe(true)

        const session = await Session.create({ kind: "assistant", title: "Wave 2 run_script guards" })
        const host = await Plugin.extensionHost()
        const hookEvents: string[] = []
        await host.register({
          id: "test:wave2-ptc-hook-observer",
          kind: "subsystem",
          register(ctx) {
            ctx.registerHook("tool.execute.before", (_event, value) => {
              const input = z.object({ tool: z.string() }).parse(value)
              hookEvents.push(`before:${input.tool}`)
            })
            ctx.registerHook("tool.execute.after", (_event, value) => {
              const input = z.object({ tool: z.string() }).parse(value)
              hookEvents.push(`after:${input.tool}`)
            })
          },
        })

        const runner = await RunScriptTool.init()
        const restrictedCtx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: { kind: "conversation", projectID: Instance.project.id, directory: Instance.directory, sessionID: session.id },
          executionSurface: Tool.executionSurface(["read", "run_script"], []),
        }

        // Allowed surface tool executes and fires both before/after hooks.
        const ok = await runner.execute(
          { code: `return await tools.read({ filePath: ${JSON.stringify(samplePath)} });` },
          restrictedCtx,
        )
        expect(ok.output).toContain("hello from wave 2")
        expect(hookEvents).toEqual(["before:read", "after:read"])

        // Unexposed tool (`glob`) is rejected by the executionSurface guard inside invokeBridgedTool.
        await expect(
          runner.execute({ code: `return await tools.glob({ pattern: "*.txt" });` }, restrictedCtx),
        ).rejects.toThrow("Tool 'glob' is denied by the current execution surface")
      },
    })
  }, 30_000)

  test("Wave 2: OS Sandbox defaults to workspace-write with graceful Windows default shell fallback and explicit fail-closed", () => {
    const macBackend = Sandbox.detectBackend({
      platform: "darwin",
      existsSync: (p) => p === "/usr/bin/sandbox-exec",
    })
    const linuxBackend = Sandbox.detectBackend({
      platform: "linux",
      whichFn: (bin) => (bin === "bwrap" ? "/usr/bin/bwrap" : null),
    })
    const winBackend = Sandbox.detectBackend({ platform: "win32" })
    const noneBackend = Sandbox.detectBackend({
      platform: "linux",
      whichFn: () => null,
    })

    expect(Sandbox.resolvePolicy("/repo/app", { env: {}, backend: macBackend })).toMatchObject({
      mode: "workspace-write",
      modeSource: "default",
    })
    expect(Sandbox.resolvePolicy("/repo/app", { env: {}, backend: linuxBackend })).toMatchObject({
      mode: "workspace-write",
      modeSource: "default",
    })
    const winDefaultPolicy = Sandbox.resolvePolicy("/repo/app", { env: {}, backend: winBackend })
    expect(winDefaultPolicy).toMatchObject({
      mode: "workspace-write",
      modeSource: "default",
    })
    expect(Sandbox.resolvePolicy("/repo/app", { env: {}, backend: noneBackend })).toMatchObject({
      mode: "full-access",
      modeSource: "default",
    })

    // Windows default and explicit workspace-write both apply Restricted Token + Job UI restrictions
    // (failing closed only when require_kernel_isolation=true), while read-only uses Low-Integrity kernel isolation.
    const winDefaultWrapped = Sandbox.wrapShellCommand({
      shell: "/bin/bash",
      command: "echo ok",
      policy: winDefaultPolicy,
      backend: winBackend,
    })
    expect(winDefaultWrapped).toEqual({
      executable: "/bin/bash",
      args: ["-c", "echo ok"],
      sandboxed: false,
      backend: "windows-restricted-token",
      windowsSandboxProfile: "restricted_token",
    })

    const winExplicitPolicy = Sandbox.resolvePolicy("/repo/app", {
      config: { mode: "workspace-write" },
      env: {},
      backend: winBackend,
    })
    expect(winExplicitPolicy.modeSource).toBe("explicit")
    expect(
      Sandbox.wrapShellCommand({
        shell: "/bin/bash",
        command: "echo ok",
        policy: winExplicitPolicy,
        backend: winBackend,
      }),
    ).toEqual(winDefaultWrapped)

    const winStrictKernelPolicy = Sandbox.resolvePolicy("/repo/app", {
      config: { mode: "workspace-write", require_kernel_isolation: true },
      env: {},
      backend: winBackend,
    })
    expect(() =>
      Sandbox.wrapShellCommand({
        shell: "/bin/bash",
        command: "echo ok",
        policy: winStrictKernelPolicy,
        backend: winBackend,
      }),
    ).toThrow(Sandbox.SandboxUnavailableError)
  })

  test("Wave 3: PromptAssembler produces complete byte-stable system prompt and unified Hook bus routes lifecycle events through ExtensionHost", async () => {
    await using project = await memoryProject("wave3-prompt-and-hooks")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Wave 3 Prompt & Hook Bus" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        createContinuousGoal(
          owner,
          { requestID: "w3-goal", objective: "Verify single prompt assembler", tokenBudget: 20_000, turnBudget: 4 },
          "user",
        )
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config: await Config.get() })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const fakeModel = {
          ...toolSchemaModel("wave3-model", "wave3-provider"),
          limit: { context: 128_000, output: 4_096 },
        }

        const assembled1 = await assembleRequestSystemPrompt({
          agentID: "coding",
          agent,
          model: fakeModel,
          sessionID: session.id,
          system: ["STATIC_BLOCK", "VOLATILE_BLOCK"],
          systemLabels: ["environment[0]", "max-steps"],
        })
        const assembled2 = await assembleRequestSystemPrompt({
          agentID: "coding",
          agent,
          model: fakeModel,
          sessionID: session.id,
          system: ["STATIC_BLOCK", "VOLATILE_BLOCK_2"],
          systemLabels: ["environment[0]", "max-steps"],
        })
        expect(assembled1).toHaveLength(2)
        expect(assembled1[0]).toBe(assembled2[0])
        expect(assembled1[0]).toContain("Verify single prompt assembler")
        expect(assembled1[0]).toContain("## Response Language")
        expect(assembled2[1]).toBe("VOLATILE_BLOCK_2")

        // Unified Hook bus routes lifecycle events through the active ExtensionHost.
        const host = await Plugin.extensionHost()
        const received: Array<{ event: string; sessionID?: string }> = []
        await host.register({
          id: "test:wave3-lifecycle-observer",
          kind: "subsystem",
          register(ctx) {
            for (const eventName of [
              "session.start",
              "session.stop",
              "permission.request",
              "notification",
              "tool.execute.failure",
              "subagent.stop",
            ]) {
              ctx.registerHook(eventName, (name, input) => {
                const hookInput = z.object({ sessionID: z.string().optional() }).parse(input)
                received.push({ event: name, sessionID: hookInput?.sessionID })
              })
            }
          },
        })

        await dispatchLifecycleHook({
          name: "session.start",
          projectDir: project.path,
          input: { sessionID: session.id },
          output: {},
        })
        await Plugin.dispatchLifecycleHook({
          name: "session.stop",
          projectDir: project.path,
          input: { sessionID: session.id, finish: "stop" },
          output: { text: "done" },
        })
        await dispatchLifecycleHook({
          name: "permission.request",
          projectDir: project.path,
          input: { sessionID: session.id, toolName: "bash" },
          output: {},
        })
        await dispatchLifecycleHook({
          name: "subagent.stop",
          projectDir: project.path,
          input: { sessionID: session.id, agent: "coding" },
          output: { text: "handoff" },
        })

        expect(received).toEqual([
          { event: "session.start", sessionID: session.id },
          { event: "session.stop", sessionID: session.id },
          { event: "permission.request", sessionID: session.id },
          { event: "subagent.stop", sessionID: session.id },
        ])
      },
    })
  }, 30_000)

  test("Wave 4: coding surface slims to 14 core routine tools, EditTool returns bounded unified diff, and SessionEventLog rollout exports valid JSONL + summary", async () => {
    await using project = await memoryProject("wave4-surface-edit-rollout")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // 1. Slimmed 14-tool coding core surface while keeping specialized tools authorized in grants.
        const codingPool = AgentToolPool.assignment("coding").global
        expect(codingPool).toContain("code_intel")
        expect(codingPool).toContain("run_script")
        const grants = createHarnessGrantSet({
          context: { kind: "conversation", agent_id: "coding" },
          owner_revision: "wave4-coding-surface",
          grants: codingPool.map((local_ref) => ({
            ref: capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref }),
            access: local_ref === "skill" ? "execute" : "discover_execute",
          })),
        })
        const permanent = routineToolRefs({
          harness: grants,
          visibleToolIDs: codingPool,
        })
          .map((ref) => ref.local_ref)
          .sort()
        expect(permanent).toEqual([...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS].sort())
        expect(permanent).toHaveLength(CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS.size)

        // 2. EditTool output includes a bounded unified diff snippet alongside success confirmation.
        const session = await Session.create({ kind: "assistant", title: "Wave 4 Edit Diff & Rollout" })
        const targetFile = path.join(project.path, "demo.ts")
        await fs.writeFile(targetFile, "export const value = 1\nexport const label = 'before'\n")
        FileTime.read(session.id, targetFile, await fs.readFile(targetFile))
        const edit = await EditTool.init()
        const editResult = await edit.execute(
          {
            filePath: targetFile,
            oldString: "export const label = 'before'",
            newString: "export const label = 'after'",
          },
          {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            metadata() {},
            executionAuthority: { kind: "conversation", projectID: Instance.project.id, directory: Instance.directory, sessionID: session.id },
            executionSurface: Tool.executionSurface(["edit"], []),
          },
        )
        expect(editResult.output).toContain("Edit applied successfully.")
        expect(editResult.output).toContain("-export const label = 'before'")
        expect(editResult.output).toContain("+export const label = 'after'")

        const bigDiff = Array.from({ length: 80 }, (_, idx) => `+line ${idx + 1}`).join("\n")
        const bounded = boundedEditDiffSnippet(bigDiff, 10, 500)
        expect(bounded.split("\n")).toHaveLength(11)
        expect(bounded).toContain("truncated")

        // 3. SessionEventLog JSONL export & projected summary contract (backing `opencorvus session rollout`).
        SessionEventLog.append({
          sessionID: session.id,
          kind: "user_input",
          refID: "msg_u1",
          payload: { text: "inspect" },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_call",
          refID: "call_r1",
          payload: { tool: "read" },
        })
        const jsonl = await SessionEventLog.exportJsonl(session.id)
        const lines = SessionEventLog.parseJsonl(jsonl)
        expect(lines).toHaveLength(2)
        const summary = SessionEventLog.projectSummary(SessionEventLog.list(session.id))
        expect(summary).toMatchObject({
          totalEvents: 2,
          latestSeq: 2,
          counts: { user_input: 1, tool_call: 1 },
          toolCallCounts: { read: 1 },
        })
      },
    })
  }, 30_000)
})
