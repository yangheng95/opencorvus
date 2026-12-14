import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import http from "node:http"
import { once } from "node:events"
import os from "node:os"
import path from "node:path"
import { tool } from "ai"
import z from "zod"
import { RUNTIME_CONTEXT_METADATA_KEY, RuntimeContextMetadataSchema } from "@opencorvus-ai/transport-protocol"
import { Config } from "@/config/config"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { shellCommandAnalysis } from "@/permission/shell-scope"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import {
  composeRuntimeProfile,
  ExtensionHost,
  registerRuntimeProfile,
  unregisterRuntimeProfile,
} from "@/runtime/extension-host"
import { HarnessOpSchema } from "@/runtime/harness-protocol"
import { createToolExecutionBatchMonitor, executeCollectedToolCalls } from "@/runtime/tool-pipeline"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { InstructionPrompt } from "@/session/instruction"
import type { Message } from "@/session/message"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { detectPersistentShellFlavor } from "@/shell/persistent-shell"
import { Shell } from "@/shell/shell"
import { BashTool } from "@/tool/bash"
import { exaMcpCall } from "@/tool/exa-mcp"
import { bindToolExecutionMode } from "@/tool/execution-mode"
import { Tool } from "@/tool/tool"
import { executeWebFetch } from "@/tool/webfetch"
import { Filesystem } from "@/util/filesystem"
import { startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function makeModel(contextLimit = 20_000) {
  return {
    id: "coherence-test-model",
    providerID: "coherence-test",
    name: "coherence-test-model",
    api: {
      id: "coherence-test-model",
      url: "http://127.0.0.1:1/v1",
      npm: "@ai-sdk/openai-compatible",
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: contextLimit, output: 2_000 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  } as any
}

function makeCompletedToolPart(input: {
  sessionID: string
  messageID: string
  tool: string
  callID: string
  args: Record<string, unknown>
  output: string
  metadata?: Record<string, unknown>
}): Message.ToolPart {
  return {
    id: Identifier.ascending("part"),
    sessionID: input.sessionID,
    messageID: input.messageID,
    type: "tool",
    callID: input.callID,
    tool: input.tool,
    state: {
      status: "completed",
      input: input.args,
      output: input.output,
      title: input.tool,
      metadata: input.metadata ?? {},
      time: { start: Date.now() - 100, end: Date.now() - 50 },
    },
  }
}

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = fn()
    if (value) return value
    await Bun.sleep(20)
  }
  throw new Error(`Condition did not settle within ${timeoutMs}ms`)
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Logic Coherence and Subtraction", () => {
  test("Pillar 1: Observation micro-compactor folds cold bash, process, and MCP tool outputs while preserving instruction and runtime-context tools", async () => {
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("bash", { command: "ls -la" })).toBe(true)
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("process", { action: "read" })).toBe(true)
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("mcp_github_list_issues", {})).toBe(true)
    expect(
      SessionObservationMicroCompactor.isMicroCompactableObservationTool("run_script", { allow_mutations: true }),
    ).toBe(true)
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("edit", {})).toBe(true)
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("skill", {})).toBe(false)
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("capability_search", {})).toBe(false)
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("todo", {})).toBe(false)
    expect(SessionObservationMicroCompactor.isMicroCompactableObservationTool("memory", {})).toBe(false)

    await using project = await memoryProject("coherence-p1-microcompaction")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "P1 microcompaction" })
        const bigBashOutput = `BASH_HEAD\n${"x".repeat(12_000)}\nBASH_TAIL`
        const bigMcpOutput = `MCP_HEAD\n${"y".repeat(12_000)}\nMCP_TAIL`
        const bigSkillOutput = `SKILL_INSTRUCTIONS\n${"s".repeat(12_000)}\nSKILL_END`
        const bigCalendarBashOutput = `CALENDAR_BASH\n${"c".repeat(12_000)}\nCALENDAR_END`

        const makeUserMsg = (text: string): Message.WithParts => {
          const id = Identifier.ascending("message")
          return {
            info: {
              id,
              sessionID: session.id,
              role: "user",
              author: "user",
              time: { created: Date.now() },
              agent: "coding",
              model: { providerID: "coherence-test", modelID: "coherence-test-model" },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: id,
                type: "text",
                text,
              },
            ],
          }
        }

        const makeAssistantWithTools = (parentID: string, parts: Message.Part[]): Message.WithParts => {
          const id = Identifier.ascending("message")
          for (const part of parts) part.messageID = id
          return {
            info: {
              id,
              sessionID: session.id,
              role: "assistant",
              parentID,
              mode: "coding",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              modelID: "coherence-test-model",
              providerID: "coherence-test",
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: Date.now() },
            },
            parts,
          }
        }

        const u1 = makeUserMsg("Run diagnostics and load skill")
        const bashPart = makeCompletedToolPart({
          sessionID: session.id,
          messageID: "pending",
          tool: "bash",
          callID: "call_bash_cold",
          args: { command: "bun test" },
          output: bigBashOutput,
        })
        const mcpPart = makeCompletedToolPart({
          sessionID: session.id,
          messageID: "pending",
          tool: "mcp_docs_search",
          callID: "call_mcp_cold",
          args: { query: "harness" },
          output: bigMcpOutput,
        })
        const skillPart = makeCompletedToolPart({
          sessionID: session.id,
          messageID: "pending",
          tool: "skill",
          callID: "call_skill_cold",
          args: { name: "audit" },
          output: bigSkillOutput,
        })
        const calendarBashPart = makeCompletedToolPart({
          sessionID: session.id,
          messageID: "pending",
          tool: "bash",
          callID: "call_calendar_bash",
          args: { command: "date" },
          output: bigCalendarBashOutput,
          metadata: {
            [RUNTIME_CONTEXT_METADATA_KEY]: RuntimeContextMetadataSchema.parse({
              version: 1,
              kind: "calendar",
              snapshot: "Today's date: Mon Dec 14 2026",
            }),
          },
        })
        const a1 = makeAssistantWithTools(u1.info.id, [bashPart, mcpPart, skillPart, calendarBashPart])
        const u2 = makeUserMsg("Recent turn 2")
        const a2 = makeAssistantWithTools(u2.info.id, [
          {
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: "pending",
            type: "text",
            text: "Working on recent turn 2",
          },
        ])
        const u3 = makeUserMsg("Recent turn 3")
        const a3 = makeAssistantWithTools(u3.info.id, [
          {
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: "pending",
            type: "text",
            text: "Working on recent turn 3",
          },
        ])

        const result = SessionObservationMicroCompactor.applyToMessages({
          sessionID: session.id,
          messages: [u1, a1, u2, a2, u3, a3],
          model: makeModel(20_000),
          config: await Config.get(),
          systemTokens: 1_000,
        })

        expect(result.newlyMaskedCount).toBe(2)
        expect(result.totalMaskedCount).toBe(2)
        expect(result.charsSavedThisBatch).toBeGreaterThan(15_000)

        const projectedA1 = result.messages[1]!
        const projectedBash = projectedA1.parts.find((p) => p.id === bashPart.id) as Message.ToolPart
        const projectedMcp = projectedA1.parts.find((p) => p.id === mcpPart.id) as Message.ToolPart
        const projectedSkill = projectedA1.parts.find((p) => p.id === skillPart.id) as Message.ToolPart
        const projectedCalendar = projectedA1.parts.find((p) => p.id === calendarBashPart.id) as Message.ToolPart

        expect(projectedBash.contextPruning?.charsBefore).toBe(bigBashOutput.length)
        expect(projectedBash.contextPruning?.charsAfter).toBeLessThan(bigBashOutput.length)
        expect(projectedMcp.contextPruning?.charsBefore).toBe(bigMcpOutput.length)
        expect(projectedMcp.contextPruning?.charsAfter).toBeLessThan(bigMcpOutput.length)
        expect(projectedSkill.state.status === "completed" && projectedSkill.state.output).toBe(bigSkillOutput)
        expect(projectedCalendar.state.status === "completed" && projectedCalendar.state.output).toBe(
          bigCalendarBashOutput,
        )

        const persistedReceipts = SessionObservationMicroCompactor.loadLatchedReceipts(session.id)
        expect(persistedReceipts.size).toBe(2)
        expect(persistedReceipts.has(bashPart.id)).toBe(true)
        expect(persistedReceipts.has(mcpPart.id)).toBe(true)
      },
    })
  }, 30_000)

  test("Pillar 2: Host web tools enforce explicit Sandbox network lockdown, domain allowlist, and post-redirect checks", async () => {
    const blockedServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("secret host payload")
    })
    blockedServer.listen(0, "127.0.0.1")
    await once(blockedServer, "listening")
    const blockedAddr = blockedServer.address() as { port: number }

    const allowedServer = http.createServer((req, res) => {
      if (req.url === "/redirect-disallowed") {
        res.writeHead(302, { location: `http://localhost:${blockedAddr.port}/secret` })
        res.end()
        return
      }
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("allowed sandbox response")
    })
    allowedServer.listen(0, "127.0.0.1")
    await once(allowedServer, "listening")
    const allowedAddr = allowedServer.address() as { port: number }

    try {
      await using project = await memoryProject("coherence-p2-sandbox-network")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "P2 sandbox network" })
          const executionAuthority = await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          })
          const makeCtx = (callID: string): Tool.Context => ({
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID,
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["webfetch", "websearch"], []),
            metadata() {},
          })

          // 1. Explicit allow_network: false blocks both webfetch and exaMcpCall with typed SANDBOX_NETWORK_DENIED.
          await Config.updateProjectPatch({ sandbox: { allow_network: false } })
          let fetchDenied: unknown
          try {
            await executeWebFetch(
              { url: `http://127.0.0.1:${allowedAddr.port}/ok`, format: "text" },
              makeCtx("call_wf_deny"),
            )
          } catch (error) {
            fetchDenied = error
          }
          expect(fetchDenied).toBeInstanceOf(Sandbox.SandboxNetworkDeniedError)
          expect((fetchDenied as { code?: string }).code).toBe("SANDBOX_NETWORK_DENIED")

          let exaDenied: unknown
          try {
            await exaMcpCall({
              name: "web_search_exa",
              arguments: { query: "sandbox check" },
              timeoutMs: 5_000,
              label: "Web search",
              executionAuthority,
            })
          } catch (error) {
            exaDenied = error
          }
          expect(exaDenied).toBeInstanceOf(Sandbox.SandboxNetworkDeniedError)
          expect((exaDenied as { code?: string; hostname?: string }).code).toBe("SANDBOX_NETWORK_DENIED")
          expect((exaDenied as { hostname?: string }).hostname).toBe("mcp.exa.ai")

          // 2. Explicit allowed_domains permits matching host, denies other hosts, and denies redirects to other hosts.
          await Config.updateProjectPatch({
            sandbox: { allow_network: false, allowed_domains: ["127.0.0.1"] },
          })
          const okResult = await executeWebFetch(
            { url: `http://127.0.0.1:${allowedAddr.port}/ok`, format: "text" },
            makeCtx("call_wf_allow"),
          )
          expect(okResult.output).toContain("allowed sandbox response")

          let nonAllowlistedError: unknown
          try {
            await executeWebFetch(
              { url: `http://localhost:${blockedAddr.port}/secret`, format: "text" },
              makeCtx("call_wf_other_host"),
            )
          } catch (error) {
            nonAllowlistedError = error
          }
          expect(nonAllowlistedError).toBeInstanceOf(Sandbox.SandboxNetworkDeniedError)
          expect((nonAllowlistedError as { hostname?: string }).hostname).toBe("localhost")

          let redirectError: unknown
          try {
            await executeWebFetch(
              { url: `http://127.0.0.1:${allowedAddr.port}/redirect-disallowed`, format: "text" },
              makeCtx("call_wf_redirect"),
            )
          } catch (error) {
            redirectError = error
          }
          expect(redirectError).toBeInstanceOf(Sandbox.SandboxNetworkDeniedError)
          expect((redirectError as { hostname?: string }).hostname).toBe("localhost")

          // 3. Explicit sandbox.allow_network: true override succeeds even under security_preset: "read-only".
          await Config.updateProjectPatch({
            security_preset: "read-only",
            sandbox: { allow_network: true, allowed_domains: [] },
          })
          const overrideResult = await executeWebFetch(
            { url: `http://127.0.0.1:${allowedAddr.port}/ok`, format: "text" },
            makeCtx("call_wf_override"),
          )
          expect(overrideResult.output).toContain("allowed sandbox response")
        },
      })
    } finally {
      blockedServer.close()
      allowedServer.close()
    }
  }, 30_000)

  test("Pillar 3 & E2E: HarnessOpSchema enforces honest user_turn fields and SessionHarnessDriver wait:false streams a real multi-step tool turn end-to-end", async () => {
    const rejectedDeadSystem = HarnessOpSchema.safeParse({
      type: "user_turn",
      text: "hello",
      system: ["unsupported"],
    })
    expect(rejectedDeadSystem.success).toBe(false)

    const acceptedAsyncOp = HarnessOpSchema.parse({
      type: "user_turn",
      text: "hello async",
      wait: false,
    })
    expect(acceptedAsyncOp.type === "user_turn" && acceptedAsyncOp.wait).toBe(false)

    await using project = await memoryProject("coherence-p3-e2e-async-turn")
    const subdir = path.join(project.path, "packages", "feature-a")
    await fs.mkdir(subdir, { recursive: true })
    const subdirAgentsPath = path.join(subdir, "AGENTS.md")
    const targetFilePath = path.join(subdir, "notes.txt")
    await fs.writeFile(subdirAgentsPath, "SUBDIR_SENTINEL_RULE: Always check feature-a invariants.\n")
    await fs.writeFile(targetFilePath, "feature-a payload line 1\n")

    const provider = startControlledStreamingProvider({
      firstPromptToolCall: {
        name: "read",
        arguments: { filePath: targetFilePath },
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: "local-e2e/session-prompt-owner-model",
            provider: {
              "local-e2e": {
                name: "Local E2E Provider",
                npm: "@ai-sdk/openai-compatible",
                api: provider.apiURL,
                options: { apiKey: "test-key" },
                models: {
                  "session-prompt-owner-model": {
                    name: "session-prompt-owner-model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 8_192 },
                  },
                },
              },
            },
          })

          const session = await Session.create({ kind: "assistant", title: "P3 E2E Async Streaming" })
          const port = SessionHarnessDriver.open(session.id)
          const beforeSeq = (await port.snapshot()).latestSeq

          // Submit non-blocking user_turn (`wait: false`) while provider blocks release.
          const receipt = await port.submit({
            type: "user_turn",
            text: "Read notes.txt and report back",
            model: { providerID: "local-e2e", modelID: "session-prompt-owner-model" },
            wait: false,
          })
          expect(receipt.opType).toBe("user_turn")
          expect(receipt.detail?.pending).toBe(true)
          expect(receipt.detail?.role).toBe("user")
          expect(typeof receipt.detail?.messageID).toBe("string")

          const midFlightSnap = await port.snapshot()
          expect(midFlightSnap.busy).toBe(true)

          // Subscribe to cursor-resumable live event stream before releasing provider replies.
          const collectedEvents: Array<{ seq: number; kind: string }> = []
          const streamTask = (async () => {
            for await (const event of port.events({
              afterSeq: beforeSeq,
              follow: true,
              stopWhenIdle: true,
            })) {
              collectedEvents.push({ seq: event.seq, kind: event.kind })
            }
          })()

          // Wait for Step 1 request (tool call) and release it.
          const req1 = await waitFor(() => provider.promptRequests()[0])
          req1.release()

          // Wait for Step 2 request (after real ReadTool executed and loaded subdirectory AGENTS.md).
          const req2 = await waitFor(() => provider.promptRequests()[1])
          expect(JSON.stringify(req2.body)).toContain("feature-a payload line 1")
          expect(JSON.stringify(req2.body)).toContain("SUBDIR_SENTINEL_RULE")
          req2.release()

          await streamTask

          expect(collectedEvents.length).toBeGreaterThanOrEqual(2)
          for (let i = 1; i < collectedEvents.length; i += 1) {
            expect(collectedEvents[i]!.seq).toBeGreaterThan(collectedEvents[i - 1]!.seq)
          }
          expect(collectedEvents.some((ev) => ev.kind === "user_input")).toBe(true)
          expect(collectedEvents.some((ev) => ev.kind === "tool_call")).toBe(true)
          expect(collectedEvents.some((ev) => ev.kind === "tool_result")).toBe(true)
          expect(collectedEvents.some((ev) => ev.kind === "assistant_turn")).toBe(true)

          const finalSnap = await port.snapshot()
          expect(finalSnap.busy).toBe(false)
          const messages = await Session.messages({ sessionID: session.id })
          const assistantText = messages
            .filter((m) => m.info.role === "assistant")
            .flatMap((m) => m.parts)
            .filter((p): p is Message.TextPart => p.type === "text")
            .map((p) => p.text)
            .join("\n")
          expect(assistantText).toContain("provider reply 2")
        },
      })
    } finally {
      provider.server.stop(true)
    }
  }, 30_000)

  test("Pillar 4: InstructionPrompt enforces exact directory containment, root-to-cwd cascade ordering, and retry claim reset", async () => {
    const parentTmp = await fs.mkdtemp(path.join(os.tmpdir(), "oc-instr-root-"))
    const repoDir = path.join(parentTmp, "app")
    const siblingDir = path.join(parentTmp, "app-sibling")
    const subDir = path.join(repoDir, "packages", "core")
    const deepDir = path.join(subDir, "nested")
    await fs.mkdir(deepDir, { recursive: true })
    await fs.mkdir(siblingDir, { recursive: true })

    await fs.writeFile(path.join(repoDir, "AGENTS.md"), "ROOT_AGENTS_RULE\n")
    await fs.writeFile(path.join(subDir, "AGENTS.md"), "SUB_AGENTS_RULE\n")
    await fs.writeFile(path.join(deepDir, "AGENTS.md"), "DEEP_AGENTS_RULE\n")
    await fs.writeFile(path.join(deepDir, "index.ts"), "export const x = 1\n")
    await fs.writeFile(path.join(siblingDir, "AGENTS.md"), "SIBLING_OUTSIDE_RULE\n")
    await fs.writeFile(path.join(siblingDir, "outside.ts"), "export const y = 2\n")

    const runGit = (args: string[]) =>
      Bun.spawnSync(["git", ...args], {
        cwd: repoDir,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "OpenCorvus Test",
          GIT_AUTHOR_EMAIL: "test@opencorvus.local",
          GIT_COMMITTER_NAME: "OpenCorvus Test",
          GIT_COMMITTER_EMAIL: "test@opencorvus.local",
        },
      })
    expect(runGit(["init"]).exitCode).toBe(0)
    expect(runGit(["add", "."]).exitCode).toBe(0)
    expect(runGit(["commit", "-m", "initial"]).exitCode).toBe(0)

    try {
      // 1. Subdirectory resolution inside repoDir returns outer -> inner order and excludes sibling prefix dir.
      let repoProjectID = ""
      await Instance.provide({
        directory: repoDir,
        fn: async () => {
          repoProjectID = Instance.project.id
          const msgID = Identifier.ascending("message")
          const session = await Session.create({ kind: "assistant", title: "Nested directory rules" })
          const context = { sessionID: session.id, messageID: msgID, messages: [] }
          const resolvedNested = await InstructionPrompt.resolve(context, path.join(deepDir, "index.ts"))
          const resolvedSibling = await InstructionPrompt.resolve(context, path.join(siblingDir, "outside.ts"))
          expect([...resolvedNested, ...resolvedSibling].map((item) => Filesystem.normalizeForCompare(item.filepath))).toEqual([
            Filesystem.normalizeForCompare(path.join(subDir, "AGENTS.md")),
            Filesystem.normalizeForCompare(path.join(deepDir, "AGENTS.md")),
          ])

          // Clearing claims on retry restores subdirectory discovery for the same message.
          InstructionPrompt.clear(msgID)
          const reloadedAfterRetry = await InstructionPrompt.resolve(context, path.join(deepDir, "index.ts"))
          expect(reloadedAfterRetry.map((item) => Filesystem.normalizeForCompare(item.filepath))).toEqual([
            Filesystem.normalizeForCompare(path.join(subDir, "AGENTS.md")),
            Filesystem.normalizeForCompare(path.join(deepDir, "AGENTS.md")),
          ])
        },
      })

      // 4. systemPaths() lists root AGENTS.md before nested cwd AGENTS.md when subDir is mounted under repoDir worktree.
      await Project.addSandbox(repoProjectID, subDir)
      await Instance.provide({
        directory: subDir,
        fn: async () => {
          expect(Filesystem.normalizeForCompare(Instance.project.worktree)).toBe(
            Filesystem.normalizeForCompare(repoDir),
          )
          const ordered = Array.from(await InstructionPrompt.systemPaths(await Config.get())).map((p) =>
            Filesystem.normalizeForCompare(p),
          )
          const rootIndex = ordered.indexOf(Filesystem.normalizeForCompare(path.join(repoDir, "AGENTS.md")))
          const subIndex = ordered.indexOf(Filesystem.normalizeForCompare(path.join(subDir, "AGENTS.md")))
          expect(rootIndex).toBeGreaterThanOrEqual(0)
          expect(subIndex).toBeGreaterThan(rootIndex)
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(parentTmp, { recursive: true, force: true })
    }
  }, 30_000)

  test("Pillar 5: executeCollectedToolCalls enforces explicit read-parallel / write-serial waves without WeakMap wrappers, and ExtensionHost reports external before-hooks", async () => {
    const timeline: string[] = []
    let activeReads = 0
    let peakWave1Reads = 0
    let peakWave3Reads = 0
    let wave = 1

    const readTool = bindToolExecutionMode(
      tool({
        description: "Test parallel read",
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => {
          timeline.push(`start:${id}`)
          activeReads += 1
          if (wave === 1) peakWave1Reads = Math.max(peakWave1Reads, activeReads)
          else peakWave3Reads = Math.max(peakWave3Reads, activeReads)
          await Bun.sleep(60)
          activeReads -= 1
          timeline.push(`end:${id}`)
          return { output: `read:${id}` }
        },
      }),
      "ordinary",
    )

    const writeTool = bindToolExecutionMode(
      tool({
        description: "Test serialized write",
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => {
          timeline.push(`start:${id}`)
          wave = 3
          await Bun.sleep(40)
          timeline.push(`end:${id}`)
          return { output: `write:${id}` }
        },
      }),
      "serialized",
    )

    const abort = new AbortController()
    const monitor = createToolExecutionBatchMonitor({
      idleMs: 10_000,
      signal: abort.signal,
    })

    try {
      const completedOrder: string[] = []
      const result = await executeCollectedToolCalls({
        calls: [
          { toolCallId: "c1", toolName: "t_read", input: { id: "r1" } },
          { toolCallId: "c2", toolName: "t_read", input: { id: "r2" } },
          { toolCallId: "c3", toolName: "t_write", input: { id: "w1" } },
          { toolCallId: "c4", toolName: "t_read", input: { id: "r3" } },
          { toolCallId: "c5", toolName: "t_read", input: { id: "r4" } },
        ],
        tools: { t_read: readTool, t_write: writeTool },
        messages: [],
        monitor,
        externalAbort: abort.signal,
        onCompleted: (call) => {
          completedOrder.push(call.toolCallId)
        },
        onError: () => undefined,
      })

      expect(result.outcomes.length).toBe(5)
      expect(peakWave1Reads).toBe(2)
      expect(peakWave3Reads).toBe(2)

      const writeStart = timeline.indexOf("start:w1")
      const writeEnd = timeline.indexOf("end:w1")
      expect(writeStart).toBeGreaterThan(timeline.indexOf("end:r1"))
      expect(writeStart).toBeGreaterThan(timeline.indexOf("end:r2"))
      expect(timeline.indexOf("start:r3")).toBeGreaterThan(writeEnd)
      expect(timeline.indexOf("start:r4")).toBeGreaterThan(writeEnd)
      expect(completedOrder).toHaveLength(5)
    } finally {
      monitor.dispose()
    }

    // Verify ExtensionHost.hasHook distinguishes external tool.execute.before hooks from declarative-hooks wildcard.
    const host = ExtensionHost.create({ profile: "cli-minimal" })
    await host.register({
      id: "builtin:declarative-hooks",
      kind: "declarative-hooks",
      register(ctx) {
        ctx.registerHook("*", () => undefined)
      },
    })
    expect(host.hasHook("tool.execute.before", { excludeExtensionIDs: ["builtin:declarative-hooks"] })).toBe(false)

    await host.register({
      id: "plugin:audit-before",
      kind: "plugin",
      register(ctx) {
        ctx.registerHook("tool.execute.before", () => undefined)
      },
    })
    expect(host.hasHook("tool.execute.before", { excludeExtensionIDs: ["builtin:declarative-hooks"] })).toBe(true)

    await host.unregister("plugin:audit-before")
    expect(host.hasHook("tool.execute.before", { excludeExtensionIDs: ["builtin:declarative-hooks"] })).toBe(false)
    await host.dispose()
  }, 30_000)

  test("Pillar 6: BashTool uses shared shellCommandAnalysis for PowerShell/POSIX commands and executes authorized dynamic syntax cleanly", async () => {
    const psParsed = await shellCommandAnalysis("Set-Location C:\\Windows", { shell: "pwsh.exe" })
    expect(psParsed.invocations).toEqual([{ executable: "Set-Location", arguments: ["C:\\Windows"] }])

    await using project = await memoryProject("coherence-p6-bash-shared-ast")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "P6 bash shared AST" })
        const executionAuthority = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "conversation" },
        })
        const initialized = await BashTool.init()
        const makeCtx = (callID: string): Tool.Context => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID,
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          executionAuthority,
          executionSurface: Tool.executionSurface(["bash"], []),
          metadata() {},
        })

        const staticRes = await initialized.execute(
          { command: "echo shared_ast_ok", description: "Static echo via shared shell analysis" },
          makeCtx("call_bash_static"),
        )
        expect(staticRes.metadata.exit).toBe(0)
        expect(staticRes.output).toContain("shared_ast_ok")

        const activeFlavor = detectPersistentShellFlavor(Shell.acceptable())
        const dynamicCommand =
          activeFlavor === "powershell" ? "$cmd = 'Write-Output'; & $cmd dynamic_ast_ok" : "eval 'echo dynamic_ast_ok'"
        const dynamicRes = await initialized.execute(
          { command: dynamicCommand, description: "Authorized dynamic shell invocation" },
          makeCtx("call_bash_dynamic"),
        )
        expect(dynamicRes.metadata.exit).toBe(0)
        expect(dynamicRes.output).toContain("dynamic_ast_ok")
      },
    })
  }, 30_000)

  test("Pillar 7: Composed non-taskControlPlane profile mounts independent features, and ToolPart metadata preserves simultaneous calendar and skill catalog updates", async () => {
    const profileID = "test-coherence-cli-with-vcs"
    registerRuntimeProfile(
      composeRuntimeProfile({
        id: profileID,
        base: "cli-minimal",
        features: { vcs: true },
      }),
    )
    const prevProfile = process.env.OPENCORVUS_RUNTIME_PROFILE
    process.env.OPENCORVUS_RUNTIME_PROFILE = profileID

    try {
      await using project = await memoryProject("coherence-p7-profile-and-context")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { InstanceBootstrap } = await import("@/project/bootstrap")
          await InstanceBootstrap()
          const host = await Plugin.extensionHost()
          expect(host.profile.id).toBe(profileID)
          expect(host.profile.features.taskControlPlane).toBe(false)
          expect(host.profile.features.vcs).toBe(true)
          expect(host.hasExtension("studio:vcs")).toBe(true)

          // Verify simultaneous calendar + skills_catalog metadata on one ToolPart.
          const session = await Session.create({ kind: "assistant", title: "P7 simultaneous context updates" })
          const calendarMeta = RuntimeContextMetadataSchema.parse({
            version: 1,
            kind: "calendar",
            snapshot: "Today's date: Tue Dec 15 2026\nLocal timezone: UTC (UTC+00:00)",
          })
          const skillSnapshot = SessionRuntimeContext.serializeSkillCatalogSnapshot("skill", [
            { name: "deploy-audit", description: "Verify deployment readiness" },
          ])
          const skillMeta = RuntimeContextMetadataSchema.parse({
            version: 1,
            kind: "skills_catalog",
            snapshot: skillSnapshot,
          })

          let combinedMetadata = SessionRuntimeContext.attachToolMetadata({}, calendarMeta)
          combinedMetadata = SessionRuntimeContext.attachToolMetadata(combinedMetadata, skillMeta)

          const allEntries = SessionRuntimeContext.readAllMetadata(combinedMetadata)
          expect(allEntries).toHaveLength(2)
          expect(SessionRuntimeContext.readMetadata(combinedMetadata)?.kind).toBe("calendar")

          const toolPart = makeCompletedToolPart({
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            tool: "read",
            callID: "call_dual_ctx",
            args: { filePath: "README.md" },
            output: "file body",
            metadata: combinedMetadata,
          })
          const msg: Message.WithParts = {
            info: {
              id: toolPart.messageID,
              sessionID: session.id,
              role: "assistant",
              parentID: Identifier.ascending("message"),
              mode: "coding",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              modelID: "coherence-test-model",
              providerID: "coherence-test",
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: Date.now() },
            },
            parts: [toolPart],
          }

          const latestSkills = SessionRuntimeContext.latestVisibleSkillCatalogFromMessages({
            toolID: "skill",
            messages: [msg],
            baselineEntries: [],
          })
          expect(latestSkills).toEqual([{ name: "deploy-audit", description: "Verify deployment readiness" }])

          const announced = SessionRuntimeContext.announcedSkillNamesFromMessages([msg])
          expect(announced.has("deploy-audit")).toBe(true)
        },
      })
    } finally {
      if (prevProfile === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
      else process.env.OPENCORVUS_RUNTIME_PROFILE = prevProfile
      unregisterRuntimeProfile(profileID)
    }
  }, 30_000)
})
