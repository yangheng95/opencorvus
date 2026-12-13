import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { tool } from "ai"
import z from "zod"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { Identifier } from "@/id/id"
import { MCP } from "@/mcp"
import {
  getMcpAppToolBinding,
  getMcpExactToolAssertion,
  getMcpToolAuthorityBinding,
  setMcpAppToolBinding,
  setMcpExactToolAssertion,
  setMcpToolAuthorityBinding,
} from "@/mcp/app-binding"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { HarnessOpSchema } from "@/runtime/harness-protocol"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { structuredOutputReservation } from "@/runtime/turn-budget"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { ContextBudget } from "@/session/context-budget"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { Message } from "@/session/message"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { BashTool } from "@/tool/bash"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { bindToolExecutionMode, toolExecutionModeOf } from "@/tool/execution-mode"
import { prepareProviderTool } from "@/tool/provider-tool"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await PersistentShellRegistry.disposeAll("test cleanup")
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function makeModel(overrides?: {
  providerID?: string
  id?: string
  npm?: string
  context?: number
  output?: number
}): ProviderType.Model {
  return {
    id: overrides?.id ?? "gpt-5.4",
    providerID: overrides?.providerID ?? "openai",
    name: "Test Model",
    api: {
      id: overrides?.id ?? "gpt-5.4",
      url: "https://api.openai.com/v1",
      npm: overrides?.npm ?? "@ai-sdk/openai",
    },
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
    limit: { context: overrides?.context ?? 128_000, output: overrides?.output ?? 8_192 },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
  } as ProviderType.Model
}

