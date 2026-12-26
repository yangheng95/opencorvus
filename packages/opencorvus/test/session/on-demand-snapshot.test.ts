import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { Config } from "../../src/config/config"
import { Identifier } from "../../src/id/id"
import { isWorkspaceReadOnlyBuiltin } from "../../src/permission/invocation"
import { Instance } from "../../src/project/instance"
import type { Provider } from "../../src/provider/provider"
import { Session } from "../../src/session"
import type { LLM } from "../../src/session/llm"
import { Message } from "../../src/session/message"
import { MessageStore } from "../../src/session/message-store"
import { SessionProcessor } from "../../src/session/processor"
import { SessionSummary } from "../../src/session/summary"
import { Snapshot } from "../../src/snapshot"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"
import type { processorStream } from "../fixture/stream-event"
import type { LocalStream } from "../fixture/prepared-stream"

type ProcessorEvents = Awaited<ReturnType<Parameters<typeof processorStream>[0]>>["stream"]
type SnapshotEvent = (ProcessorEvents extends AsyncIterable<infer Event> ? Event : never) | { type: "start-step" }

// Snapshot coverage also drives the step boundary after prepareStep.
function mockSnapshotStream(run: (input: LLM.StreamInput) => Promise<{ stream: AsyncIterable<SnapshotEvent> }>) {
  return mockPreparedStream(run as LocalStream)
}

function providerModel(): Provider.Model {
  return {
    id: "on-demand-snapshot-model",
    providerID: "on-demand-snapshot-provider",
    name: "On-Demand Snapshot Model",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: "on-demand-snapshot", npm: "@ai-sdk/anthropic" },
    options: {},
  } as Provider.Model
}

