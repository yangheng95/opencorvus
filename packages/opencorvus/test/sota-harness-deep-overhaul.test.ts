import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import { CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS, routineToolRefs } from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Plugin } from "@/plugin"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { createHarnessEventStream, type HarnessEvent } from "@/runtime/harness-protocol"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import type { Message } from "@/session/message"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { BashTool } from "@/tool/bash"
import { bindSurfaceTools } from "@/tool/execution-surface"
import { ProcessTool } from "@/tool/process"
import { ToolRegistry } from "@/tool/registry"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SOTA Harness Deep Architecture Overhaul (UnifiedExec, Dynamic PTC v2, Compaction v2, HarnessProtocol & ExtensionHost)", () => {
  test("Pillar 1a: PersistentShellRegistry + BashTool(shell_id) retain functions, local variables, exports, and cd across turns, and reset cleanly", async () => {
    await using project = await memoryProject("sota-pillar1-persistent-shell")
    const subDir = path.join(project.path, "nested_pkg")
    await fs.mkdir(subDir, { recursive: true })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "UnifiedExec Persistent Shell" })
        const bash = await BashTool.init()
        const makeCtx = (): Tool.Context => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID: session.id },
          executionSurface: Tool.executionSurface(["bash"], []),
        })

        // Turn 1: Define a shell function, unexported local variable, exported env var, and cd into nested_pkg
        const turn1 = await bash.execute(
          {
            shell_id: "venv",
            command: [
              "oc_compute() { printf 'sum=%d' $(( $1 + $2 )); }",
              "LOCAL_ONLY_VAR='alive-in-memory'",
              "export EXPORTED_BUILD_TAG='v2-sota'",
              "cd nested_pkg",
              "printf 'turn1_ready'",
            ].join("\n"),
            description: "Initialize persistent shell state",
          },
          makeCtx(),
        )
        expect(turn1.metadata.exit).toBe(0)
        expect(turn1.metadata.shell_id).toBe("venv")
        expect(turn1.output).toContain("turn1_ready")

        // Turn 2: Verify the exact same live OS shell process preserved function, local variable, export, and PWD
        const turn2 = await bash.execute(
          {
            shell_id: "venv",
            command: `printf '%s|%s|%s|%s' "$(oc_compute 19 23)" "$LOCAL_ONLY_VAR" "$EXPORTED_BUILD_TAG" "$(basename "$PWD")"`,
            description: "Read retained shell function and local state",
          },
          makeCtx(),
        )
        expect(turn2.metadata.exit).toBe(0)
        expect(turn2.output).toContain("sum=42|alive-in-memory|v2-sota|nested_pkg")

        const snapshots = PersistentShellRegistry.list(session.id)
        expect(snapshots).toHaveLength(1)
        expect(snapshots[0]?.shellID).toBe("venv")
        expect(snapshots[0]?.commandCount).toBe(2)

        // Turn 3: reset_shell: true starts a fresh shell process where the old unexported variable is empty
        const turn3 = await bash.execute(
          {
            shell_id: "venv",
            reset_shell: true,
            command: `printf 'after_reset=%s' "\${LOCAL_ONLY_VAR:-clean}"`,
            description: "Reset persistent shell cleanly",
          },
          makeCtx(),
        )
        expect(turn3.metadata.exit).toBe(0)
        expect(turn3.output).toContain("after_reset=clean")
      },
    })
  }, 30_000)

  test("Pillar 1b: BashTool(tty: true) allocates a real PTY for foreground and yield_time_ms interactive sessions, and BackgroundProcessRegistry isolates per Instance", async () => {
    await using projectA = await memoryProject("sota-pillar1-pty-a")
    await using projectB = await memoryProject("sota-pillar1-pty-b")

    let bgStoppedOnDispose = false
    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        BackgroundProcessRegistry.register({
          id: "bg_instance_b",
          sessionID: "ses_b",
          pid: 99991,
          command: "sleep 60",
          description: "Instance B background job",
          cwd: projectB.path,
          tty: false,
          stop: async () => {
            bgStoppedOnDispose = true
            return 0
          },
        })
        expect(BackgroundProcessRegistry.list("ses_b")).toHaveLength(1)
      },
    })

    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        // Project A maintains its own isolated BackgroundProcessRegistry even for identical session IDs
        const projAProc = BackgroundProcessRegistry.register({
          id: "bg_instance_a",
          sessionID: "ses_b",
          pid: 99992,
          command: "echo projA",
          description: "Instance A job",
          cwd: projectA.path,
          tty: false,
          stop: async () => 0,
        })
        expect(BackgroundProcessRegistry.list("ses_b").map((item) => item.id)).toEqual(["bg_instance_a"])
        await projAProc.stop("done")

        const session = await Session.create({ kind: "assistant", title: "UnifiedExec Real PTY" })
        const bash = await BashTool.init()
        const procTool = await ProcessTool.init()
        const makeCtx = (): Tool.Context => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID: session.id },
          executionSurface: Tool.executionSurface(["bash", "process"], []),
        })

        // 1. Foreground PTY verifies real terminal allocation (`test -t 1` succeeds with exit 0!)
        const fgPty = await bash.execute(
          {
            tty: true,
            cols: 100,
            rows: 30,
            command: "if [ -t 1 ]; then echo PTY_STDOUT_IS_TTY; else echo NOT_TTY; fi",
            description: "Verify stdout is a real TTY",
          },
          makeCtx(),
        )
        expect(fgPty.metadata.tty).toBe(true)
        expect(fgPty.metadata.exit).toBe(0)
        expect(fgPty.output).toContain("PTY_STDOUT_IS_TTY")

        // 2. Interactive PTY REPL with yield_time_ms auto-hands off to BackgroundProcessRegistry
        const yieldedPty = await bash.execute(
          {
            tty: true,
            yield_time_ms: 250,
            command: "read -r line && printf 'PTY_ECHO:%s\\n' \"$line\"",
            description: "Interactive PTY prompt",
          },
          makeCtx(),
        )
        expect(yieldedPty.metadata.tty).toBe(true)
        expect(yieldedPty.metadata.background).toBe(true)
        expect(yieldedPty.metadata.yielded).toBe(true)
        const processID = yieldedPty.metadata.process_id!
        expect(typeof processID).toBe("string")

        const reply = await procTool.execute(
          {
            action: "input",
            process_id: processID,
            input: "hello_from_pty\r",
            wait_ms: 3_000,
          },
          makeCtx(),
        )
        expect(reply.output).toContain("tty: true")
        expect(reply.output).toContain("PTY_ECHO:hello_from_pty")
      },
    })

    // Disposing all Instances triggers BackgroundProcessRegistry disposal for Project B
    await Instance.disposeAll()
    expect(bgStoppedOnDispose).toBe(true)
  }, 45_000)

  test("Pillar 2: coding routine surface exposes 17 core tools (with code_intel, memory, run_script) and RunScriptTool dynamically orchestrates webfetch + read-only MCP/extension tools", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        return new Response(JSON.stringify({ endpoint: url.pathname, status: "live_ok" }), {
          headers: { "content-type": "application/json" },
        })
      },
    })

    try {
      await using project = await memoryProject("sota-pillar2-dynamic-ptc")
      await fs.writeFile(path.join(project.path, "version.txt"), "opencorvus-sota-v2\n", "utf8")

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({ permission_mode: "full_access" })

          // 1. Verify 17-tool coding routine surface
          const codingPool = AgentToolPool.assignment("coding").global
          const grants = createHarnessGrantSet({
            context: { kind: "conversation", agent_id: "coding" },
            owner_revision: "pillar2-coding-routine",
            grants: codingPool.map((local_ref) => ({
              ref: capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref }),
              access: "discover_execute",
            })),
          })
          const routineNames = routineToolRefs({ harness: grants, visibleToolIDs: codingPool }).map(
            (ref) => ref.local_ref,
          )
          expect(routineNames).toEqual([...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS].sort())
          expect(routineNames).toEqual(expect.arrayContaining(["code_intel", "memory", "run_script"]))

          // 2. Dynamic PTC orchestrating local `read`, HTTP `webfetch`, and a read-only MCP surface tool via `tools.call` & `tools.available()`
          const session = await Session.create({ kind: "assistant", title: "Dynamic PTC Code Mode v2" })
          const surface = Tool.executionSurface(["read", "webfetch", "mcp_docs-lookup", "run_script"], [])
          bindSurfaceTools(surface, [
            {
              name: "mcp_docs-lookup",
              source: "mcp",
              description: "Read-only documentation lookup",
              async invoke(rawArgs) {
                const topic = (rawArgs as { topic?: string })?.topic ?? "unknown"
                return {
                  title: "mcp_docs-lookup",
                  output: JSON.stringify({ topic, doc: `Spec for ${topic}` }),
                  metadata: { readOnly: true },
                }
              },
            },
          ])

          const runScript = await RunScriptTool.init({ agentID: "coding" })
          const result = await runScript.execute(
            {
              description: "Cross-check local file, live HTTP endpoint, and read-only MCP tool",
              code: `
                const available = tools.available();
                const [localFile, httpRes, mcpDoc] = await Promise.all([
                  tools.read({ filePath: "version.txt" }),
                  tools.webfetch({ url: "http://127.0.0.1:${server.port}/health", format: "text" }),
                  tools.call("mcp_docs-lookup", { topic: "UnifiedExec" }),
                ]);
                return {
                  availableNames: available.map((t) => t.name),
                  mcpSource: available.find((t) => t.name === "mcp_docs-lookup")?.source,
                  hasVersion: localFile.output.includes("opencorvus-sota-v2"),
                  hasHttp: httpRes.output.includes("live_ok"),
                  mcpPayload: JSON.parse(mcpDoc.output),
                };
              `,
            },
            {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              callID: Identifier.ascending("call"),
              agent: "coding",
              abort: new AbortController().signal,
              messages: [],
              metadata() {},
              executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID: session.id },
              executionSurface: surface,
            },
          )

          expect(result.metadata.rpcCalls).toBe(3)
          expect(result.metadata.availableToolCount).toBe(3)
          expect(result.output).toContain('"mcpSource": "mcp"')
          expect(result.output).toContain('"hasVersion": true')
          expect(result.output).toContain('"hasHttp": true')
          expect(result.output).toContain('"Spec for UnifiedExec"')
        },
      })
    } finally {
      server.stop(true)
    }
  }, 30_000)

  test("Pillar 3: SessionCompaction extracts deterministic execution ledger and folds multi-chunk histories in bounded parallel batches", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Compaction v2 Ledger & Parallel Fold" })
        const stopBg = BackgroundProcessRegistry.register({
          id: "bg_dev_server",
          sessionID: session.id,
          pid: 51515,
          command: "bun run dev",
          description: "Dev server",
          cwd: project.path,
          tty: true,
          stop: async () => 0,
        })

        const now = Date.now()
        const syntheticHead: Message.WithParts[] = [
          {
            info: {
              id: Identifier.ascending("message"),
              sessionID: session.id,
              role: "assistant",
              parentID: Identifier.ascending("message"),
              author: "coding",
              agent: "coding",
              modelID: "gpt-test",
              providerID: "openai",
              cost: 0,
              tokens: { total: 100, input: 50, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
              path: { cwd: project.path, root: project.path },
              time: { created: now, completed: now + 10 },
              finish: "tool-calls",
            } as Message.Assistant,
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: "msg_1",
                type: "tool",
                callID: "call_read_1",
                tool: "read",
                state: {
                  status: "completed",
                  input: { files: ["src/alpha.ts", "src/beta.ts"] },
                  output: "alpha & beta contents",
                  title: "Read 2 files",
                  metadata: {},
                  time: { start: now, end: now + 2 },
                },
              } as Message.ToolPart,
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: "msg_1",
                type: "tool",
                callID: "call_edit_1",
                tool: "edit",
                state: {
                  status: "completed",
                  input: { filePath: "src/alpha.ts", oldString: "a", newString: "b" },
                  output: "Edited src/alpha.ts",
                  title: "Edit alpha",
                  metadata: { filediff: { file: "src/alpha.ts", status: "modified", before: "a", after: "b", additions: 1, deletions: 1 } },
                  time: { start: now + 3, end: now + 5 },
                },
              } as Message.ToolPart,
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: "msg_1",
                type: "tool",
                callID: "call_bash_1",
                tool: "bash",
                state: {
                  status: "completed",
                  input: { command: "bun test test/alpha.test.ts" },
                  output: "1 pass",
                  title: "Run alpha test",
                  metadata: { exit: 0, shell_id: "default" },
                  time: { start: now + 6, end: now + 9 },
                },
              } as Message.ToolPart,
            ],
          },
        ]

        const ledger = SessionCompaction.TestHooks.extractDeterministicExecutionLedger({
          sessionID: session.id,
          selectedHead: syntheticHead,
        })
        expect(ledger.filesRead).toEqual([
          { path: "src/alpha.ts", reads: 1 },
          { path: "src/beta.ts", reads: 1 },
        ])
        expect(ledger.filesMutated).toEqual(["src/alpha.ts"])
        const first = syntheticHead[0]!.parts.find(part => part.type === "tool" && part.tool === "read")
        if (first?.type !== "tool" || first.state.status !== "completed") throw new Error("Expected completed batch")
        const names = Array.from({ length: 41 }, (_, i) => `src/item-${i}.ts`)
        const pages = [names.slice(0, 16), names.slice(16, 32), names.slice(32), [{ filePath: names[0], offset: 2 }]]
        const recent = SessionCompaction.extractDeterministicExecutionLedger({
          sessionID: session.id,
          selectedHead: [{
            info: syntheticHead[0]!.info,
            parts: pages.map(files => ({ ...first, state: { ...first.state, input: { files } } })),
          }],
        })
        expect(recent.filesRead).toEqual([
          ...names.slice(2).map(path => ({ path, reads: 1 })), { path: names[0], reads: 2 },
        ])

        const attempt = (tool: string, input: unknown, error?: string): Message.ToolPart => {
          const id = Identifier.ascending("part")
          return {
            ...first, id, callID: id, tool,
            state: error ? {
              status: "error", input, time: first.state.time,
              failure: {
                kind: "tool_execution", name: "Error", message: error,
                originSite: "session.processor.tool-error", classification: "tool-execution",
              },
            } : { ...first.state, input },
          }
        }
        const failures = (...parts: Message.ToolPart[]) => SessionCompaction.extractDeterministicExecutionLedger({
          sessionID: session.id, selectedHead: [{ info: syntheticHead[0]!.info, parts }],
        }).unresolvedErrors.map(error => error.detail)
        const prefix = "bun test " + "a".repeat(120)
        expect(failures(
          attempt("bash", { command: prefix + "1" }, "first command"),
          attempt("bash", { command: prefix + "2" }),
          attempt("read", { files: ["a", "b"] }, "first batch"),
          attempt("read", { files: ["b", "a"] }),
          attempt("read", { files: [{ filePath: "c", limit: 1 }] }, "retry"),
          attempt("read", { files: [{ limit: 1, filePath: "c" }] }),
        )).toEqual([expect.stringContaining("first command"), expect.stringContaining("first batch")])
        const attempts = Array.from({ length: 11 }, (_, i) => attempt("extension", i, `failure [${i}]`))
        expect(failures(...attempts, attempt("extension", 0, "latest attempt"))).toEqual([
          ...attempts.slice(2).map((_, i) => expect.stringContaining(`failure [${i + 2}]`)),
          expect.stringContaining("latest attempt"),
        ])
        expect(ledger.recentCommands).toEqual([
          { command: "bun test test/alpha.test.ts", exit: 0, shellID: "default" },
        ])
        expect(ledger.activeBackgroundProcesses).toEqual([
          { id: "bg_dev_server", pid: 51515, tty: true, command: "bun run dev" },
        ])

        const background = (command: string, exit: number | null) => {
          const part = attempt("bash", { command, background: true })
          if (part.state.status !== "completed") throw new Error("Expected a command receipt")
          part.state.metadata = { process_id: "bg_" + command, background: true, exit }
          return part
        }
        const selectedHead = [{
          info: syntheticHead[0]!.info,
          parts: [...syntheticHead[0]!.parts, background("settled", 0), background("handoff", null)],
        }]
        const recovery = SessionRuntimeContext.ephemeralHandlesUpdate({
          messages: selectedHead, liveProcesses: [], liveShells: [], resolveSubagents: () => [],
        })
        const renderContext = await SessionCompaction.TestHooks.runtimeContext({
          sessionMemory: null,
          config: await Config.get(),
          sessionID: session.id,
          selectedHead,
        })
        const runtimeXml = renderContext()
        expect({
          lost: recovery && JSON.parse(recovery.snapshot).lostProcesses,
          outcomes: runtimeXml.split("\n").filter(line => line.includes("background=true")),
        }).toEqual({
          lost: ["bg_handoff"],
          outcomes: ["- [exit=0, background=true] settled", "- [exit=unreported, background=true] handoff"],
        })
        expect(runtimeXml).toContain("<deterministic-execution-ledger>")
        expect(runtimeXml).toContain("src/alpha.ts")
        expect(runtimeXml).toContain("process_id=bg_dev_server")

        // Verify bounded parallel chunk map-reduce executes up to 3 chunks concurrently and preserves chronological order
        let activeConcurrency = 0
        let peakConcurrency = 0
        const makeChunk = (label: string): Message.WithParts[] => [
          {
            info: {
              id: Identifier.ascending("message"),
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "openai", modelID: "gpt-test" },
              time: { created: now },
            } as Message.User,
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: "msg_u",
                type: "text",
                text: `Chunk payload ${label}`,
              } as Message.TextPart,
            ],
          },
        ]

        const folded = await SessionCompaction.TestHooks.foldCompactionChunksBounded({
          chunks: [makeChunk("C1"), makeChunk("C2"), makeChunk("C3"), makeChunk("C4")],
          prunedToolText: new Map(),
          system: ["Compaction system prompt"],
          chunkFoldPrompt: "Summarize segment",
          maxTokens: 8_000,
          user: makeChunk("U")[0]!.info as Message.User,
          agentID: "compaction",
          agent: {} as never,
          abort: new AbortController().signal,
          sessionID: session.id,
          model: {} as never,
          concurrency: 3,
          async summarizeChunk(chunkIndex) {
            activeConcurrency += 1
            if (activeConcurrency > peakConcurrency) peakConcurrency = activeConcurrency
            await new Promise((resolve) => setTimeout(resolve, 40))
            activeConcurrency -= 1
            return `Digest-for-chunk-${chunkIndex + 1}`
          },
        })

        expect(peakConcurrency).toBe(3)
        expect(folded).toContain("[Segment 1/4]\nDigest-for-chunk-1")
        expect(folded).toContain("[Segment 2/4]\nDigest-for-chunk-2")
        expect(folded).toContain("[Segment 3/4]\nDigest-for-chunk-3")
        expect(folded).toContain("[Segment 4/4]\nDigest-for-chunk-4")

        await stopBg.stop("test cleanup")
      },
    })
  }, 30_000)

  test("Pillar 4: SessionHarnessDriver processes HarnessOp submissions, streams cursor-resumable HarnessEvents, and ExtensionHost dynamically mounts & unmounts executable ToolRegistry tools", async () => {
    await using project = await memoryProject("sota-pillar4-protocol-extension-host")
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        // 1. Verify Cordis-style ExtensionHost core subsystem mounts + dynamic executable ToolProvider registration & LIFO removal
        const host = await Plugin.extensionHost()
        expect(host.hasExtension("builtin:tool-registry")).toBe(true)
        expect(host.hasExtension("builtin:shell-runtime")).toBe(true)
        expect(host.hasExtension("builtin:mcp-connector")).toBe(true)
        expect(host.hasExtension("builtin:skill-source")).toBe(true)
        expect(host.hasExtension("builtin:event-log")).toBe(true)

        const customEchoTool = Tool.define("ext_cordis_probe", {
          description: "Dynamic Cordis extension probe tool",
          parameters: z.object({ tag: z.string() }),
          async execute(args) {
            return {
              title: "Cordis Probe",
              output: `probe:${args.tag}`,
              metadata: { tag: args.tag },
            }
          },
        })

        const baselineIDs = await ToolRegistry.ids()

        await host.register({
          id: "custom:cordis-probe-tools",
          kind: "tool-group",
          register(ctx) {
            ctx.registerToolProvider("custom:cordis-probe-tools", {
              id: "custom:cordis-probe-tools",
              listToolIDs: () => ["ext_cordis_probe"],
              resolveTools: () => [customEchoTool],
            })
          },
        })

        const idsWithDynamic = await ToolRegistry.ids()
        expect(idsWithDynamic).toEqual([...baselineIDs, "ext_cordis_probe"])
        const materializedDynamic = await ToolRegistry.tools({ providerID: "openai", modelID: "gpt-test" })
        const foundDynamic = materializedDynamic.find((t) => t.id === "ext_cordis_probe")
        expect(foundDynamic?.description).toBe("Dynamic Cordis extension probe tool")

        // Unregistering the extension immediately restores the exact baseline ToolRegistry surface
        const unregistered = await host.unregister("custom:cordis-probe-tools")
        expect(unregistered).toBe(true)
        const idsAfterUnregister = await ToolRegistry.ids()
        expect(idsAfterUnregister).toEqual(baselineIDs)
        await expect(
          ToolRegistry.exactRuntimeTools(
            { providerID: "openai", modelID: "gpt-test" },
            {} as never,
            "coding",
            await Config.get(),
            ["ext_cordis_probe"],
          ),
        ).rejects.toThrow('Unknown exact registry Tool "ext_cordis_probe"')

        // 2. Verify SessionHarnessDriver Op submission (`steer`, `fork`, `subagent`, `interrupt`) & cursor-resumable `HarnessEvent` stream
        const session = await Session.create({ kind: "assistant", title: "HarnessProtocol Driver Test" })
        const port = SessionHarnessDriver.open(session.id)

        const steerReceipt = await port.submit({
          type: "steer",
          submissionID: "sub_steer_1",
          text: "Prioritize edge-case verification",
          lane: "next_step",
        })
        expect(steerReceipt.opType).toBe("steer")
        expect(steerReceipt.detail).toMatchObject({ lane: "next_step" })

        const snap = await port.snapshot()
        expect(snap.sessionID).toBe(session.id)
        expect(snap.pendingInboxCount).toBe(1)

        // Append deterministic events to SessionEventLog and verify live + cursor-resumed streaming via port.events()
        SessionEventLog.append({
          sessionID: session.id,
          kind: "user_input",
          refID: "msg_u1",
          payload: { agent: "coding" },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_call",
          refID: "part_t1",
          payload: { tool: "read" },
        })

        const firstTwo: HarnessEvent[] = []
        for await (const ev of port.events({ afterSeq: 0, follow: false })) {
          firstTwo.push(ev)
        }
        expect(firstTwo.map((e) => [e.seq, e.kind])).toEqual([
          [1, "user_input"],
          [2, "tool_call"],
        ])

        // Follow live stream starting from cursor `afterSeq: 2` and stop after 2 new live events arrive
        const liveFollowed: HarnessEvent[] = []
        const streamPromise = (async () => {
          for await (const ev of createHarnessEventStream(
            {
              listAfter: (afterSeq, kinds, limit) => SessionEventLog.list(session.id, { afterSeq, kinds, limit }),
              subscribeWake: (listener) => SessionEventLog.subscribeWake(session.id, listener),
            },
            { afterSeq: 2, follow: true, maxEvents: 2 },
          )) {
            liveFollowed.push(ev)
          }
        })()

        await new Promise((resolve) => setTimeout(resolve, 20))
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_result",
          refID: "part_t1",
          payload: { tool: "read", outcome: "completed", duration_ms: 12 },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "assistant_turn",
          refID: "msg_a1",
          payload: { finish: "stop" },
        })
        await streamPromise

        expect(liveFollowed.map((e) => [e.seq, e.kind])).toEqual([
          [3, "tool_result"],
          [4, "assistant_turn"],
        ])

        const forkReceipt = await port.submit({ type: "fork", submissionID: "sub_fork_1" })
        expect(forkReceipt.opType).toBe("fork")
        expect(typeof forkReceipt.detail?.forkedSessionID).toBe("string")
      },
    })
  }, 45_000)
})
