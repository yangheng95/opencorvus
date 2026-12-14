import { conversationAuthority } from "./fixture/conversation-authority"
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { jsonSchema } from "ai"
import { Hono } from "hono"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Bus } from "@/bus"
import { CapabilitySearchInput } from "@/capability/descriptor"
import {
  CAPABILITY_REVEAL_RECEIPT_METADATA_KEY,
  capabilityRevealBaseDefinitions,
  createCapabilityRevealReceipt,
  foldCapabilityRevealReceipts,
  priorSessionRevealedCapabilities,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
  reduceCapabilityRevealCandidate,
} from "@/capability/reveal-receipt"
import { Config } from "@/config/config"
import { Format } from "@/format"
import { Identifier } from "@/id/id"
import { MemoryInjection } from "@/memory/injection"
import { isWorkspaceReadOnlyBuiltin, isWorkspaceSerializedBuiltin, permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import {
  AgentLoop,
  type PreparedTurnStep,
  type TurnStepTermination,
} from "@/runtime/agent-loop"
import { Sandbox } from "@/sandbox"
import { serverErrorResponse } from "@/server/error-handler"
import { SessionRoutes } from "@/server/routes/session"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionLoop } from "@/session/loop"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { SessionProcessor } from "@/session/processor"
import { SessionStatus } from "@/session/status"
import { SystemPrompt } from "@/session/system"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { Filesystem } from "@/util/filesystem"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { BashTool } from "@/tool/bash"
import { ReadTool } from "@/tool/read"
import { createTurnToolSurfaceCache } from "@/tool/surface-resolver"
import { Tool } from "@/tool/tool"
import { GLOBAL_TOOL_IDS } from "@/tool/tool-id-catalog"
import {
  BUILTIN_TOOL_MANIFEST,
  MANIFEST_MICRO_COMPACTION_PROTECTED_BUILTINS,
  MANIFEST_OBSERVATION_ONLY_BUILTINS,
} from "@/tool/tool-manifest"
import { preparedCycle } from "./fixture/prepared-request-adapter"
import { platformToolRef, resolveTestCapabilityTools } from "./fixture/capability-occurrence"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function mockModel(contextLimit = 4_000) {
  return {
    id: "deep-convergence-model",
    providerID: "deep-convergence-provider",
    name: "Deep Convergence Test Model",
    limit: { context: contextLimit, input: contextLimit, output: 512 },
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
    api: { id: "deep-convergence-model", url: "https://deep-convergence.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-14",
  } as any
}

async function makeToolCtx(sessionID: string, toolNames: string[]) {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("part"),
    agent: "coding",
    abort: AbortSignal.timeout(30_000),
    messages: [],
    executionAuthority: await conversationAuthority(sessionID),
    executionSurface: Tool.executionSurface(toolNames, []),
    metadata() {},
  }
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness P0/P1/P2 Deep Convergence Positive Contracts", () => {
  test("P0-1: micro-compaction compacts cold observations inside a single-user-turn multi-step autonomous session while preserving the latest step tail", async () => {
    await using project = await memoryProject("p0-1-single-turn-micro-compaction")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Single-turn autonomous micro-compaction" })
        const now = Date.now()
        const userMsgID = Identifier.ascending("message")
        const userMessage: Message.WithParts = {
          info: {
            id: userMsgID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "deep-convergence-provider", modelID: "deep-convergence-model" },
            time: { created: now },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: userMsgID,
              type: "text",
              kind: "user_content",
              text: "Refactor the parser and verify all edge cases autonomously.",
            },
          ],
        }
        await Session.updateMessage(userMessage.info)
        for (const p of userMessage.parts) await Session.updatePart(p)

        // Single long-lived assistant message accumulating 5 completed tool observations across steps.
        const assistantMsgID = Identifier.ascending("message")
        const assistantInfo: Message.Assistant = Message.Assistant.parse({
          id: assistantMsgID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: userMsgID,
          agent: "coding",
          mode: "coding",
          providerID: "deep-convergence-provider",
          modelID: "deep-convergence-model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1 },
        })
        await Session.updateMessage(assistantInfo)

        const parts: Message.Part[] = []
        const toolPartIDs: string[] = []
        for (let step = 0; step < 5; step += 1) {
          const stepStart: Message.StepStartPart = {
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: assistantMsgID,
            type: "step-start",
          }
          parts.push(stepStart)
          await Session.updatePart(stepStart)

          const toolPartID = Identifier.ascending("part")
          toolPartIDs.push(toolPartID)
          const toolPart: Message.ToolPart = {
            id: toolPartID,
            sessionID: session.id,
            messageID: assistantMsgID,
            type: "tool",
            callID: `call_step_${step}`,
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: `src/module_${step}.ts` },
              output: `STEP_${step}_CONTENT:\n${"x".repeat(4_800)}`,
              title: `Read src/module_${step}.ts`,
              metadata: {},
              time: { start: now + step * 10, end: now + step * 10 + 5 },
            },
          }
          parts.push(toolPart)
          await Session.updatePart(toolPart)
        }

        const history: Message.WithParts[] = [userMessage, { info: assistantInfo, parts }]
        const cfg = await Config.get()
        const evaluated = SessionObservationMicroCompactor.applyToMessages({
          sessionID: session.id,
          messages: history,
          model: mockModel(4_000),
          config: cfg,
          deferCommit: true,
        })

        expect(evaluated.newlyMaskedCount).toBeGreaterThanOrEqual(2)
        expect(evaluated.totalMaskedCount).toBe(evaluated.newlyMaskedCount)
        expect(evaluated.charsSavedThisBatch).toBeGreaterThan(0)

        const projectedTools = evaluated.messages[1]!.parts.filter((p): p is Message.ToolPart => p.type === "tool")
        // Cold early steps receive latched contextPruning receipts while the hottest final step retains full raw output.
        expect(projectedTools[0]!.contextPruning).toBeDefined()
        expect(projectedTools[0]!.contextPruning!.charsAfter).toBeLessThan(projectedTools[0]!.contextPruning!.charsBefore)
        const latestTool = projectedTools.at(-1)!
        expect(latestTool.contextPruning).toBeUndefined()
        expect(latestTool.state.status).toBe("completed")
        if (latestTool.state.status === "completed") {
          expect(latestTool.state.output).toContain("STEP_4_CONTENT:")
        }

        evaluated.commit?.()
        const replayed = SessionObservationMicroCompactor.applyToMessages({
          sessionID: session.id,
          messages: history,
          model: mockModel(4_000),
          config: cfg,
        })
        expect(replayed.totalMaskedCount).toBe(evaluated.newlyMaskedCount)
        expect(replayed.newlyMaskedCount).toBe(0)
      },
    })
  }, 30_000)

  test("P0-2: SystemPrompt.activePrefix persists deduplicated snapshots to SessionEventLog and hydrates across cold restarts, aligned with latched micro-compaction projection", async () => {
    await using project = await memoryProject("p0-2-prefix-persistence-and-projection")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Prefix restart continuity" })
        const wireTools = {
          read: {
            description: "Read file contents",
            inputSchema: jsonSchema({
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
            }),
          },
        }

        // First write persists; identical second write deduplicates without extra event log rows.
        SystemPrompt.recordActivePrefix(session.id, {
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
          system0: "STATIC_SYSTEM_PREFIX_V1",
          tools: wireTools,
        })
        SystemPrompt.recordActivePrefix(session.id, {
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
          system0: "STATIC_SYSTEM_PREFIX_V1",
          tools: wireTools,
        })

        const controlEventsV1 = SessionEventLog.listAfterLatestKind(session.id, {
          checkpointKind: "compaction_checkpoint",
          kinds: ["session_control"],
        }).filter((e) => e.payload.control_kind === SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND)
        expect(controlEventsV1).toHaveLength(1)

        // Updating the prefix appends a second durable snapshot.
        SystemPrompt.recordActivePrefix(session.id, {
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
          system0: "STATIC_SYSTEM_PREFIX_V2",
          tools: wireTools,
        })
        const controlEventsV2 = SessionEventLog.listAfterLatestKind(session.id, {
          checkpointKind: "compaction_checkpoint",
          kinds: ["session_control"],
        }).filter((e) => e.payload.control_kind === SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND)
        expect(controlEventsV2).toHaveLength(2)

        // Simulate cold backend restart by clearing in-memory snapshots.
        SystemPrompt.clearSession(session.id)
        const hydrated = SystemPrompt.activePrefix(session.id)
        expect(hydrated).toBeDefined()
        expect(hydrated?.providerID).toBe("anthropic")
        expect(hydrated?.modelID).toBe("claude-sonnet-4-5")
        expect(hydrated?.system0).toBe("STATIC_SYSTEM_PREFIX_V2")
        expect(Object.keys(hydrated?.tools ?? {})).toEqual(["read"])
        expect(hydrated?.tools.read?.description).toBe("Read file contents")
      },
    })
  }, 30_000)

  test("P0-3: priorSessionRevealedCapabilities and SessionLoop.resolveTools carry revealed capabilities monotonically across turns and respect per-message switches", async () => {
    await using project = await memoryProject("p0-3-session-scoped-monotonic-reveal")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const session = await Session.create({ kind: "assistant", title: "Session-scoped capability reveal" })
        const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config }))
        const model = mockModel(128_000)

        const makeTurn = async (text: string) => {
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            time: { created: Date.now() },
            model: { providerID: model.providerID, modelID: model.id },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: user.id,
            type: "text",
            kind: "user_content",
            text,
          })
          const assistant = Message.Assistant.parse({
            id: Identifier.ascending("message"),
            parentID: user.id,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            agent: "coding",
            path: { cwd: Instance.directory, root: Instance.worktree },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            modelID: model.id,
            providerID: model.providerID,
            time: { created: Date.now() },
          })
          await Session.updateMessage(assistant)
          const processor = SessionProcessor.create({
            assistantMessage: assistant,
            sessionID: session.id,
            model,
            abort: new AbortController().signal,
            retainAssistantForNextProviderStep: () => true,
          })
          return { user, assistant, processor }
        }

        // Earlier deployments exposed a different owner under the same public
        // name and enough now-retired tools to exhaust the former history cap.
        const archived = []
        for (let group = 0; group < 13; group++) {
          const { user, assistant } = await makeTurn("Earlier tools " + group)
          const activated = Array.from({ length: 5 }, (_, index) => {
            const n = group * 5 + index
            const name = n === 0 ? "browser_act" : "retired_" + n
            const ref = { ...platformToolRef(name), owner_ref: "archived-tools" }
            const definition = { name, description: "Archived tool", input_schema: { type: "object" }, strict: false }
            return {
              requested_ref: ref, executable_ref: ref, provider_name: name, definition,
              definition_digest: providerToolDefinitionDigest(definition),
              payload_chars: providerToolDefinitionChars(definition), payload_tokens: providerToolDefinitionTokens(definition),
            }
          })
          const prior = foldCapabilityRevealReceipts({
            occurrenceID: user.id, parts: [], baseDefinition: capabilityRevealBaseDefinitions([]),
          })
          const next = reduceCapabilityRevealCandidate({ prior, activated })
          const callID = Identifier.ascending("call")
          const receipt = createCapabilityRevealReceipt({
            occurrence_id: user.id, search_call_id: callID, prior_revision: 0, revision: 1,
            result_refs: next.activeRefs, activated, active_refs: next.activeRefs,
            active_definition_digest: next.definitionDigest,
            active_payload_chars: next.payloadChars, active_payload_tokens: next.payloadTokens,
          })
          await Session.updatePart({
            id: Identifier.ascending("part"), sessionID: session.id, messageID: assistant.id, type: "tool",
            tool: "capability_search", callID,
            state: {
              status: "completed", input: { exact_refs: next.activeRefs }, title: "Earlier tools", output: "Discovered",
              metadata: { [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: receipt },
              time: { start: Date.now() - 1, end: Date.now() },
            },
          })
          archived.push(user, assistant)
        }
        const turn1 = await makeTurn("Find deferred browser & web tools")
        const resolvedTurn1 = await resolveTestCapabilityTools({
          config,
          model,
          session,
          assistant: turn1.assistant,
          processor: turn1.processor,
          agent,
          agentID: "coding",
          messages: [],
        })
        const baseNames = Object.keys(resolvedTurn1.tools)
        const searchParams = CapabilitySearchInput.parse({ queries: ["browser_act", "webfetch"], limit: 3 })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: turn1.assistant.id,
          type: "tool",
          tool: "capability_search",
          callID: "call_cap_search_p03",
          state: { status: "running", input: searchParams, time: { start: Date.now() } },
        })
        await resolvedTurn1.tools.capability_search!.execute!(searchParams, {
          toolCallId: "call_cap_search_p03",
          messages: [],
          abortSignal: new AbortController().signal,
        })

        const turn2 = await makeTurn("Now use carried-forward tools without re-searching")
        const history = await Promise.all(
          [...archived, turn1.user, turn1.assistant, turn2.user].map((item) =>
            MessageStore.get({ sessionID: session.id, messageID: item.id }),
          ),
        )

        const carried = priorSessionRevealedCapabilities({
          messages: history,
          sessionID: session.id,
          agentID: "coding",
          occurrenceID: turn2.user.id,
        })
        const carriedNames = carried.map((item) => item.providerName)
        expect(carried.filter((item) => item.providerName === "browser_act").map((item) => item.executableRef.owner_ref))
          .toEqual(["archived-tools", "tool-registry"])

        const surfaceCache = createTurnToolSurfaceCache()
        const resolvedTurn2 = await SessionLoop.resolveTools({
          agent,
          agentID: "coding",
          model,
          session,
          processor: turn2.processor,
          messages: history,
          config,
          harnessGrants: resolvedTurn1.occurrence.grants,
          occurrenceID: turn2.user.id,
          surfaceCache,
        })
        const turn2Names = Object.keys(resolvedTurn2)
        expect(turn2Names.slice(0, baseNames.length)).toEqual(baseNames)
        expect(turn2Names).toContain("browser_act")

        // Per-message switch immediately narrows the carried-forward tool.
        const narrowed = await SessionLoop.resolveTools({
          agent,
          agentID: "coding",
          model,
          session,
          processor: turn2.processor,
          messages: history,
          config,
          tools: Object.fromEntries(carriedNames.map((name) => [name, false])),
          harnessGrants: resolvedTurn1.occurrence.grants,
          occurrenceID: turn2.user.id,
          surfaceCache,
        })
        expect(Object.keys(narrowed)).toEqual(baseNames)
      },
    })
  }, 30_000)

  test("P1-1: busy-session SessionHarnessDriver.submit({ type: 'user_turn', wait: false }) converges into SessionInbox and reflects in snapshot()", async () => {
    await using project = await memoryProject("p1-1-harness-driver-inbox-convergence")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Busy submit inbox convergence" })
        const activeUser = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "deep-convergence-provider", modelID: "deep-convergence-model" },
          time: { created: Date.now() },
        })
        await SessionStatus.set(session.id, { type: "streaming" }, { inputMessageID: activeUser.id })
        try {
          const driver = await SessionHarnessDriver.open(session.id)
          const submitted = await driver.submit({
            type: "user_turn",
            wait: false,
            parts: [{ type: "text", text: "Queue this follow-up cleanly into SessionInbox" }],
          })
          expect(submitted.opType).toBe("user_turn")
          expect(submitted.detail?.queuedInInbox).toBe(true)
          expect(submitted.detail?.itemID).toBeDefined()
          expect(submitted.detail?.position).toBe(0)

          const snap = await driver.snapshot()
          expect(snap.pendingInboxCount).toBe(1)
          expect(snap.pendingDirectMessageCount).toBe(0)

          const inboxState = SessionInbox.view(session.id)
          expect(inboxState.nextTurn).toHaveLength(1)
          expect(SessionInbox.literalText(inboxState.nextTurn[0]!.parts)).toBe(
            "Queue this follow-up cleanly into SessionInbox",
          )
        } finally {
          SessionInbox.clear({ sessionID: session.id, reason: "test_cleanup" })
          await SessionStatus.set(session.id, { type: "idle" }, { inputMessageID: activeUser.id })
          await SessionInboxRunner.waitForDrainForTest(session.id)
        }
      },
    })
  }, 30_000)

  test("P1-2: declarative BUILTIN_TOOL_MANIFEST covers every GlobalToolID and aligns permission, micro-compaction, and PTC derivations", () => {
    for (const id of GLOBAL_TOOL_IDS) {
      const entry = BUILTIN_TOOL_MANIFEST[id]
      expect(entry).toBeDefined()
      expect(typeof entry.observationOnly).toBe("boolean")
      expect(typeof entry.workspaceReadOnly).toBe("boolean")
      expect(typeof entry.microCompactionProtected).toBe("boolean")
    }

    // Permission workspace-read-only and serialization helpers match manifest directly.
    expect(MANIFEST_OBSERVATION_ONLY_BUILTINS.has("read")).toBe(true)
    expect(BUILTIN_TOOL_MANIFEST.memory.observationOnlyActions).toContain("search")
    expect(isWorkspaceReadOnlyBuiltin("glob", {})).toBe(true)
    expect(isWorkspaceReadOnlyBuiltin("edit", {})).toBe(false)
    expect(isWorkspaceSerializedBuiltin("edit", {})).toBe(true)
    expect(isWorkspaceSerializedBuiltin("glob", {})).toBe(false)

    expect(MANIFEST_MICRO_COMPACTION_PROTECTED_BUILTINS.has("skill")).toBe(true)
    expect(BUILTIN_TOOL_MANIFEST.read.ptcAccess).toBe("readonly")
    expect(BUILTIN_TOOL_MANIFEST.edit.ptcAccess).toBe("mutation_only")
    expect(BUILTIN_TOOL_MANIFEST.memory.ptcAccess).toBe("dual")
  })

  test("P1-3: ApplyPatchTool unconditionally enforces FileTime.assert on update/delete and auto_format_on_write controls tool-write formatting", async () => {
    await using project = await memoryProject("p1-3-apply-patch-and-auto-format")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.update({ permission_mode: "full_access" })
        const session = await Session.create({ kind: "assistant", title: "apply_patch FileTime & auto_format_on_write" })
        const targetFile = path.join(project.path, "demo.txt")
        await fs.writeFile(targetFile, "hello world\n", "utf8")

        const applyPatch = await ApplyPatchTool.init()
        const readTool = await ReadTool.init()
        const ctx = await makeToolCtx(session.id, ["read", "apply_patch"])

        // 1. Unread update fails closed with FileTime read-before-edit error.
        const updatePatch = [
          "*** Begin Patch",
          "*** Update File: demo.txt",
          "@@",
          "-hello world",
          "+hello opencorvus",
          "*** End Patch",
        ].join("\n")
        await expect(applyPatch.execute({ patchText: updatePatch }, ctx)).rejects.toThrow("You must read file")

        // 2. Unread delete also fails closed with FileTime read-before-edit error.
        const deletePatch = ["*** Begin Patch", "*** Delete File: demo.txt", "*** End Patch"].join("\n")
        await expect(applyPatch.execute({ patchText: deletePatch }, ctx)).rejects.toThrow("You must read file")

        // 3. Reading first unlocks apply_patch update cleanly.
        await readTool.execute({ filePath: targetFile }, ctx)
        await applyPatch.execute({ patchText: updatePatch }, ctx)
        expect(await fs.readFile(targetFile, "utf8")).toBe("hello opencorvus\n")

        // 4. External modification invalidates observed revision -> stale update fails closed.
        const futureTime = new Date(Date.now() + 5_000)
        await fs.writeFile(targetFile, "hello externally\n", "utf8")
        await fs.utimes(targetFile, futureTime, futureTime)
        const stalePatch = [
          "*** Begin Patch",
          "*** Update File: demo.txt",
          "@@",
          "-hello externally",
          "+hello stale",
          "*** End Patch",
        ].join("\n")
        await expect(applyPatch.execute({ patchText: stalePatch }, ctx)).rejects.toThrow("modified since it was last read")

        // 5. auto_format_on_write contract on tool_write trigger.
        const fmtTarget = path.join(project.path, "fmt.customfmt")
        await fs.writeFile(fmtTarget, "raw-content", "utf8")
        const authority = { kind: "host" as const, cwd: project.path }

        // Default unconfigured project: tool_write formatting is off.
        expect(await Format.file(fmtTarget, authority, { trigger: "tool_write" })).toBe(false)

        // Explicit formatter configured (auto_format_on_write omitted): tool_write formats the file.
        const formatterScript = path.join(project.path, "run-fmt.js")
        await fs.writeFile(
          formatterScript,
          `const fs = require("node:fs"); const p = process.argv[2]; fs.writeFileSync(p, fs.readFileSync(p, "utf8").toUpperCase());`,
          "utf8",
        )
        await Config.updateProjectPatch({
          formatter: {
            customfmt: {
              command: [process.execPath, formatterScript, "$FILE"],
              extensions: [".customfmt"],
            },
          },
        })
        expect(await Format.file(fmtTarget, authority, { trigger: "tool_write" })).toBe(true)
        expect(await fs.readFile(fmtTarget, "utf8")).toBe("RAW-CONTENT")

        // Explicit auto_format_on_write: false suppresses tool_write formatting even when formatter is configured.
        await fs.writeFile(fmtTarget, "second-raw", "utf8")
        await Config.updateProjectPatch({ auto_format_on_write: false })
        expect(await Format.file(fmtTarget, authority, { trigger: "tool_write" })).toBe(false)
        expect(await fs.readFile(fmtTarget, "utf8")).toBe("second-raw")
      },
    })
  }, 30_000)

  test("P2-1 & P2-2: flattened AgentLoop (onTermination + linear afterStep) drives multi-step convergence and MemoryInjection renders a single unified Memory Policy", async () => {
    const terminationEvents: TurnStepTermination[] = []
    let executedSteps = 0
    const model = mockModel(32_000)
    const userMsg: Message.WithParts = {
      info: {
        id: "msg_u_p21",
        sessionID: "ses_p21",
        role: "user",
        author: "user",
        agent: "coding",
        model: { providerID: model.providerID, modelID: model.id },
        time: { created: Date.now() },
      } as Message.User,
      parts: [
        {
          id: "prt_u_p21",
          sessionID: "ses_p21",
          messageID: "msg_u_p21",
          type: "text",
          text: "verify flattened agent loop",
        } as Message.TextPart,
      ],
    }

    const adapter = preparedCycle<string>([userMsg], {
      async resolveTurnConfig() {
        return {
          agentID: "coding",
          maxSteps: 3,
          model,
          config: {} as Config.Info,
        }
      },
      async beforeTurn({ stepInput }): Promise<PreparedTurnStep> {
        executedSteps += 1
        return {
          assistantMessageID: `msg_a_${stepInput.step}`,
          tools: {},
          async buildPrompt() {
            return {
              system: ["base system"],
              systemLabels: ["base"],
              modelMessages: [{ role: "user", content: "verify flattened agent loop" }],
            }
          },
          async executeProviderStep() {
            return { disposition: stepInput.step === 1 ? "compact" : "stop" }
          },
          async readPostStepMessages() {
            return [userMsg]
          },
          async onTermination(event) {
            terminationEvents.push(event)
          },
        }
      },
      async afterStep({ step, turn }) {
        if (turn === "continue" && step === 1) {
          return { kind: "continue", resetStep: false }
        }
        return { kind: "stop", result: `done-at-step-${step}` }
      },
    })

    const cycleResult = await AgentLoop.runTurnCycle<string>({
      sessionID: "ses_p21",
      abort: new AbortController().signal,
      adapter,
    })

    expect(cycleResult.outcome).toBe("stop")
    expect(cycleResult.result).toBe("done-at-step-2")
    expect(executedSteps).toBe(2)
    expect(terminationEvents).toHaveLength(1)
    expect(terminationEvents[0]).toMatchObject({ kind: "reactive_compaction" })

    // P2-2: Unified single "## Memory Policy" section when workspace memory is present.
    await using project = await memoryProject("p2-2-unified-memory-policy")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Unified Memory Policy" })
        await MemoryInjection.appendWorkspaceMemoryEntry({
          entry: "Prefer deterministic unit tests",
          workspaceRoot: project.path,
        })
        const rendered = await MemoryInjection.systemPromptSection({
          projectID: Instance.project.id,
          sessionID: session.id,
          memoryToolAvailable: true,
          workspaceRoot: project.path,
        })
        expect(rendered).not.toBeNull()
        const policyHeadingMatches = rendered!.match(/^## Memory Policy$/gm) ?? []
        expect(policyHeadingMatches).toHaveLength(1)
        expect(rendered!).toContain("Prefer deterministic unit tests")
        expect(rendered!).toContain("never organize Project `MEMORY.MD` yourself")
      },
    })
  }, 30_000)

  test("P2-3A & P2-3B: GET /session/:sessionID/harness/stream delivers live HarnessLiveEvent SSE via Plugin.openHarnessPort, and Windows Low-Integrity sandbox blocks kernel writes", async () => {
    await using project = await memoryProject("p2-3-harness-sse-and-windows-sandbox")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.update({ permission_mode: "full_access" })
        const session = await Session.create({ kind: "assistant", title: "HarnessPort SSE & Windows Sandbox" })

        // Verify Plugin.openHarnessPort serves live SSE through the Hono route.
        const app = new Hono()
        app.onError((error, c) => serverErrorResponse(error, c))
        app.route("/session", SessionRoutes())

        const endpoint = `http://localhost/session/${session.id}/harness/stream`
        for (const cursor of ["", "%20", "2.5", "-1", "1&afterSeq=2"]) {
          const invalid = await app.request(`${endpoint}?follow=false&afterSeq=${cursor}`)
          expect(invalid.status).toBe(400)
          expect(await invalid.json()).toMatchObject({ data: { message: "Request validation failed" } })
        }

        const controller = new AbortController()
        const response = await app.request(
          `${endpoint}?follow=true&stopWhenIdle=false`,
          { signal: controller.signal },
        )
        expect(response.status).toBe(200)
        expect(response.headers.get("content-type")).toContain("text/event-stream")

        const reader = response.body!.getReader()
        const decoder = new TextDecoder()
        const receivedPayloads: Array<{ type: string; delta?: string }> = []

        const emitPromise = (async () => {
          await Bun.sleep(60)
          await Bus.publish(Message.Event.PartDelta, {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            partID: Identifier.ascending("part"),
            partType: "text",
            field: "text",
            delta: "streamed-via-harness-port",
            value: "streamed-via-harness-port",
          })
        })()

        let buffer = ""
        const deadline = Date.now() + 8_000
        while (Date.now() < deadline && !receivedPayloads.some((item) => item.delta === "streamed-via-harness-port")) {
          const chunk = await Promise.race([
            reader.read(),
            Bun.sleep(500).then(() => ({ done: false as const, value: undefined })),
          ])
          if (chunk.done) break
          if (chunk.value) {
            buffer += decoder.decode(chunk.value, { stream: true })
            const frames = buffer.split("\n\n")
            buffer = frames.pop() ?? ""
            for (const frame of frames) {
              const dataLine = frame
                .split("\n")
                .find((line) => line.startsWith("data:"))
                ?.slice(5)
                .trim()
              if (!dataLine) continue
              try {
                receivedPayloads.push(JSON.parse(dataLine))
              } catch {
                // Ignore non-JSON keepalives.
              }
            }
          }
        }
        await emitPromise
        controller.abort()
        await reader.cancel().catch(() => undefined)

        expect(receivedPayloads.some((item) => item.type === "text_delta" && item.delta === "streamed-via-harness-port")).toBe(true)

        // P2-3B: Verify real Windows kernel Low-Integrity read-only + Restricted-Token enforcement via BashTool.
        const winBackend = Sandbox.detectBackend({ platform: "win32" })
        expect(winBackend.backend).toBe("windows-restricted-token")
        expect(winBackend.kernelReadOnlyIsolation).toBe(true)

        const winReadOnlyPolicy = Sandbox.resolvePolicy(project.path, {
          securityPreset: "read-only",
          env: {},
          backend: winBackend,
        })
        expect(Sandbox.describeEnforcement(winReadOnlyPolicy, winBackend)).toMatchObject({
          backend: "windows-restricted-token",
          fileWriteEnforcement: "read-only",
          shellFilesystemEnforcement: "kernel-read-only",
          degradedShellOnHost: false,
        })

        if (process.platform === "win32") {
          const readableFile = path.join(project.path, "readonly-probe.txt")
          await fs.writeFile(readableFile, "只读文件 🪶", "utf8")

          await Config.updateProjectPatch({
            permission_mode: "full_access",
            sandbox: { mode: "read-only", allow_network: false },
          })
          const bash = await BashTool.init()
          const bashCtx = await makeToolCtx(session.id, ["bash"])

          const command = "Get-Content -Encoding UTF8 -LiteralPath readonly-probe.txt"
          const native = path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
          const config = await Config.get()
          expect(bash.description).toContain(native)
          expect((await SystemPrompt.environment(mockModel(), { sessionID: session.id, config }))[0]).toContain(native)
          const descriptor = await permissionDescriptor(
            { providerKind: "builtin", providerID: "bash", toolName: "bash", args: { command } },
            config,
          )
          expect(descriptor?.scope.resource).toMatchObject({ shell: Filesystem.normalizePath(native), parse_mode: "ast" })

          const ordinary = Shell.acceptable()
          const peer = /^bash(?:\.exe)?$/i.test(path.basename(ordinary))
            ? await ProcessSupervisor.spawnHostShell({
                shell: ordinary, command: "printf ready; read -r done", cwd: project.path, stdin: "pipe",
              })
            : undefined
          try {
            if (peer) {
              const ready = new Promise<string>((resolve) => peer.stdout!.once("data", (data) => resolve(String(data))))
              expect(await Promise.race([ready, peer.exited])).toBe("ready")
            }
            const readRes = await bash.execute({ command, description: "Read UTF-8 alongside ordinary Bash" }, bashCtx)
            expect(readRes.metadata.exit).toBe(0)
            expect(readRes.output).toContain("只读文件 🪶")
          } finally {
            if (peer) await ProcessSupervisor.disposeAndWaitForExit(peer, "concurrent ordinary Bash check complete")
          }

          const writeRes = await bash.execute(
            { command: `Set-Content -LiteralPath kernel-blocked-write.txt -Value blocked`, description: "Attempt kernel-blocked write under Low-Integrity" },
            bashCtx,
          )
          expect(writeRes.metadata.exit).toBe(1)
          expect(writeRes.output).toContain("PermissionDenied")
          await expect(bash.execute(
            { command: "Get-Content readonly-probe.txt", description: "Require console isolation", tty: true },
            bashCtx,
          )).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE", mode: "read-only" })
        }
      },
    })
  }, 45_000)
})
