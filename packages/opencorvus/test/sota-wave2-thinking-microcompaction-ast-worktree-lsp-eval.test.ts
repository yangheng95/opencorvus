import { afterEach, describe, expect, test } from "bun:test"
import fsSync from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { LspManager } from "@/lsp/manager"
import { permissionDescriptor } from "@/permission/invocation"
import { parsePowerShellCommandAst } from "@/permission/powershell-ast"
import { canonicalShellScope, shellCommandAnalysis } from "@/permission/shell-scope"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { buildFollowUpToolStepMessages } from "@/runtime/tool-pipeline"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { Message } from "@/session/message"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { ToolContextPruning } from "@/session/tool-context-pruning"
import { BashTool } from "@/tool/bash"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { hostGit } from "@/util/git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function makeModel(overrides: {
  providerID: string
  id: string
  npm: string
  url?: string
  interleaved?: boolean | { field: "reasoning_content" | "reasoning_details" }
  contextLimit?: number
  outputLimit?: number
}): Provider.Model {
  return {
    id: overrides.id,
    providerID: overrides.providerID,
    name: overrides.id,
    api: {
      id: overrides.id,
      url: overrides.url ?? "",
      npm: overrides.npm,
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      interleaved: overrides.interleaved ?? false,
      input: { text: true, image: true, audio: false, video: false, pdf: true },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: {
      context: overrides.contextLimit ?? 128_000,
      output: overrides.outputLimit ?? 16_000,
    },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-13",
  } as unknown as Provider.Model
}

afterEach(async () => {
  await LspManager.disposeAll()
  await Provider.resetAll()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Wave-2 SOTA Harness Alignment (P0 Thinking & Sandbox Egress, P1 Micro-Compaction / AST / Worktree, P2 LSP & Scorecard)", () => {
  test("1. [P0-1] buildFollowUpToolStepMessages preserves reasoning + tool signatures byte-identically to SQLite Message.toModelMessages and DeepSeek/Kimi interleavedReasoning", async () => {
    await using project = await memoryProject("wave2-p0-thinking-continuity")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const claudeModel = makeModel({
          providerID: "anthropic",
          id: "claude-sonnet-4-5",
          npm: "@ai-sdk/anthropic",
        })

        // Construct inline Step-2 messages via buildFollowUpToolStepMessages
        const inlineFollowUp = await buildFollowUpToolStepMessages({
          reasoning: [
            {
              text: "Let me inspect src/index.ts first.",
              providerMetadata: { anthropic: { signature: "crypto_sig_step_1" } },
            },
          ],
          textParts: [{ text: "Reading src/index.ts." }],
          calls: [
            {
              toolCallId: "call_step_1",
              toolName: "read",
              input: { filePath: "src/index.ts" },
              providerMetadata: { google: { thoughtSignature: "gemini_thought_sig_1" } },
            },
          ],
          outcomes: [
            {
              status: "completed",
              toolCallId: "call_step_1",
              toolName: "read",
              input: { filePath: "src/index.ts" },
              output: { output: "export const version = 2" },
            },
          ],
          tools: {},
        })

        // Persist the exact same turn in SQLite and reload via Message.toModelMessages
        const session = await Session.create({ kind: "assistant", title: "Thinking byte-identity" })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "coding",
          model: { providerID: claudeModel.providerID, modelID: claudeModel.id },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          messageID: userID,
          sessionID: session.id,
          type: "text",
          text: "Check version",
        })

        const asstID = Identifier.ascending("message")
        const asstBase = {
          id: asstID,
          sessionID: session.id,
          parentID: userID,
          role: "assistant" as const,
          agent: "coding",
          author: "coding",
          modelID: claudeModel.id,
          providerID: claudeModel.providerID,
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 100, input: 60, output: 40, reasoning: 20, cache: { read: 0, write: 0 } },
          finish: "tool-calls" as const,
        }
        await Session.updateMessage({
          ...asstBase,
          time: { created: now + 1 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          messageID: asstID,
          sessionID: session.id,
          type: "reasoning",
          text: "Let me inspect src/index.ts first.",
          metadata: { anthropic: { signature: "crypto_sig_step_1" } },
          time: { start: now + 2, end: now + 4 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          messageID: asstID,
          sessionID: session.id,
          type: "text",
          text: "Reading src/index.ts.",
          time: { start: now + 4, end: now + 5 },
        })
        const toolPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: toolPartID,
          messageID: asstID,
          sessionID: session.id,
          type: "tool",
          callID: "call_step_1",
          tool: "read",
          metadata: { google: { thoughtSignature: "gemini_thought_sig_1" } },
          state: {
            status: "running",
            input: { filePath: "src/index.ts" },
            time: { start: now + 5 },
          },
        })
        await Session.updatePart({
          id: toolPartID,
          messageID: asstID,
          sessionID: session.id,
          type: "tool",
          callID: "call_step_1",
          tool: "read",
          metadata: { google: { thoughtSignature: "gemini_thought_sig_1" } },
          state: {
            status: "completed",
            input: { filePath: "src/index.ts" },
            output: "export const version = 2",
            title: "src/index.ts",
            metadata: {},
            time: { start: now + 5, end: now + 8 },
          },
        })
        await Session.updateMessage({
          ...asstBase,
          time: { created: now + 1, completed: now + 10 },
        })

        const persisted = await Session.messages({ sessionID: session.id })
        const reloadedModelMsgs = await Message.toModelMessages(persisted, claudeModel)
        // Slice off leading user message to compare the [assistant, tool] pair directly
        expect(inlineFollowUp).toEqual(reloadedModelMsgs.slice(1))

        // Verify DeepSeek Reasoner & Kimi K2 Thinking interleaved reasoning normalization
        const deepseekModel = makeModel({
          providerID: "deepseek",
          id: "deepseek-reasoner",
          npm: "@ai-sdk/openai-compatible",
          interleaved: { field: "reasoning_content" },
        })
        const kimiThinkingModel = makeModel({
          providerID: "nvidia",
          id: "moonshotai/kimi-k2-thinking",
          npm: "@ai-sdk/openai-compatible",
          interleaved: true,
        })

        const plainAndToolHistory = [
          { role: "user" as const, content: "Hi" },
          { role: "assistant" as const, content: [{ type: "text" as const, text: "Hello!" }] },
          { role: "user" as const, content: "Check file" },
          ...inlineFollowUp,
        ]
        const dsNormalized = await ProviderTransform.message(plainAndToolHistory, deepseekModel, {})
        // Plain text assistant turn has no bogus empty reasoning_content injected
        expect((dsNormalized[1] as any).providerOptions?.openaiCompatible?.reasoning_content).toBeUndefined()
        // Tool-calling assistant turn carries exact reasoning_content and strips reasoning part from content array
        expect((dsNormalized[3] as any).providerOptions?.openaiCompatible?.reasoning_content).toBe(
          "Let me inspect src/index.ts first.",
        )
        expect(Array.isArray(dsNormalized[3]?.content) && (dsNormalized[3]!.content as any[]).some((p) => p.type === "reasoning")).toBe(
          false,
        )

        const kimiNormalized = await ProviderTransform.message(plainAndToolHistory, kimiThinkingModel, {})
        expect((kimiNormalized[3] as any).providerOptions?.openaiCompatible?.reasoning_content).toBe(
          "Let me inspect src/index.ts first.",
        )
      },
    })
  }, 30_000)

  test("2. [P0-2] BashTool enforces zero-egress local SandboxNetworkProxy (403) on default workspace-write non-kernel-network hosts and unlocks on approved escalation", async () => {
    await using project = await memoryProject("wave2-p0-sandbox-zero-egress")
    const savedMode = process.env.OPENCORVUS_SANDBOX_MODE
    delete process.env.OPENCORVUS_SANDBOX_MODE

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            permission_mode: "ask",
          })
          const session = await Session.create({ kind: "assistant", title: "Sandbox zero-egress proxy" })
          const bash = await BashTool.init()
          const probeScript = path.join(project.path, "probe-proxy.mjs")
          await writeFile(
            probeScript,
            [
              'import http from "node:http";',
              "const proxyRaw = process.env.HTTP_PROXY || process.env.http_proxy || '';",
              "if (!proxyRaw) { console.log(JSON.stringify({ proxied: false })); process.exit(0); }",
              "const proxyUrl = new URL(proxyRaw);",
              "const req = http.request({",
              "  host: proxyUrl.hostname,",
              "  port: Number(proxyUrl.port),",
              '  method: "GET",',
              '  path: "http://example.com/",',
              '  headers: { Host: "example.com" }',
              "}, (res) => {",
              "  console.log(JSON.stringify({ proxied: true, proxy: proxyRaw, statusCode: res.statusCode }));",
              "});",
              "req.on('error', (err) => { console.log(JSON.stringify({ proxied: true, error: err.message })); });",
              "req.end();",
            ].join("\n"),
            "utf8",
          )

          const makeCtx = (callID: string) =>
            ({
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              agent: "coding",
              callID,
              abort: new AbortController().signal,
              messages: [],
              executionAuthority: {
                kind: "conversation",
                sessionID: session.id,
                projectID: Instance.project.id,
                directory: project.path,
              },
              extra: {},
              metadata: () => {},
              ask: async () => {},
            }) as any

          const bin = JSON.stringify(process.execPath)
          const scriptArg = JSON.stringify(probeScript)

          // Default workspace-write (allowNetwork: false, allowedDomains: []):
          // On Windows (networkIsolation: false), local proxy is active and returns 403 Forbidden.
          const restrictedRes = await bash.execute(
            {
              command: `${bin} ${scriptArg}`,
              description: "Probe outbound HTTP via injected sandbox proxy",
            },
            makeCtx("call_sandbox_default"),
          )

          const parseBashStdoutJson = (toolOutput: string) => {
            const shellEnvelope = JSON.parse(toolOutput.split("\n\n<bash_metadata>")[0]!) as { stdout: string }
            return JSON.parse(shellEnvelope.stdout.trim()) as {
              proxied: boolean
              proxy?: string
              statusCode?: number
            }
          }

          if (process.platform === "win32") {
            const restrictedProbe = parseBashStdoutJson(restrictedRes.output)
            expect(restrictedProbe.proxied).toBe(true)
            expect(restrictedProbe.statusCode).toBe(403)
          }

          // Approved single-command sandbox escalation (mode: full-access, allowNetwork: true) removes proxy lock
          const escalatedRes = await bash.execute(
            {
              command: `${bin} ${scriptArg}`,
              description: "Probe outbound HTTP under escalated sandbox permissions",
              sandbox_permissions: "require_escalated",
              justification: "Verify escalated command runs without 403 sandbox proxy restriction",
            },
            makeCtx("call_sandbox_escalated"),
          )
          const escalatedProbe = parseBashStdoutJson(escalatedRes.output)
          expect(escalatedProbe.proxied).toBe(false)
        },
      })
    } finally {
      if (savedMode === undefined) delete process.env.OPENCORVUS_SANDBOX_MODE
      else process.env.OPENCORVUS_SANDBOX_MODE = savedMode
    }
  }, 30_000)

  test("3. [P1-1] SessionObservationMicroCompactor stays no-op below 68% watermark, latches cold observation pruning once into SessionEventLog while preserving active skills & recent tail, and replays byte-identically", async () => {
    await using project = await memoryProject("wave2-p1-micro-compaction")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = makeModel({
          providerID: "openai",
          id: "gpt-5.4",
          npm: "@ai-sdk/openai",
          contextLimit: 12_000,
          outputLimit: 2_000, // usable = 10_000 tokens -> 68% trigger = 6_800 tokens
        })
        const config = { compaction: { max_context_tokens: 10_000 } } as unknown as Config.Info
        const session = await Session.create({ kind: "assistant", title: "Micro-compaction test" })
        let clock = Date.now()

        const appendExchange = async (label: string, tools: Array<{ tool: string; output: string }>) => {
          const uID = Identifier.ascending("message")
          await Session.updateMessage({
            id: uID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: (clock += 10) },
            agent: "coding",
            model: { providerID: model.providerID, modelID: model.id },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            messageID: uID,
            sessionID: session.id,
            type: "text",
            text: `User turn ${label}`,
          })
          const aID = Identifier.ascending("message")
          const createdAt = (clock += 10)
          const asstMsg = {
            id: aID,
            sessionID: session.id,
            parentID: uID,
            role: "assistant" as const,
            agent: "coding",
            author: "coding",
            modelID: model.id,
            providerID: model.providerID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop" as const,
          }
          await Session.updateMessage({
            ...asstMsg,
            time: { created: createdAt },
          })
          const partIDs: string[] = []
          for (const item of tools) {
            const pID = Identifier.ascending("part")
            partIDs.push(pID)
            const cID = `call_${pID}`
            await Session.updatePart({
              id: pID,
              messageID: aID,
              sessionID: session.id,
              type: "tool",
              callID: cID,
              tool: item.tool,
              state: { status: "running", input: { filePath: `${label}.ts` }, time: { start: clock } },
            })
            await Session.updatePart({
              id: pID,
              messageID: aID,
              sessionID: session.id,
              type: "tool",
              callID: cID,
              tool: item.tool,
              state: {
                status: "completed",
                input: { filePath: `${label}.ts` },
                output: item.output,
                title: item.tool,
                metadata: {},
                time: { start: clock, end: (clock += 5) },
              },
            })
          }
          await Session.updatePart({
            id: Identifier.ascending("part"),
            messageID: aID,
            sessionID: session.id,
            type: "text",
            text: `Completed ${label}`,
            time: { start: clock, end: (clock += 5) },
          })
          await Session.updateMessage({
            ...asstMsg,
            time: { created: createdAt, completed: (clock += 5) },
          })
          return partIDs
        }

        const coldReadA = "HEAD_A_".repeat(200) + "MIDDLE_A_".repeat(1200) + "TAIL_A_OUTPUT_PATH"
        const activeSkillBody = "SKILL_SOP_CRITICAL_RULE_".repeat(450)
        const [coldReadPartA, skillPartID] = await appendExchange("turn1", [
          { tool: "read", output: coldReadA },
          { tool: "skill", output: activeSkillBody },
        ])

        // Below 68% trigger (~5,900 tokens < 6,800): zero masking!
        const beforeTriggerMsgs = await Session.messages({ sessionID: session.id })
        const belowResult = SessionObservationMicroCompactor.applyToMessages({
          sessionID: session.id,
          messages: beforeTriggerMsgs,
          model,
          config,
          systemTokens: 200,
        })
        expect(belowResult.newlyMaskedCount).toBe(0)
        expect(belowResult.totalMaskedCount).toBe(0)

        // Add Turn 2 (another large cold read) + Turn 3 & Turn 4 (protected recent 2 user turns!)
        const coldReadB = "HEAD_B_".repeat(200) + "MIDDLE_B_".repeat(1200) + "TAIL_B_OUTPUT_PATH"
        const [coldReadPartB] = await appendExchange("turn2", [{ tool: "read", output: coldReadB }])
        const tailReadC = "TAIL_RECENT_".repeat(500)
        const [recentTailPartC] = await appendExchange("turn3", [{ tool: "read", output: tailReadC }])
        await appendExchange("turn4", [])

        const overWatermarkMsgs = await Session.messages({ sessionID: session.id })
        const latchedResult = SessionObservationMicroCompactor.applyToMessages({
          sessionID: session.id,
          messages: overWatermarkMsgs,
          model,
          config,
          systemTokens: 500,
          promptGeneration: "gen_wave2_1",
        })

        // Both cold `read` parts in Turn 1 & Turn 2 are masked in ONE batch; active `skill` SOP and Turn 3 recent tail remain unpruned!
        expect(latchedResult.newlyMaskedCount).toBe(2)
        expect(latchedResult.totalMaskedCount).toBe(2)
        expect(latchedResult.charsSavedThisBatch).toBeGreaterThan(15_000)

        // Reloading via Session.messages reflects the durable SessionEventLog receipts without mutating ToolPartOutcomeTable
        const reloadedFromStore = await Session.messages({ sessionID: session.id })
        const findToolPart = (id: string) =>
          reloadedFromStore.flatMap((m) => m.parts).find((p): p is Message.ToolPart => p.type === "tool" && p.id === id)!
        expect(findToolPart(coldReadPartA!).contextPruning?.promptGeneration).toBe("gen_wave2_1")
        expect(findToolPart(coldReadPartB!).contextPruning?.promptGeneration).toBe("gen_wave2_1")
        expect(findToolPart(skillPartID!).contextPruning).toBeUndefined()
        expect(findToolPart(recentTailPartC!).contextPruning).toBeUndefined()

        expect(findToolPart(coldReadPartA!).contextPruning?.version).toBe(ToolContextPruning.CURRENT_VERSION)

        // Projecting to ModelMessages crops the cold reads with a recoverable omission marker while preserving head & tail locator
        const projectedFirst = await Message.toModelMessages(latchedResult.messages, model)
        const serializedFirst = JSON.stringify(projectedFirst)
        expect(serializedFirst).toContain(
          `${Array.from(coldReadA).length - 2_000} of ${Array.from(coldReadA).length} characters omitted from this earlier tool result`,
        )
        expect(serializedFirst).toContain("TAIL_A_OUTPUT_PATH")
        expect(serializedFirst).toContain("SKILL_SOP_CRITICAL_RULE_".repeat(20))

        // Subsequent step below the next threshold replays the exact same prefix bytes with zero new event writes
        const replayResult = SessionObservationMicroCompactor.applyToMessages({
          sessionID: session.id,
          messages: await Session.messages({ sessionID: session.id }),
          model,
          config,
          systemTokens: 500,
          promptGeneration: "gen_wave2_2",
        })
        expect(replayResult.newlyMaskedCount).toBe(0)
        expect(replayResult.totalMaskedCount).toBe(2)
        const projectedSecond = await Message.toModelMessages(replayResult.messages, model)
        expect(projectedSecond).toEqual(projectedFirst)
      },
    })
  }, 30_000)

  test("4. [P1-2] PowerShell + POSIX dual-syntax AST parses pipelines/here-strings/cmdlets and elevates destructive commands to effectClass='destructive' (projectGrantEligible=false)", async () => {
    await using project = await memoryProject("wave2-p1-dual-ast-execpolicy")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // 1. PowerShell pipeline + $env: assignment + static `&` call operator -> parse_mode: "ast"
        const psAst = parsePowerShellCommandAst(
          `$env:RUST_BACKTRACE = "1"; & "C:\\Program Files\\Git\\cmd\\git.exe" status --short | Select-String -Pattern "src"`,
        )
        expect(psAst.ok).toBe(true)
        if (psAst.ok) {
          expect(psAst.environmentNames).toEqual(["RUST_BACKTRACE"])
          expect(psAst.pipelineCount).toBe(1)
          expect(psAst.invocations.map((i) => i.executable)).toEqual([
            "C:\\Program Files\\Git\\cmd\\git.exe",
            "Select-String",
          ])
        }

        const psScope = await canonicalShellScope({
          command: "Get-ChildItem -Path src | Select-Object -First 5",
          shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
          workingDirectory: project.path,
        })
        expect(psScope.parse_mode).toBe("ast")
        expect(psScope.safety_tier).toBe("read_only_safe")
        expect(psScope.pipeline_count).toBe(1)

        // PowerShell here-string + Out-File counts as file write redirect ("standard" tier)
        const psHereString = await shellCommandAnalysis(
          "@'\nhello world\n'@ | Out-File -FilePath notes.txt -Encoding utf8",
          { shell: "pwsh.exe" },
        )
        expect(psHereString.hasFileWriteRedirect).toBe(true)
        expect(psHereString.safetyTier).toBe("standard")

        // Dynamic PowerShell evaluation (`Invoke-Expression` / `& $cmd`) safely degrades to raw scope
        const psDynamic = await canonicalShellScope({
          command: 'Invoke-Expression "Get-Process"',
          shell: "pwsh.exe",
          workingDirectory: project.path,
        })
        expect(psDynamic.parse_mode).toBe("raw")

        // 2. Destructive POSIX & PowerShell commands upgrade permissionDescriptor to effectClass="destructive"
        const destructiveCommands = [
          "rm -rf dist/temp",
          "git reset --hard HEAD~1",
          "git clean -fdx",
          "git push --force origin feature-branch",
        ]
        for (const cmd of destructiveCommands) {
          const desc = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "bash",
            args: { command: cmd, workdir: project.path },
          }))!
          expect(desc.effectClass).toBe("destructive")
          expect(desc.scope.grant_pattern).toBeNull()
          expect(desc.projectGrantEligible).toBe(false)
        }

        // PowerShell Remove-Item -Recurse -Force is classified destructive under pwsh
        const psRemoveScope = await canonicalShellScope({
          command: "Remove-Item -Path build -Recurse -Force",
          shell: "pwsh.exe",
          workingDirectory: project.path,
        })
        expect(psRemoveScope.safety_tier).toBe("destructive")

        // Ordinary build/test command remains effectClass="process" and projectGrantEligible=true
        const safeBuild = (await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "bash",
          args: { command: "git status", workdir: project.path },
        }))!
        expect(safeBuild.effectClass).toBe("process")
        expect(safeBuild.projectGrantEligible).toBe(true)
      },
    })
  }, 30_000)

  test("5. [P1-3] delegate_agent(isolation='worktree') runs writable child in isolated detached Git worktree, streams live child tool progress, preserves dirty worktree diff, and auto-cleans clean worktree", async () => {
    // Verify schema mutex between isolation='worktree' and read_only=true
    const delegateDef = await DelegateAgentTool.init()
    const invalidCombo = delegateDef.parameters.safeParse({
      action: "spawn",
      instruction: "Inspect files",
      isolation: "worktree",
      read_only: true,
    })
    expect(invalidCombo.success).toBe(false)

    // Start local streaming OpenAI-compatible SSE model server driving child subagents
    let scenario: "write_file" | "read_only_clean" = "write_file"
    let stepCounter = 0
    const sseServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.from(c))
      stepCounter += 1
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      })
      const writeSse = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`)

      if (scenario === "write_file" && stepCounter === 1) {
        writeSse({
          id: "cmpl_wt_1",
          object: "chat.completion.chunk",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_wt_write_1",
                    type: "function",
                    function: {
                      name: "write",
                      arguments: JSON.stringify({
                        filePath: "isolated-worker.ts",
                        content: "export const isolatedWorker = true\n",
                      }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        })
        writeSse({
          id: "cmpl_wt_1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        })
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      const replyText =
        scenario === "write_file"
          ? "Created isolated-worker.ts inside dedicated worktree."
          : "Inspected repository cleanly with zero modifications."
      writeSse({
        id: `cmpl_wt_${stepCounter}`,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
      })
      writeSse({
        id: `cmpl_wt_${stepCounter}`,
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 160, completion_tokens: 20, total_tokens: 180 },
      })
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => sseServer.listen(0, "127.0.0.1", resolve))
    const port = (sseServer.address() as AddressInfo).port

    try {
      await using project = await memoryProject("wave2-p1-worktree-subagent")
      await writeFile(path.join(project.path, "README.md"), "# Base Repo\n", "utf8")
      await hostGit(["add", "README.md"], { cwd: project.path })
      await hostGit(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"], {
        cwd: project.path,
      })

      await mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
      await writeFile(
        path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({
          provider: {
            "mock-wt": {
              name: "Mock Worktree Provider",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${port}/v1`,
              options: { apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v1` },
              models: {
                "wt-coder": {
                  id: "wt-coder",
                  name: "WT Coder",
                  attachment: false,
                  reasoning: false,
                  temperature: true,
                  tool_call: true,
                  release_date: "2026-12-13",
                  cost: { input: 0, output: 0 },
                  limit: { context: 128000, output: 16000 },
                  modalities: { input: ["text"], output: ["text"] },
                },
              },
            },
          },
          model: "mock-wt/wt-coder",
        }),
        "utf8",
      )

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const parentSession = await Session.create({
            kind: "assistant",
            title: "Parent worktree coordinator",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          })
          const metadataSnapshots: Array<Record<string, unknown>> = []
          const model = await Provider.getModel("mock-wt", "wt-coder")

          // Run 1: Dirty worktree subagent writes isolated-worker.ts
          const dirtyResult = await delegateDef.execute(
            {
              action: "spawn",
              isolation: "worktree",
              instruction: "Create isolated-worker.ts",
            },
            {
              sessionID: parentSession.id,
              messageID: Identifier.ascending("message"),
              agent: "coding",
              callID: "call_delegate_wt_dirty",
              abort: new AbortController().signal,
              messages: [],
              executionAuthority: {
                kind: "conversation",
                sessionID: parentSession.id,
                projectID: Instance.project.id,
                directory: project.path,
              },
              extra: {
                model,
              },
              metadata: (payload: { metadata?: Record<string, unknown> }) => {
                if (payload.metadata) metadataSnapshots.push(payload.metadata)
              },
              ask: async () => {},
            } as any,
          )

          const parsedDirty = JSON.parse(dirtyResult.output)
          expect(parsedDirty.kind).toBe("terminal_success")
          expect(parsedDirty.worktree.isolation).toBe("worktree")
          expect(parsedDirty.worktree.cleaned_up).toBe(false)
          expect(parsedDirty.worktree.changed_files).toEqual(["isolated-worker.ts"])
          expect(typeof parsedDirty.worktree.worktree_path).toBe("string")
          // Parent workspace stays 100% clean, while isolated worktree holds the new file!
          expect(fsSync.existsSync(path.join(project.path, "isolated-worker.ts"))).toBe(false)
          expect(fsSync.existsSync(path.join(parsedDirty.worktree.worktree_path, "isolated-worker.ts"))).toBe(true)
          // Live child tool progress streamed to parent metadata via SessionEventLog.subscribeWake
          expect(metadataSnapshots.some((m) => m.latestChildTool === "write" && Number(m.childToolCalls) >= 1)).toBe(
            true,
          )

          // Clean up Run 1 worktree via git worktree remove after verifying
          await Instance.provide({
            directory: parsedDirty.worktree.worktree_path,
            fn: () => Instance.dispose(),
          }).catch(() => undefined)
          await hostGit(["worktree", "remove", "--force", parsedDirty.worktree.worktree_path], {
            cwd: project.path,
          })

          // Run 2: Clean worktree subagent makes no file changes -> worktree stays active for resume until explicit discard
          scenario = "read_only_clean"
          stepCounter = 0
          const cleanResult = await delegateDef.execute(
            {
              action: "spawn",
              isolation: "worktree",
              instruction: "Check repository without modifying files",
            },
            {
              sessionID: parentSession.id,
              messageID: Identifier.ascending("message"),
              agent: "coding",
              callID: "call_delegate_wt_clean",
              abort: new AbortController().signal,
              messages: [],
              executionAuthority: {
                kind: "conversation",
                sessionID: parentSession.id,
                projectID: Instance.project.id,
                directory: project.path,
              },
              extra: {
                model,
              },
              metadata: () => {},
              ask: async () => {},
            } as any,
          )
          const parsedClean = JSON.parse(cleanResult.output)
          expect(parsedClean.worktree.state).toBe("active")
          expect(parsedClean.worktree.cleaned_up).toBe(false)
          expect(parsedClean.worktree.has_changes).toBe(false)
          expect(typeof parsedClean.worktree.worktree_path).toBe("string")
          expect(fsSync.existsSync(parsedClean.worktree.worktree_path)).toBe(true)

          // Explicit discard reclaims the worktree cleanly
          const discardedClean = JSON.parse(
            (
              await delegateDef.execute(
                {
                  action: "discard",
                  session_id: parsedClean.session_id,
                },
                {
                  sessionID: parentSession.id,
                  messageID: Identifier.ascending("message"),
                  agent: "coding",
                  callID: "call_delegate_wt_discard_clean",
                  abort: new AbortController().signal,
                  messages: [],
                  executionAuthority: {
                    kind: "conversation",
                    sessionID: parentSession.id,
                    projectID: Instance.project.id,
                    directory: project.path,
                  },
                  extra: { model },
                  metadata: () => {},
                  ask: async () => {},
                } as any,
              )
            ).output,
          )
          expect(discardedClean.kind).toBe("discarded")
          expect(discardedClean.worktree_cleaned_up).toBe(true)
          expect(fsSync.existsSync(parsedClean.worktree.worktree_path)).toBe(false)
        },
      })
    } finally {
      await new Promise<void>((resolve) => sseServer.close(() => resolve()))
    }
  }, 60_000)

  test("6. [P2-1] LspManager.postEditDiagnostics auto-activates configured LSP server without prior code_intel warm-up and reports cross-file error diagnostics", async () => {
    await using project = await memoryProject("wave2-p2-cross-file-lsp")
    const mockServerScript = path.join(project.path, "mock-cross-lsp.mjs")
    const editedFile = path.join(project.path, "src", "api.ts")
    const callerFile = path.join(project.path, "src", "consumer.ts")
    await mkdir(path.join(project.path, "src"), { recursive: true })
    await writeFile(editedFile, "export function calc(a: number, b: number) { return a + b }\n", "utf8")
    await writeFile(callerFile, "import { calc } from './api'\ncalc(1)\n", "utf8")

    const callerUri = LspManager.filePathToUri(callerFile)
    await writeFile(
      mockServerScript,
      [
        "let buf = Buffer.alloc(0);",
        "function send(msg) {",
        "  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');",
        "  process.stdout.write(`Content-Length: ${body.length}\\r\\n\\r\\n`);",
        "  process.stdout.write(body);",
        "}",
        "process.stdin.on('data', (chunk) => {",
        "  buf = Buffer.concat([buf, chunk]);",
        "  while (true) {",
        "    const idx = buf.indexOf('\\r\\n\\r\\n');",
        "    if (idx === -1) break;",
        "    const header = buf.slice(0, idx).toString('ascii');",
        "    const m = header.match(/Content-Length:\\s*(\\d+)/i);",
        "    if (!m) break;",
        "    const len = Number(m[1]);",
        "    if (buf.length < idx + 4 + len) break;",
        "    const payload = JSON.parse(buf.slice(idx + 4, idx + 4 + len).toString('utf8'));",
        "    buf = buf.slice(idx + 4 + len);",
        "    if (payload.method === 'initialize') {",
        "      send({ id: payload.id, result: { capabilities: { textDocumentSync: 1 } } });",
        "    } else if (payload.method === 'shutdown') {",
        "      send({ id: payload.id, result: null });",
        "    } else if (payload.method === 'exit') {",
        "      process.exit(0);",
        "    } else if (payload.method === 'textDocument/didSave') {",
        "      const uri = payload.params.textDocument.uri;",
        `      send({ method: 'textDocument/publishDiagnostics', params: { uri: ${JSON.stringify(callerUri)}, diagnostics: [{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 7 } }, severity: 1, code: 'TS2554', source: 'ts', message: 'Expected 2 arguments, but got 1.' }] } });`,
        "      send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [] } });",
        "    }",
        "  }",
        "});",
      ].join("\n"),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // Notice: enabled is omitted (default auto-start!) and code_intel was NEVER called beforehand!
        const feedback = await LspManager.postEditDiagnostics({
          workspaceRoot: project.path,
          filePath: editedFile,
          content: "export function calc(a: number, b: number) { return a + b }\n",
          config: {
            diagnostics_timeout_ms: 800,
            servers: {
              "mock-ts": {
                command: [process.execPath, mockServerScript],
                extensions: [".ts"],
              },
            },
          },
        })

        expect(feedback).toContain("<cross_file_diagnostics")
        expect(feedback).toContain("src/consumer.ts:2:1")
        expect(feedback).toContain("Expected 2 arguments, but got 1. [TS2554]")
      },
    })
  }, 30_000)

  test("7. [P2-2] SessionEventLog.evaluateHarnessScorecard computes KV cache hit rates, first-turn overhead, PTC adoption, and micro-compaction savings", async () => {
    await using project = await memoryProject("wave2-p2-harness-scorecard")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Scorecard benchmark" })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "user_input",
          refID: "msg_u1",
          payload: { agent: "coding" },
        })
        // Assistant start + completion events for same refID must deduplicate to 1 completed turn
        SessionEventLog.append({
          sessionID: session.id,
          kind: "assistant_turn",
          refID: "msg_a1",
          payload: { role: "assistant", agent: "coding" },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_call",
          refID: "part_ptc_1",
          payload: { tool: "run_script" },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_result",
          refID: "part_ptc_1",
          payload: { tool: "run_script", outcome: "completed", duration_ms: 42 },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "assistant_turn",
          refID: "msg_a1",
          payload: {
            role: "assistant",
            agent: "coding",
            finish: "stop",
            completed_at: Date.now(),
            cost: 0.012,
            tokens: {
              input: 4_000,
              output: 300,
              reasoning: 150,
              cache: { read: 0, write: 4_000 },
            },
          },
        })

        // Turn 2 with high KV cache hit + 1 observation micro-compaction batch
        SessionEventLog.append({
          sessionID: session.id,
          kind: "user_input",
          refID: "msg_u2",
          payload: { agent: "coding" },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "session_control",
          refID: "msg_a1",
          payload: {
            control_kind: "observation_micro_compaction",
            part_count: 3,
            chars_saved: 18_400,
          },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "assistant_turn",
          refID: "msg_a2",
          payload: {
            role: "assistant",
            agent: "coding",
            finish: "stop",
            completed_at: Date.now(),
            cost: 0.004,
            tokens: {
              input: 500,
              output: 200,
              reasoning: 80,
              cache: { read: 7_500, write: 0 },
            },
          },
        })

        const scorecard = SessionEventLog.evaluateHarnessScorecard(session.id)
        expect(scorecard.userTurns).toBe(2)
        expect(scorecard.assistantTurns).toBe(2)
        expect(scorecard.firstTurnPromptTokens).toBe(8_000)
        expect(scorecard.followUpCacheHitRatePct).toBe(93.75) // 7500 / 8000
        expect(scorecard.ptcScriptCalls).toBe(1)
        expect(scorecard.microCompactionEvents).toBe(1)
        expect(scorecard.microCompactionPartsMasked).toBe(3)
        expect(scorecard.microCompactionCharsSaved).toBe(18_400)
        expect(scorecard.verdict).toBe("sota_healthy")
        expect(scorecard.findings).toEqual([])

        const formatted = SessionEventLog.formatHarnessScorecard(scorecard)
        expect(formatted).toContain("Verdict: SOTA_HEALTHY")
        expect(formatted).toContain("follow_up=93.75%")
        expect(formatted).toContain("chars_saved=18400")
      },
    })
  }, 30_000)
})