describe("Harness Deep Hardening (6 Pillars)", () => {
  test("Pillar 1: same-prefix compaction hits between 90% and 96% usableBudget without repeating anchor, and overflow routes to XML", async () => {
    await using project = await memoryProject("pillar1-same-prefix-budget")
    // Small context window so we can hit ~91% of usableBudget deterministically in-memory:
    // context = 12_000, output = 2_000 -> usableBudget = 10_000
    // predictive trigger (90%) = 9_000; old cap (85%) = 8_500; new same-prefix cap (96%) = 9_600.
    const testModel = makeModel({ context: 12_000, output: 2_000 })
    const usable = ContextBudget.usable({ config: {} as Config.Info, model: testModel })
    expect(usable).toBe(10_000)
    expect(SessionCompaction.TestHooks.samePrefixCompactionBudget(usable)).toBe(9_600)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Same prefix high-pressure test" })
        const now = Date.now()
        const u1ID = Identifier.ascending("message")
        const a1ID = Identifier.ascending("message")
        const u2ID = Identifier.ascending("message")
        const a2ID = Identifier.ascending("message")

        await Session.persistMessageWithCommit({
          info: Message.User.parse({
            id: u1ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            time: { created: now },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u1ID,
              type: "text",
              text: "ORIGINAL_DISPATCH_ANCHOR_REQUIREMENT: preserve exact ledger semantics.",
            },
          ],
        })
        await Session.persistMessageWithCommit({
          info: Message.Assistant.parse({
            id: a1ID,
            sessionID: session.id,
            parentID: u1ID,
            acceptedInputMessageIDs: [u1ID],
            role: "assistant",
            author: "coding",
            agent: "coding",
            providerID: testModel.providerID,
            modelID: testModel.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 4_500, input: 4_000, output: 500, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + 1, completed: now + 2 },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: a1ID,
              type: "text",
              // ~28,000 chars (~7,000+ est tokens) so total with system0 + tools + prompt lands around ~9,100 tokens (91% of 10,000)
              text: "Detailed investigation finding segment A. ".repeat(680),
            },
          ],
        })
        await Session.persistMessageWithCommit({
          info: Message.User.parse({
            id: u2ID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            time: { created: now + 3 },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: u2ID,
              type: "text",
              text: "Continue with the second verification step.",
            },
          ],
        })
        await Session.persistMessageWithCommit({
          info: Message.Assistant.parse({
            id: a2ID,
            sessionID: session.id,
            parentID: u2ID,
            acceptedInputMessageIDs: [u2ID],
            role: "assistant",
            author: "coding",
            agent: "coding",
            providerID: testModel.providerID,
            modelID: testModel.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 9_100, input: 8_900, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + 4, completed: now + 5 },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: a2ID,
              type: "text",
              text: "Second step observation payload. ".repeat(110),
            },
          ],
        })

        const wireTools = {
          read: { description: "Read file", inputSchema: z.object({ filePath: z.string() }) } as any,
          apply_patch: { description: "Apply patch", inputSchema: z.object({ patchText: z.string() }) } as any,
        }
        const system0 = "FROZEN_SYSTEM0_PREFIX " + "rules ".repeat(350)
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue({
          compaction: { tail_turns: 0 },
        } as never)

        const capturedCalls: Array<{
          systemPrecomposed?: boolean
          toolChoice?: unknown
          toolKeys: string[]
          system: string[]
          messages: any[]
        }> = []

        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation((createInput: any) => {
          return {
            message: createInput.assistantMessage,
            async process(procInput: any) {
              capturedCalls.push({
                systemPrecomposed: procInput.systemPrecomposed,
                toolChoice: procInput.toolChoice,
                toolKeys: Object.keys(procInput.tools ?? {}),
                system: procInput.system ?? [],
                messages: procInput.messages ?? [],
              })
              const summaryText = "Concise continuation checkpoint preserving ORIGINAL_DISPATCH_ANCHOR_REQUIREMENT."
              await Session.updatePart({
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: createInput.assistantMessage.id,
                type: "text",
                text: summaryText,
              })
              createInput.assistantMessage.finish = "stop"
              createInput.assistantMessage.time.completed = Date.now()
              await createInput.beforeAssistantCompletion?.(createInput.assistantMessage)
              await Session.updateMessage(createInput.assistantMessage)
              return "continue"
            },
          } as any
        })

        try {
          const history = await Session.messages({ sessionID: session.id })
          // 1. Predictive compaction (~91% of usableBudget, overflow=false) hits same-prefix hot cache
          const predictive = await SessionCompaction.process({
            parentID: u2ID,
            messages: history,
            sessionID: session.id,
            abort: new AbortController().signal,
            auto: true,
            overflow: false,
            model: { providerID: testModel.providerID, modelID: testModel.id },
            prefixContext: {
              providerID: testModel.providerID,
              modelID: testModel.id,
              system0,
              tools: wireTools,
            },
          })
          expect(predictive.status).toBe("completed")
          expect(capturedCalls).toHaveLength(1)
          const samePrefixCall = capturedCalls[0]!
          expect(samePrefixCall.systemPrecomposed).toBe(true)
          expect(samePrefixCall.toolChoice).toBe("none")
          expect(samePrefixCall.toolKeys).toEqual(["read", "apply_patch"])
          expect(samePrefixCall.system).toEqual([system0])
          // Anchor message appears verbatim at messages[0] and the trailing compaction instruction starts directly with checkpoint instructions
          expect(samePrefixCall.messages[0]?.role).toBe("user")
          expect(JSON.stringify(samePrefixCall.messages[0])).toContain("ORIGINAL_DISPATCH_ANCHOR_REQUIREMENT")
          const trailingPromptText = String(samePrefixCall.messages.at(-1)?.content?.[0]?.text ?? "")
          expect(trailingPromptText).toContain("Write one concise, self-contained natural-language continuation summary")
          // The prompt starts directly with the agent prompt or continuation summary instructions
          // without prepending a duplicate `<dispatch-anchor-reference>` block, because messages[0]
          // already contains the verbatim dispatch anchor message.
          const firstSectionAfterAgentPrompt = trailingPromptText
            .split("\n\n")
            .find((block) => block.includes("Write one concise") || block.includes("<dispatch-anchor-reference>"))
          expect(firstSectionAfterAgentPrompt?.startsWith("Write one concise, self-contained natural-language continuation summary")).toBe(true)

          // 2. Reactive overflow compaction (overflow=true) routes directly to XML compaction with empty tools
          const overflowRes = await SessionCompaction.process({
            parentID: u2ID,
            messages: history,
            sessionID: session.id,
            abort: new AbortController().signal,
            auto: true,
            overflow: true,
            model: { providerID: testModel.providerID, modelID: testModel.id },
            prefixContext: {
              providerID: testModel.providerID,
              modelID: testModel.id,
              system0,
              tools: wireTools,
            },
          })
          expect(overflowRes.status).toBe("completed")
          expect(capturedCalls).toHaveLength(2)
          const overflowCall = capturedCalls[1]!
          expect(overflowCall.toolKeys).toEqual([])
          const overflowSerialized = JSON.stringify(overflowCall.messages)
          expect(overflowSerialized).toContain("<message id=")
          expect(overflowSerialized).toContain("<dispatch-anchor-reference>")
        } finally {
          processorSpy.mockRestore()
          configSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  })

  test("Pillar 2 & 5: apply_patch grants filesystem_workspace in workspace, HarnessPort permission_reply approves allow_project and logs permission_decision events", async () => {
    await using project = await memoryProject("pillar2-apply-patch-grants")
    const fileA = path.join(project.path, "alpha.txt")
    const fileB = path.join(project.path, "beta.txt")
    await writeFile(fileA, "hello\n", "utf8")
    await writeFile(fileB, "world\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionA = await Session.create({ kind: "assistant", title: "Patch grant session A" })
        const sessionB = await Session.create({ kind: "assistant", title: "Other session B" })
        const canonicalRoot = Sandbox.resolveCanonicalPathSync(project.path)

        // 1. In-workspace apply_patch -> filesystem_workspace + allow_project eligible
        const inWorkspacePatch = [
          "*** Begin Patch",
          `*** Update File: ${fileA}`,
          "@@",
          "-hello",
          "+hello patched",
          `*** Add File: ${path.join(project.path, "created.txt")}`,
          "+new content",
          "*** End Patch",
        ].join("\n")
        const wsDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          providerDigest: "builtin:apply_patch",
          toolName: "apply_patch",
          args: { patchText: inWorkspacePatch },
        })
        expect(wsDesc).toBeDefined()
        expect(wsDesc!.effectClass).toBe("write_local")
        expect(wsDesc!.projectGrantEligible).toBe(true)
        expect(wsDesc!.scope.grant_pattern).toEqual({
          kind: "filesystem_workspace",
          operation: "apply_patch",
          workspace_root: canonicalRoot,
        })

        // 2. External-path apply_patch -> filesystem_path + allow_project ineligible
        const outsidePath = path.resolve(project.path, "..", "outside-workspace-target.txt")
        const outsidePatch = [
          "*** Begin Patch",
          `*** Add File: ${outsidePath}`,
          "+external",
          "*** End Patch",
        ].join("\n")
        const outsideDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          providerDigest: "builtin:apply_patch",
          toolName: "apply_patch",
          args: { patchText: outsidePatch },
        })
        expect(outsideDesc).toBeDefined()
        expect(outsideDesc!.projectGrantEligible).toBe(false)
        expect((outsideDesc!.scope.grant_pattern as { kind?: string })?.kind).toBe("filesystem_path")

        // 3. End-to-end ask-mode authorization via HarnessPort `permission_reply` + reusable allow_project grant
        const configSpy = spyOn(Config, "get").mockResolvedValue({
          permission_mode: "ask",
        } as never)
        const askedRequests: PermissionAuthority.Request[] = []
        const unsubAsked = Bus.subscribe(PermissionAuthority.Event.Asked, (evt) => {
          askedRequests.push(evt.properties)
        })
        try {
          const msgA = Identifier.ascending("message")
          const firstExec = PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: sessionA.id,
              messageID: msgA,
              toolCallID: "call_patch_a",
              providerKind: "builtin",
              providerID: "builtin",
              providerDigest: "builtin:apply_patch",
              toolName: "apply_patch",
              args: { patchText: inWorkspacePatch },
            },
            async () => "applied-a",
          )

          // Wait briefly for Event.Asked to fire
          const startedAt = Date.now()
          while (askedRequests.length === 0 && Date.now() - startedAt < 5_000) {
            await Bun.sleep(15)
          }
          expect(askedRequests).toHaveLength(1)
          const reqA = askedRequests[0]!
          expect(reqA.choices).toContain("allow_project")

          // Cross-session reply on sessionB MUST reject explicitly
          await expect(
            SessionHarnessDriver.open(sessionB.id).submit({
              type: "permission_reply",
              requestID: reqA.id,
              decision: "allow_project",
            }),
          ).rejects.toThrow(`belongs to session ${sessionA.id}, not ${sessionB.id}`)

          // Authorized reply on sessionA via HarnessPort settles the request and grants workspace reuse
          const replyReceipt = await SessionHarnessDriver.open(sessionA.id).submit({
            type: "permission_reply",
            requestID: reqA.id,
            decision: "allow_project",
            actorID: "harness-test-operator",
          })
          expect(replyReceipt.opType).toBe("permission_reply")
          expect(replyReceipt.detail).toMatchObject({
            requestID: reqA.id,
            decision: "allow_project",
            tool: "apply_patch",
          })
          expect(await firstExec).toBe("applied-a")

          // Second apply_patch targeting a DIFFERENT file inside the same workspace auto-admits via saved project grant
          const secondPatch = [
            "*** Begin Patch",
            `*** Update File: ${fileB}`,
            "@@",
            "-world",
            "+world patched",
            "*** End Patch",
          ].join("\n")
          const secondResult = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: sessionA.id,
              messageID: msgA,
              toolCallID: "call_patch_b",
              providerKind: "builtin",
              providerID: "builtin",
              providerDigest: "builtin:apply_patch",
              toolName: "apply_patch",
              args: { patchText: secondPatch },
            },
            async () => "applied-b",
          )
          expect(secondResult).toBe("applied-b")
          expect(askedRequests).toHaveLength(1)

          // Fast-path full_access invocation ALSO appends a permission_decision event
          configSpy.mockResolvedValue({ permission_mode: "full_access" } as never)
          const fastResult = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: sessionA.id,
              messageID: msgA,
              toolCallID: "call_write_fast",
              providerKind: "builtin",
              providerID: "builtin",
              providerDigest: "builtin:write",
              toolName: "write",
              args: { filePath: path.join(project.path, "fast.txt"), content: "ok" },
            },
            async () => "fast-ok",
          )
          expect(fastResult).toBe("fast-ok")

          // Verify SessionEventLog recorded all three permission_decision events atomically
          const permEvents = SessionEventLog.list(sessionA.id, { kinds: ["permission_decision"] })
          expect(permEvents).toHaveLength(3)
          expect(permEvents.map((e) => ({ tool: e.payload.tool, decision: e.payload.decision, eventType: e.payload.event_type }))).toEqual([
            { tool: "apply_patch", decision: "allow_project", eventType: "grant_created" },
            { tool: "apply_patch", decision: "allow_project", eventType: "grant_used" },
            { tool: "write", decision: "allow_once", eventType: "allowed_once" },
          ])
          const timeline = SessionEventLog.projectTimeline(SessionEventLog.list(sessionA.id))
          expect(timeline.summary.counts.permission_decision).toBe(3)
          expect(timeline.entries.map((entry) => entry.label)).toEqual([
            "permission_decision (allow_project)",
            "permission_decision (allow_project)",
            "permission_decision (allow_once)",
          ])
        } finally {
          unsubAsked()
          configSpy.mockRestore()
        }
      },
    })
  })

  test("Pillar 3: PersistentShell preserves PID/state across same-policy subdirs with spaces and auto-resets on sandbox policy drift", async () => {
    await using project = await memoryProject("pillar3-sandbox-drift")
    const spacedDir = path.join(project.path, "dir with spaces")
    await mkdir(spacedDir, { recursive: true })

    // 1. Policy fingerprint ignores transient cwd but detects any boundary change
    const fpBase = Sandbox.policyFingerprint({
      mode: "workspace-write",
      modeSource: "default",
      workspaceRoot: project.path,
      cwd: project.path,
      allowNetwork: false,
      allowedDomains: ["api.example.com"],
    })
    const fpSubdir = Sandbox.policyFingerprint({
      mode: "workspace-write",
      modeSource: "default",
      workspaceRoot: project.path,
      cwd: spacedDir,
      allowNetwork: false,
      allowedDomains: ["API.EXAMPLE.COM"],
    })
    const fpChangedDomains = Sandbox.policyFingerprint({
      mode: "workspace-write",
      modeSource: "default",
      workspaceRoot: project.path,
      cwd: project.path,
      allowNetwork: false,
      allowedDomains: ["other.example.com"],
    })
    const fpCapsule = Sandbox.policyFingerprint(
      {
        mode: "workspace-write",
        modeSource: "default",
        workspaceRoot: project.path,
        allowNetwork: false,
        allowedDomains: ["api.example.com"],
      },
      { executionCapsuleActive: true },
    )
    expect(fpSubdir).toBe(fpBase)
    expect(fpChangedDomains).not.toBe(fpBase)
    expect(fpCapsule).not.toBe(fpBase)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Sandbox drift test" })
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
          executionAuthority: { kind: "conversation", directory: project.path },
          extra: {},
        } as unknown as Tool.Context

        let currentConfig: Record<string, unknown> = {
          permission_mode: "full_access",
          sandbox: { mode: "full-access" },
        }
        const configSpy = spyOn(EffectiveConfig, "effective").mockImplementation(async () => currentConfig as never)
        const wrapSpy = spyOn(Sandbox, "wrapShellCommand")
        try {
          // 1. Spawn persistent shell under full-access and move into a space-containing directory
          const first = await initialized.execute(
            {
              command: `export DRIFT_SENTINEL=alive_before && printf 'PID=%s|DIR=%s' "$$" "$(basename "$PWD")"`,
              description: "spawn shell in spaced directory",
              shell_id: "drift-work",
              workdir: spacedDir,
            },
            ctx,
          )
          expect(first.metadata.exit).toBe(0)
          expect(first.output).toContain("DIR=dir with spaces")
          const firstPid = first.metadata.pid
          expect(typeof firstPid).toBe("number")
          const wrapsAfterFirst = wrapSpy.mock.calls.length
          const snap1 = PersistentShellRegistry.list(session.id).find((s) => s.shellID === "drift-work")
          expect(snap1?.sandboxFingerprint).toBeTruthy()
          expect(snap1?.sandboxBackend).toBe("none")

          // 2. Unchanged policy reuses the exact same shell PID & env with zero extra wrapShellCommand calls
          const second = await initialized.execute(
            {
              command: `printf 'SENTINEL=%s|DIR=%s' "$DRIFT_SENTINEL" "$(basename "$PWD")"`,
              description: "verify reuse without drift",
              shell_id: "drift-work",
            },
            ctx,
          )
          expect(second.metadata.exit).toBe(0)
          expect(second.metadata.pid).toBe(firstPid)
          expect(second.output).toContain("SENTINEL=alive_before|DIR=dir with spaces")
          expect(wrapSpy.mock.calls.length).toBe(wrapsAfterFirst)

          // 3. Tighten sandbox policy mid-session (e.g. switch to default workspace-write via ask mode):
          //    shell MUST auto-reset and respawn with a new PID and clean environment
          currentConfig = {
            permission_mode: "ask",
          }
          const third = await initialized.execute(
            {
              command: `printf 'SENTINEL=%s' "\${DRIFT_SENTINEL:-CLEAN}"`,
              description: "verify automatic reset after sandbox drift",
              shell_id: "drift-work",
            },
            ctx,
          )
          expect(third.metadata.exit).toBe(0)
          expect(third.output).toContain("SENTINEL=CLEAN")
          expect(third.output).toContain("reset due to sandbox policy change")
          expect(third.metadata.pid).not.toBe(firstPid)
          const snap3 = PersistentShellRegistry.list(session.id).find((s) => s.shellID === "drift-work")
          expect(snap3?.sandboxFingerprint).toBeTruthy()
          expect(snap3?.sandboxFingerprint).not.toBe(snap1?.sandboxFingerprint)
        } finally {
          wrapSpy.mockRestore()
          configSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("Pillar 4: forked read-only subagent retains readOnly on resume and hydrates cleanly from SQLite after Instance restart", async () => {
    await using project = await memoryProject("pillar4-subagent-fork-persist")
    const testModel = makeModel()

    let parentID = ""
    let forkedChildID = ""

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const parent = await Session.createNext({
          kind: "assistant",
          directory: project.path,
          title: "Parent session for fork delegation",
        })
        parentID = parent.id
        const seedUserID = Identifier.ascending("message")
        await Session.persistMessageWithCommit({
          info: Message.User.parse({
            id: seedUserID,
            sessionID: parent.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            time: { created: Date.now() },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: seedUserID,
              type: "text",
              text: "Parent context seed",
            },
          ],
        })

        const observedCalls: Array<{ sessionID: string; tools?: Record<string, boolean> }> = []
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const promptSpy = spyOn(SessionPrompt, "prompt").mockImplementation(async (args) => {
          observedCalls.push({ sessionID: args.sessionID, tools: args.tools })
          const now = Date.now()
          const userMsgID = Identifier.ascending("message")
          const assistantMsgID = Identifier.ascending("message")
          const promptText =
            (args.parts.find((p) => p.type === "text") as { text?: string } | undefined)?.text ?? ""
          const replyText = `Persisted handoff for: ${promptText.slice(0, 48)}`
          await Session.persistMessageWithCommit({
            info: Message.User.parse({
              id: userMsgID,
              sessionID: args.sessionID,
              role: "user",
              author: "coding",
              agent: args.agent ?? "coding",
              model: { providerID: testModel.providerID, modelID: testModel.id },
              time: { created: now },
            }),
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: args.sessionID,
                messageID: userMsgID,
                type: "text",
                text: promptText,
              },
            ],
          })
          const assistantInfo = Message.Assistant.parse({
            id: assistantMsgID,
            sessionID: args.sessionID,
            parentID: userMsgID,
            acceptedInputMessageIDs: [userMsgID],
            role: "assistant",
            author: "coding",
            agent: args.agent ?? "coding",
            providerID: testModel.providerID,
            modelID: testModel.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 40, input: 30, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + 1, completed: now + 2 },
          })
          const assistantPart: Message.TextPart = {
            id: Identifier.ascending("part"),
            sessionID: args.sessionID,
            messageID: assistantMsgID,
            type: "text",
            text: replyText,
          }
          await Session.persistMessageWithCommit({ info: assistantInfo, parts: [assistantPart] })
          return { info: assistantInfo, parts: [assistantPart] }
        })

        try {
          const delegateTool = await DelegateAgentTool.init()
          const toolCtx: Tool.Context = {
            sessionID: parent.id,
            messageID: seedUserID,
            agent: "coding",
            callID: Identifier.ascending("part"),
            abort: new AbortController().signal,
            messages: [],
            metadata: () => {},
            ask: async () => {},
            executionAuthority: { kind: "conversation", directory: project.path },
            extra: { model: testModel },
          } as unknown as Tool.Context

          // 1. Spawn forked read-only subagent
          const spawnResult = await delegateTool.execute(
            {
              action: "spawn",
              instruction: "Audit authentication flow in read-only mode",
              fork_context: true,
              read_only: true,
            },
            toolCtx,
          )
          const parsedSpawn = JSON.parse(spawnResult.output) as { session_id: string; handoff: string }
          forkedChildID = parsedSpawn.session_id
          expect(forkedChildID).not.toBe(parent.id)

          const forkedSession = await Session.get(forkedChildID)
          expect(forkedSession.metadata).toMatchObject({
            delegation: {
              kind: "session-local",
              readOnly: true,
              forked: true,
            },
          })
          expect(observedCalls[0]?.tools).toMatchObject({
            bash: false,
            edit: false,
            write: false,
            apply_patch: false,
          })

          // 2. Resume forked child WITHOUT re-specifying read_only -> MUST inherit readOnly: true
          const resumeResult = await delegateTool.execute(
            {
              action: "resume",
              session_id: forkedChildID,
              instruction: "Summarize audit findings",
            },
            toolCtx,
          )
          const parsedResume = JSON.parse(resumeResult.output) as { session_id: string; handoff: string }
          expect(parsedResume.session_id).toBe(forkedChildID)
          expect(observedCalls[1]?.tools).toMatchObject({
            bash: false,
            edit: false,
            write: false,
            apply_patch: false,
          })
        } finally {
          promptSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })

    // 3. Simulate full host restart by disposing ALL in-memory Instance state
    await Instance.disposeAll()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const listed = SubagentRuntime.listManagedRuns(parentID)
        expect(listed).toHaveLength(1)
        expect(listed[0]).toMatchObject({
          sessionID: forkedChildID,
          parentSessionID: parentID,
          status: "completed",
          readOnly: true,
          forked: true,
          model: { providerID: testModel.providerID, modelID: testModel.id },
        })
        expect(listed[0]!.handoff).toContain("Summarize audit findings")
        expect(listed[0]!.finalMessageID).toBeTruthy()

        const direct = SubagentRuntime.getManagedRun(parentID, forkedChildID)
        expect(direct).toEqual(listed[0])

        const waited = await SubagentRuntime.waitManagedRuns({
          parentSessionID: parentID,
          sessionIDs: [forkedChildID],
          waitMs: 500,
        })
        expect(waited.allSettled).toBe(true)
        expect(waited.timedOut).toBe(false)
        expect(waited.snapshots).toEqual(listed)

        const cancelled = await SubagentRuntime.cancelManagedRun({
          parentSessionID: parentID,
          sessionID: forkedChildID,
        })
        expect(cancelled).toEqual(listed[0])
      },
    })
  })

  test("Pillar 5: HarnessPort compact converges on exact result_mode='summary' settlement with summary source/control binding", async () => {
    await using project = await memoryProject("pillar5-harness-compact-converge")
    const testModel = makeModel()

    // Validate HarnessOpSchema accepts both `permission_reply` and `compact.wait`
    expect(
      HarnessOpSchema.parse({
        type: "permission_reply",
        requestID: "perm_123",
        decision: "allow_project",
      }).type,
    ).toBe("permission_reply")
    expect(
      HarnessOpSchema.parse({
        type: "compact",
        wait: true,
        focus: "preserve schema decisions",
      }).type,
    ).toBe("compact")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Harness compact convergence" })
        const userID = Identifier.ascending("message")
        const now = Date.now()
        await Session.persistMessageWithCommit({
          info: Message.User.parse({
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            time: { created: now },
          }),
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: userID,
              type: "text",
              text: "Anchor message for compaction",
            },
          ],
        })

        let capturedLoopInput: any
        const loopSpy = spyOn(SessionPrompt, "loop").mockImplementation(async (args: any) => {
          capturedLoopInput = args
          const summaryID = Identifier.ascending("message")
          return {
            info: Message.Assistant.parse({
              id: summaryID,
              sessionID: session.id,
              parentID: userID,
              role: "assistant",
              author: "compaction",
              agent: "compaction",
              summary: true,
              providerID: testModel.providerID,
              modelID: testModel.id,
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
              finish: "stop",
              time: { created: now + 1, completed: now + 2 },
            }),
            parts: [],
          }
        })
        try {
          const receipt = await SessionHarnessDriver.open(session.id).submit({
            type: "compact",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            focus: "keep API contract",
            wait: true,
          })
          expect(receipt.opType).toBe("compact")
          expect(receipt.detail?.validSummary).toBe(true)
          expect(typeof receipt.detail?.summaryMessageID).toBe("string")
          expect(capturedLoopInput).toMatchObject({
            sessionID: session.id,
            result_mode: "summary",
            summary_source_message_id: userID,
            summary_control_id: receipt.detail?.controlID,
          })
        } finally {
          loopSpy.mockRestore()
        }
      },
    })
  })

  test("Pillar 6: provider-tool leaf preserves MCP & coordination bindings, turn-budget binds StructuredOutput, and system.txt is client-neutral", async () => {
    const testModel = makeModel()
    const rawTool = tool({
      description: "Read-only sample tool",
      inputSchema: z.object({ query: z.string() }),
      async execute({ query }) {
        return { output: `echo:${query}` }
      },
    })
    const assertFn = async () => {}
    bindToolExecutionMode(rawTool as object, "read_only")
    setMcpAppToolBinding(rawTool as object, {
      serverID: "demo-mcp",
      configDigest: "cfg_1",
      tool: { name: "sample", inputSchema: { type: "object" } },
      resourceURI: "ui://demo/card",
    })
    setMcpToolAuthorityBinding(rawTool as object, {
      serverID: "demo-mcp",
      configDigest: "cfg_1",
      toolDigest: "digest_1",
      readOnlyHint: true,
    })
    setMcpExactToolAssertion(rawTool as object, assertFn)

    const prepared = prepareProviderTool({
      name: "demo_sample",
      source: "mcp",
      model: testModel,
      tool: rawTool,
    })

    // Coordination and all three MCP WeakMap bindings survive via shared leaf modules
    expect(toolExecutionModeOf(prepared as object, { query: "abc" })).toBe("read_only")
    expect(getMcpAppToolBinding(prepared as object)?.resourceURI).toBe("ui://demo/card")
    expect(MCP.appToolBinding(prepared as object)?.resourceURI).toBe("ui://demo/card")
    expect(getMcpToolAuthorityBinding(prepared as object)?.readOnlyHint).toBe(true)
    expect(MCP.toolAuthorityBinding(prepared as object)?.toolDigest).toBe("digest_1")
    expect(getMcpExactToolAssertion(prepared as object)).toBe(assertFn)
    expect(MCP.exactToolAssertion(prepared as object)).toBe(assertFn)

    // turn-budget reserves StructuredOutput cleanly using the extracted provider-tool leaf
    let recorded: unknown
    const reserved = structuredOutputReservation({
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { verdict: { type: "string" } },
          required: ["verdict"],
          additionalProperties: false,
        },
      },
      model: testModel,
      assistantMessageID: "msg_test_struct",
      onSuccess(output) {
        recorded = output
      },
    })
    expect(reserved?.name).toBe("StructuredOutput")
    const res = await (reserved!.tool as any).execute({ verdict: "ok" }, {})
    expect(res.output).toContain("Structured output captured successfully.")
    expect(recorded).toEqual({ verdict: "ok" })

    // system.txt uses client-neutral surface phrasing
    const systemPrompt = await readFile(
      path.resolve(import.meta.dir, "..", "src", "session", "prompt", "system.txt"),
      "utf8",
    )
    expect(systemPrompt).toContain("desktop UI, web UI, or CLI")
  })
})
