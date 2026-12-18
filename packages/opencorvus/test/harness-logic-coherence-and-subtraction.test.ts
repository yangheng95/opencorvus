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
import { ConfigMarkdown } from "@/config/markdown"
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
import { SessionPrompt } from "@/session/prompt"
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
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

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

  test("Markdown file declarations keep original positions around real code spans and incomplete prose", () => {
    const text = [
      "\uFEFF🌿 @first.md and `` example ` @sample.md `` then @second.md",
      "",
      "> ~~~ts", "> @quoted.md", "> ~~~",
      "",
      "    @indented.md",
      "",
      "~~~md", "~~~more", "@still-code.md", "~~~~",
      "",
      "Closed `@example.md`@after.md and escaped \\`@direct.md",
      "A lone @ and an unmatched `@guide.md then @last.md",
      String.raw`A literal \@example.md, a reference \\@actual.md and a literal \\\@policy.md`,
    ].join("\r\n")
    const expected = ["first.md", "second.md", "after.md", "direct.md", "guide.md", "last.md", "actual.md"]
    expect(ConfigMarkdown.files(text).map(match => [match[1], match.index]))
      .toEqual(expected.map(name => [name, text.indexOf("@" + name)]))
  })

  test("dotted declarations retain complete path segments, command parameters and sentence boundaries", () => {
    const text = "Use @../../shared..policy.md. Compare @./.settings, @a/b/../../$1 and @folder\\..\\..\\file.txt. @. @.. @a/b/.."
    expect(ConfigMarkdown.files(text).map(match => match[1])).toEqual([
      "../../shared..policy.md", "./.settings", "a/b/../../$1", "folder\\..\\..\\file.txt", ".", "..", "a/b/..",
    ])
  })

  test("Pillar 3 & E2E: HarnessOpSchema enforces honest user_turn fields and SessionHarnessDriver wait:false streams a real multi-step tool turn end-to-end", async () => {
    const rejectedDeadSystem = HarnessOpSchema.safeParse({
      type: "user_turn",
      text: "hello",
      system: ["unsupported"],
    })
    expect(rejectedDeadSystem.error?.issues).toMatchObject([{ code: "unrecognized_keys", keys: ["system"] }])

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
    const guidePath = path.join(subdir, "guide.md")
    const sharedPath = path.join(project.path, "shared..policy.md")
    await fs.writeFile(subdirAgentsPath, [
      "# Feature A", "SUBDIR_SENTINEL_RULE: Always check feature-a invariants.",
      "~~~md", "~~~example", "@sample.md", "~~~", "One unmatched `@guide.md", "",
    ].join("\n"))
    await fs.writeFile(path.join(subdir, "sample.md"), "Example text only.\n")
    await fs.writeFile(guidePath, "Verify the input totals before reporting.\nSee @../../shared..policy.md.\n")
    await fs.writeFile(sharedPath, "Report the currency next to each total.\n")
    await fs.writeFile(targetFilePath, "feature-a payload line 1\n")

    const provider = startControlledStreamingProvider({
      promptToolCalls: [{
        id: "constructor",
        name: "read",
        arguments: { files: [{ filePath: subdirAgentsPath, limit: 1 }, targetFilePath] },
      }],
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
          const signal = AbortSignal.timeout(30_000)
          const receipt = await port.submit({
            type: "user_turn",
            text: "Read notes.txt and report back",
            model: { providerID: "local-e2e", modelID: "session-prompt-owner-model" },
            wait: false,
          }, { signal })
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
              signal,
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
          req2.release()
          await streamTask

          const followup = req2.body as { messages: { role: string; tool_call_id?: string; content: string }[] }
          const result = followup.messages.find(message => message.role === "tool")
          expect(result?.tool_call_id).toBe("constructor")
          expect(result?.content).toContain("feature-a payload line 1")
          expect(result?.content).toContain("SUBDIR_SENTINEL_RULE")
          expect(result?.content).toContain("Verify the input totals before reporting.")
          expect(result?.content).toContain("Report the currency next to each total.")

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
          const tools = messages.flatMap(m => m.parts).filter(p => p.type === "tool")
          expect(tools).toMatchObject([
            { callID: "constructor", tool: "read", state: { status: "completed", output: result?.content,
              metadata: { loaded: [subdirAgentsPath, guidePath, sharedPath], instructionStart: expect.any(Number) } } },
          ])
          const assistantText = messages
            .filter((m) => m.info.role === "assistant")
            .flatMap((m) => m.parts)
            .filter((p): p is Message.TextPart => p.type === "text")
            .map((p) => p.text)
            .join("\n")
          expect(assistantText).toContain("provider reply 2")
          signal.throwIfAborted()
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("disabled project discovery keeps global instructions and the exact requested rule page on the wire", async () => {
    await using project = await memoryDirectory()
    await using config = await memoryDirectory()
    const nested = path.join(project.path, "feature")
    const rule = path.join(nested, "AGENTS.md")
    const globalRule = path.join(config.path, "AGENTS.md")
    const shared = path.join(config.path, "policies", "shared")
    const earlier = path.join(shared, "01.md")
    const later = path.join(shared, "02.md")
    const local = path.join(config.path, "checks", "published.md")
    await fs.mkdir(shared, { recursive: true })
    await fs.mkdir(path.dirname(local), { recursive: true })
    await fs.writeFile(later, "Explain rounding.")
    await fs.writeFile(earlier, "Report units.")
    await fs.writeFile(local, "Identify the source.")
    await fs.mkdir(nested)
    const globalText = "Follow the published review checklist. Example: \\@sample.md."
    await fs.writeFile(globalRule, globalText)
    await fs.writeFile(path.join(config.path, "sample.md"), "Use the sample checklist.")
    await fs.writeFile(path.join(project.path, "AGENTS.md"), "Local workspace rules")
    await fs.writeFile(rule, "# Feature notes\n@guide.md")
    await fs.writeFile(path.join(nested, "guide.md"), "Workspace-specific instructions")
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [{ id: "read_page", name: "read", arguments: { filePath: rule, limit: 1 } }],
    })
    const model = { providerID: "local-page", modelID: "controlled" }
    const previous = {
      OPENCORVUS_DISABLE_PROJECT_CONFIG: process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG,
      OPENCORVUS_CONFIG_DIR: process.env.OPENCORVUS_CONFIG_DIR,
      OPENCORVUS_CONFIG_CONTENT: process.env.OPENCORVUS_CONFIG_CONTENT,
    }
    try {
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "1"
      process.env.OPENCORVUS_CONFIG_DIR = config.path
      process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify({
        model: `${model.providerID}/${model.modelID}`,
        instructions: [path.join(config.path, "policies", "*", "*.md"), path.join("checks", "*.md"), later],
        provider: { [model.providerID]: controlledProviderDefinition(model.modelID, provider.apiURL) },
      })
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Explicit rule page" })
        const reply = await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model,
          parts: [{ type: "text", text: "Read the first line of feature/AGENTS.md." }],
        })
        expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
        const sections = [
          `Instructions from: ${globalRule}\n${globalText}`,
          `Instructions from: ${earlier}\nReport units.`,
          `Instructions from: ${later}\nExplain rounding.`,
          `Instructions from: ${local}\nIdentify the source.`,
        ]
        expect(await InstructionPrompt.sessionSystem(session.id)).toEqual(sections)
        const initial = provider.promptRequests()[0]!.body as { messages: { role: string; content: string }[] }
        const prefix = initial.messages.find((m) => m.role === "system")?.content
        for (const section of sections) expect(prefix).toContain(section)
        const followup = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        const page = [
          `<path>${rule}</path>`, "<type>file</type>", "<content>", "1: # Feature notes", "",
          "(Showing lines 1-1 of 2. Use offset=2 to continue.)", "</content>",
        ].join("\n")
        expect(followup.messages.find((m) => m.role === "system")?.content).toContain("Follow the published review checklist.")
        expect(followup.messages.find((m) => m.role === "tool")?.content).toBe(page)
        const parts = (await Session.messages({ sessionID: session.id })).flatMap((m) => m.parts)
        expect(parts.find((part) => part.type === "tool")).toMatchObject({
          callID: "read_page", state: { status: "completed", output: page, metadata: { loaded: [] } },
        })
      } })
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await provider.server.stop(true)
    }
  }, 90_000)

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
          await fs.writeFile(path.join(repoDir, "extra.md"), "Parent project policy")
          await fs.writeFile(path.join(subDir, "extra.md"), "Sandbox policy")
          const configured = await InstructionPrompt.systemPaths({ ...(await Config.get()), instructions: ["extra.md"] })
          const paths = [...configured].filter((file) => Filesystem.contains(repoDir, file))
          expect(paths.map((file) => path.relative(repoDir, file))).toEqual([
            "AGENTS.md", path.join("packages", "core", "AGENTS.md"), path.join("packages", "core", "extra.md"),
          ])
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(parentTmp, { recursive: true, force: true })
    }
  }, 30_000)

  test("executeCollectedToolCalls serializes writes between parallel reads and distinguishes external before hooks", async () => {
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
    const beforeHooks = () => ({
      all: host.hasHook("tool.execute.before"),
      external: host.hasHook("tool.execute.before", { excludeExtensionIDs: ["builtin:declarative-hooks"] }),
    })
    expect(beforeHooks()).toEqual({ all: true, external: false })

    await host.register({
      id: "plugin:audit-before",
      kind: "js-plugin",
      register(ctx) {
        ctx.registerHook("tool.execute.before", () => undefined)
      },
    })
    expect(beforeHooks()).toEqual({ all: true, external: true })

    await host.unregister("plugin:audit-before")
    expect(beforeHooks()).toEqual({ all: true, external: false })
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
              author: "assistant",
              agent: "coding",
              path: { cwd: project.path, root: project.path },
              modelID: "coherence-test-model",
              providerID: "coherence-test",
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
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
        },
      })
    } finally {
      if (prevProfile === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
      else process.env.OPENCORVUS_RUNTIME_PROFILE = prevProfile
      unregisterRuntimeProfile(profileID)
    }
  }, 30_000)
})