async function createAssistantFixture(directory: string, title: string) {
  await fs.mkdir(path.join(directory, ".opencorvus"), { recursive: true })
  await fs.writeFile(path.join(directory, ".opencorvus", "opencorvus.jsonc"), JSON.stringify({ snapshot: true }))
  const model = providerModel()
  const config = await Config.get()
  const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
  const agent = sessionRuntimeFromNativeAgent(nativeAgent)
  const session = await Session.create({ kind: "assistant", title })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    role: "user",
    author: "coding",
    agent: "coding",
    time: { created: Date.now() },
    model: { providerID: model.providerID, modelID: model.id },
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    parentID: user.id,
    sessionID: session.id,
    role: "assistant",
    author: "coding",
    agent: "coding",
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: model.id,
    providerID: model.providerID,
    time: { created: Date.now() },
  })
  if (assistant.role !== "assistant") throw new Error("Expected a persisted assistant reply")
  if (user.role !== "user") throw new Error("Expected a persisted user prompt")
  return { model, agent, session, user, assistant }
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("On-demand Snapshot and SessionSummary in SessionProcessor", () => {
  test("isWorkspaceReadOnlyBuiltin classifies built-in read-only tools and conservatively marks mutating or external tools", () => {
    const cases: Array<[string, unknown, boolean]> = [
      ["read", { filePath: "README.md" }, true],
      ["glob", { pattern: "*.ts" }, true],
      ["search_code", { pattern: "Snapshot" }, true],
      ["list", { path: "." }, true],
      ["code_intel", { operation: "hover" }, true],
      ["skill", { name: "pdf" }, true],
      ["mission_skill", { name: "analysis" }, true],
      ["webfetch", { url: "https://example.com" }, true],
      ["websearch", { query: "opencorvus" }, true],
      ["external_code_search", { query: "quickjs" }, true],
      ["run_script", { code: "return 1" }, true],
      ["browser_preview_capture", {}, true],
      ["browser_preview_capture_interaction_state", {}, true],
      ["memory", { action: "session_read" }, true],
      ["memory", { action: "project_read" }, true],
      ["memory", { action: "search" }, true],
      ["memory", { action: "list" }, true],
      ["memory", { action: "write" }, false],
      ["process", { action: "list" }, true],
      ["process", { action: "output", process_id: "p1" }, true],
      ["process", { action: "stop", process_id: "p1" }, false],
      ["schedule", { action: "list" }, true],
      ["schedule", { action: "create" }, false],
      ["skill_market", { action: "search" }, true],
      ["skill_market", { action: "install", id: "demo" }, false],
      ["edit", { filePath: "a.ts" }, false],
      ["write", { filePath: "a.ts", content: "x" }, false],
      ["bash", { command: "echo hi" }, false],
      ["delegate_agent", { prompt: "hi" }, false],
      ["custom_mcp_tool", {}, false],
    ]

    expect(cases.map(([name, args]) => [name, args, isWorkspaceReadOnlyBuiltin(name, args)])).toEqual(cases)
  })

  test("pure text step persists its canonical boundaries and completed answer", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { model, agent, session, user, assistant } = await createAssistantFixture(project.path, "Pure text step")
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })

        const streamSpy = mockSnapshotStream(async (streamInput) => {
          return {
            stream: (async function* () {
              yield { type: "start" }
              await streamInput.prepareStep?.({ stepNumber: 0 } as never)
              yield { type: "start-step" }
              yield { type: "text-start", id: "txt_1" }
              yield { type: "text-delta", id: "txt_1", text: "Direct answer without workspace edits." }
              yield { type: "text-end", id: "txt_1" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 8, totalTokens: 18 },
              }
              yield {
                type: "finish",
                finishReason: "stop",
                totalUsage: { inputTokens: 10, outputTokens: 8, totalTokens: 18 },
              }
            })(),
          }
        })

        try {
          const outcome = await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })
          expect({ outcome, error: assistant.error }).toEqual({ outcome: "continue", error: undefined })

          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          expect({
            finish: persisted.info.role === "assistant" ? persisted.info.finish : undefined,
            partTypes: persisted.parts.map((part) => part.type),
            text: persisted.parts.find((part) => part.type === "text")?.text,
          }).toEqual({
            finish: "stop",
            partTypes: ["step-start", "text", "step-finish"],
            text: "Direct answer without workspace edits.",
          })
        } finally {
          streamSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("read-only tool step publishes completed Read and Memory results", async () => {
    await using project = await memoryProject()
    const targetFile = path.join(project.path, "notes.txt")
    await fs.writeFile(targetFile, "hello read-only step\n")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { model, agent, session, user, assistant } = await createAssistantFixture(
          project.path,
          "Read-only tool step",
        )
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })


        const readTool = {
          execute: async (input: { filePath: string }) => {
            const content = await fs.readFile(input.filePath, "utf8")
            return { title: "Read notes.txt", output: content, metadata: {} }
          },
        }
        const memoryTool = {
          execute: async (input: { action: string }) => ({
            title: `Memory ${input.action}`,
            output: "session-memory-ok",
            metadata: {},
          }),
        }

        const streamSpy = mockSnapshotStream(async (streamInput) => {
          return {
            stream: (async function* () {
              yield { type: "start" }
              await streamInput.prepareStep?.({ stepNumber: 0 } as never)
              yield { type: "start-step" }

              const readInput = { filePath: targetFile }
              const memInput = { action: "session_read" }
              yield { type: "tool-call", toolCallId: "call_read", toolName: "read", input: readInput }
              yield { type: "tool-call", toolCallId: "call_mem", toolName: "memory", input: memInput }
              yield {
                type: "finish-step",
                finishReason: "tool-calls",
                usage: { inputTokens: 12, outputTokens: 10, totalTokens: 22 },
              }
              yield {
                type: "finish",
                finishReason: "tool-calls",
                totalUsage: { inputTokens: 12, outputTokens: 10, totalTokens: 22 },
              }
            })(),
          }
        })

        try {
          const outcome = await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: { read: readTool as never, memory: memoryTool as never },
            model,
          })
          expect({ outcome, error: assistant.error }).toEqual({ outcome: "continue", error: undefined })

          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          const completedTools = persisted.parts
            .filter((part): part is Message.ToolPart => part.type === "tool")
            .map((part) => ({
              tool: part.tool,
              status: part.state.status,
              output: part.state.status === "completed" ? part.state.output : undefined,
            }))

          expect({
            completedTools,
          }).toEqual({
            completedTools: [
              { tool: "read", status: "completed", output: "hello read-only step\n" },
              { tool: "memory", status: "completed", output: "session-memory-ok" },
            ],
          })
        } finally {
          streamSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("mutating step captures the parallel writes in one patch and persisted file differences", async () => {
    await using project = await memoryProject()
    const fileA = path.join(project.path, "a.txt")
    const fileB = path.join(project.path, "b.txt")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { model, agent, session, user, assistant } = await createAssistantFixture(
          project.path,
          "Mutating then read-only step",
        )
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort,
          retainAssistantOnToolContinuation: true,
          retainAssistantForNextProviderStep: () => true,
        })

        const lateFile = path.join(project.path, "written-after-finish.txt")
        const trackSpy = spyOn(Snapshot, "track")
        const patch = Snapshot.patch
        const patchSpy = spyOn(Snapshot, "patch").mockImplementation(async (...args) => {
          await fs.writeFile(lateFile, "independent\n")
          return patch(...args)
        })
        const summarizeSpy = spyOn(SessionSummary, "summarize")

        const writeTool = {
          execute: async (input: { filePath: string; content: string }) => {
            await fs.writeFile(input.filePath, input.content)
            return { title: `Wrote ${path.basename(input.filePath)}`, output: "ok", metadata: {} }
          },
        }

        let streamStep = 0
        const streamSpy = mockSnapshotStream(async (streamInput) => {
          const currentStep = streamStep++
          return {
            stream: (async function* () {
              yield { type: "start" }
              if (currentStep === 0) {
                // Step 1: Two concurrent write calls should trigger exactly ONE pre-mutation Snapshot.track().
                await streamInput.prepareStep?.({ stepNumber: 0 } as never)
                yield { type: "start-step" }
                const inputA = { filePath: fileA, content: "alpha\n" }
                const inputB = { filePath: fileB, content: "beta\n" }
                yield { type: "tool-call", toolCallId: "call_write_a", toolName: "write", input: inputA }
                yield { type: "tool-call", toolCallId: "call_write_b", toolName: "write", input: inputB }
                yield {
                  type: "finish-step",
                  finishReason: "tool-calls",
                  usage: { inputTokens: 15, outputTokens: 12, totalTokens: 27 },
                }
                yield {
                  type: "finish",
                  finishReason: "tool-calls",
                  totalUsage: { inputTokens: 15, outputTokens: 12, totalTokens: 27 },
                }
                return
              }
              // Step 2: Pure text follow-up step should trigger ZERO Snapshot/SessionSummary calls.
              await streamInput.prepareStep?.({ stepNumber: 1 } as never)
              yield { type: "start-step" }
              yield { type: "text-start", id: "txt_done" }
              yield { type: "text-delta", id: "txt_done", text: "Both files written." }
              yield { type: "text-end", id: "txt_done" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
              }
              yield {
                type: "finish",
                finishReason: "stop",
                totalUsage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
              }
            })(),
          }
        })

        try {
          const outcome1 = await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: { write: writeTool as never },
            model,
          })
          expect({ outcome: outcome1, finish: assistant.finish, error: assistant.error }).toEqual({
            outcome: "continue",
            finish: "tool-calls",
            error: undefined,
          })
          const outcome = await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: await Message.toModelMessages(await Session.messages({ sessionID: session.id }), model),
            tools: { write: writeTool as never },
            model,
          })
          expect({ outcome, error: assistant.error }).toEqual({ outcome: "continue", error: undefined })

          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          const stepStarts = persisted.parts.filter((part) => part.type === "step-start")
          const stepFinishes = persisted.parts.filter((part) => part.type === "step-finish")
          const patches = persisted.parts.filter((part) => part.type === "patch")
          const summaryDiff = await SessionSummary.readDiff(session.id)

          expect(await fs.readFile(fileA, "utf8")).toBe("alpha\n")
          expect(await fs.readFile(fileB, "utf8")).toBe("beta\n")
          expect(await fs.readFile(lateFile, "utf8")).toBe("independent\n")
          expect({
            telemetry: {
              track: trackSpy.mock.calls.length,
              patch: patchSpy.mock.calls.length,
              summarize: summarizeSpy.mock.calls.length,
            },
            stepStartHasSnapshot: stepStarts.map((part) => Boolean(part.snapshot)),
            stepFinishHasSnapshot: stepFinishes.map((part) => Boolean(part.snapshot)),
            step1HashesDistinct:
              Boolean(patches[0]?.hash) &&
              Boolean(stepFinishes[0]?.snapshot) &&
              patches[0]?.hash !== stepFinishes[0]?.snapshot,
            patchCount: patches.length,
            patchBasenames: patches[0]?.files.map((file) => path.basename(file)).sort(),
            summaryFiles: summaryDiff
              .map((entry) => ({
                file: entry.file,
                status: entry.status,
                before: entry.before,
                after: entry.after,
                additions: entry.additions,
                deletions: entry.deletions,
              }))
              .sort((left, right) => left.file.localeCompare(right.file)),
          }).toEqual({
            telemetry: { track: 1, patch: 1, summarize: 1 },
            stepStartHasSnapshot: [false, false],
            stepFinishHasSnapshot: [true, false],
            step1HashesDistinct: true,
            patchCount: 1,
            patchBasenames: ["a.txt", "b.txt"],
            summaryFiles: [
              { file: "a.txt", status: "added", before: "", after: "alpha\n", additions: 1, deletions: 0 },
              { file: "b.txt", status: "added", before: "", after: "beta\n", additions: 1, deletions: 0 },
            ],
          })
          expect(patchSpy.mock.calls[0]).toEqual([patches[0]!.hash, stepFinishes[0]!.snapshot])
          await Snapshot.revert(patches)
          expect(await fs.readFile(lateFile, "utf8")).toBe("independent\n")
        } finally {
          streamSpy.mockRestore()
          trackSpy.mockRestore()
          patchSpy.mockRestore()
          summarizeSpy.mockRestore()
        }
      },
    })
  }, 60_000)
})
