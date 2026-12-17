import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PassThrough } from "node:stream"
import { finished } from "node:stream/promises"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { runHostBrowserNodeSidecar, runTaskBrowserNodeSidecar } from "../src/browser/runtime/node-executor"
import { isBrowserPreviewTargetVisible, waitForBrowserPreviewUrlReachable } from "../src/browser-preview/liveness"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { Identifier } from "../src/id/id"
import { MCP } from "../src/mcp"
import {
  authorWorkArtifactPresentation,
  defaultWorkArtifactPresentationDependencies,
  type WorkArtifactPresentationDependencies,
} from "../src/work-artifact/presentation"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { runFormatterProcess } from "../src/format/process"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { which } from "../src/util/which"
import { resolveSessionExecutionAuthority, runtimeExecutionOwner } from "../src/engine/task-session-lineage"
import { ProcessSupervisor } from "../src/shell/process-supervisor"
import { Truncate } from "../src/tool/truncation"
import { Tool } from "../src/tool/tool"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { PermissionAuthority } from "../src/permission/authority"
import { SessionStatus } from "../src/session/status"

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "base",
  version: "2026.08.06.1",
  packageDigest: "a".repeat(64),
}

afterAll(async () => {
  await resetMemoryDatabase()
})

async function minimalPresentationBytes() {
  const output = new Uint8ArrayWriter()
  const zip = new ZipWriter(output)
  await zip.add("[Content_Types].xml", new TextReader("<Types/>"))
  await zip.add("_rels/.rels", new TextReader("<Relationships/>"))
  await zip.add("ppt/presentation.xml", new TextReader('<p:presentation xmlns:p="urn:p"/>'))
  await zip.add("ppt/slides/slide1.xml", new TextReader('<p:sld xmlns:p="urn:p"/>'))
  await zip.close()
  return Buffer.from(await output.getData())
}

async function writeMcpFixture(file: string) {
  await fs.writeFile(
    file,
    [
      "import readline from 'node:readline';",
      "const rl=readline.createInterface({input:process.stdin});",
      "const send=(value)=>process.stdout.write(JSON.stringify(value)+'\\n');",
      "rl.on('line',(line)=>{const request=JSON.parse(line); if(request.method==='initialize') return send({jsonrpc:'2.0',id:request.id,result:{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'authority-fixture',version:'1'}}}); if(request.method==='tools/list') return send({jsonrpc:'2.0',id:request.id,result:{tools:[{name:'authority_echo',description:'Echo process authority cwd',inputSchema:{type:'object',properties:{},additionalProperties:false}}]}}); if(request.method==='tools/call') return send({jsonrpc:'2.0',id:request.id,result:{content:[{type:'text',text:process.cwd()}]}});});",
    ].join("\n"),
    { flag: "wx" },
  )
}

test("active preview HTTP checks share the original request across concurrent targets", async () => {
  let visits = 0
  const servers = Array.from({ length: 2 }, () => Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/original") visits++
      return new Response(null, { status: 204 })
    },
  }))
  try {
    const check = (pathname: string, index = 0) => isBrowserPreviewTargetVisible({
      url: `http://127.0.0.1:${servers[index]!.port}/${pathname}`,
    })
    const original = check("original#first")
    const others = Array.from({ length: 256 }, (_, i) => check(String(i), i % servers.length))
    const joined = check("original#second")
    const requests = [original, ...others, joined]
    expect(await Promise.all(requests)).toEqual(Array<boolean>(258).fill(true))
    expect(visits).toBe(1)
    expect(await check("original")).toBe(true)
    expect(visits).toBe(2)
  } finally {
    await Promise.all(servers.map(server => server.stop(true)))
  }
})

describe("explicit conversation and Task execution authority", () => {
  test("routes Formatter, Browser, MCP, and Office through their exact process owners", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Process authority contract" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        persistTask({
          taskID,
          rootSession: session,
          now,
          title: "Process authority contract",
          request: "Execute exact Host and Task process contracts",
          productPillar: "code",
          metadata: {},
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: project.path,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const hostSession = await Session.create({ kind: "assistant", title: "Host authority contract" })
        const hostDirectory = path.join(project.path, "host-control")
        await fs.mkdir(hostDirectory)
        const delegatedWorktree = path.join(project.path, ".opencorvus", ".r", "w", "authority-worker")
        await fs.mkdir(delegatedWorktree, { recursive: true })
        const delegatedSession = await Session.createNext({
          kind: "delegated-worker",
          parentID: session.id,
          directory: delegatedWorktree,
          title: "Delegated worktree authority contract",
        })
        const taskAuthority = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "task", taskID },
        })
        const conversationAuthority = await resolveSessionExecutionAuthority({
          sessionID: hostSession.id,
          projectID: Instance.project.id,
          expected: runtimeExecutionOwner(undefined),
        })
        const delegatedTaskAuthority = await resolveSessionExecutionAuthority({
          sessionID: delegatedSession.id,
          projectID: Instance.project.id,
          expected: { kind: "task", taskID },
        })
        if (
          taskAuthority.kind !== "task" ||
          conversationAuthority.kind !== "conversation" ||
          delegatedTaskAuthority.kind !== "task"
        ) {
          throw new Error("Session process authority contract resolved an unexpected owner")
        }
        expect(delegatedTaskAuthority).toEqual({
          kind: "task",
          sessionID: delegatedSession.id,
          projectID: Instance.project.id,
          taskID,
          directory: delegatedWorktree,
        })
        const terminalInput = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "orchestrator",
          time: { created: Date.now() },
          agent: "orchestrator",
          model: { providerID: "test", modelID: "test-model" },
        })
        SessionStatus.beginExecutionOccurrence(session.id, terminalInput.id, new AbortController().signal)
        await SessionStatus.set(session.id, { type: "terminal", reason: "completed" }, {})
        const terminalFollowupAuthority = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: runtimeExecutionOwner({ taskID }),
        })
        expect({ status: SessionStatus.get(session.id), authority: terminalFollowupAuthority }).toEqual({
          status: { type: "terminal", reason: "completed" },
          authority: taskAuthority,
        })
        const largeOutput = "authority-output\n".repeat(4_000)
        const recoverySurface = Tool.executionSurface(["read"], [])
        const [taskTruncation, conversationTruncation] = await Promise.all([
          Truncate.output(largeOutput, { sessionID: session.id, executionAuthority: taskAuthority }, recoverySurface),
          Truncate.output(
            largeOutput,
            { sessionID: hostSession.id, executionAuthority: conversationAuthority },
            recoverySurface,
          ),
        ])
        if (!taskTruncation.truncated || !taskTruncation.outputPath || !conversationTruncation.truncated || !conversationTruncation.outputPath) {
          throw new Error("Authority output fixture did not exercise persisted truncation")
        }
        expect({
          taskOutputDirectory: path.dirname(taskTruncation.outputPath),
          conversationOutputDirectory: path.dirname(conversationTruncation.outputPath),
          taskOutput: await fs.readFile(taskTruncation.outputPath, "utf8"),
          conversationOutput: await fs.readFile(conversationTruncation.outputPath, "utf8"),
        }).toEqual({
          taskOutputDirectory: ProjectRuntimePaths.toolOutputDir(project.path, taskID, session.id),
          conversationOutputDirectory: ProjectRuntimePaths.rootSessionToolOutputDir(project.path, hostSession.id),
          taskOutput: largeOutput,
          conversationOutput: largeOutput,
        })
        const taskProcessAuthority = { kind: "task" as const, taskID, cwd: project.path }
        const conversationProcessAuthority = { kind: "host" as const, cwd: hostDirectory }

        const formatterScript = "process.stdout.write(process.cwd())"
        const taskFormatter = await runFormatterProcess(taskProcessAuthority, {
          command: [process.execPath, "-e", formatterScript],
          timeoutMs: 10_000,
          captureOutput: true,
        })
        const hostFormatter = await runFormatterProcess(conversationProcessAuthority, {
          command: [process.execPath, "-e", formatterScript],
          timeoutMs: 10_000,
          captureOutput: true,
        })
        expect([taskFormatter, hostFormatter]).toEqual([
          { exitCode: 0, stdout: project.path, stderr: "" },
          { exitCode: 0, stdout: hostDirectory, stderr: "" },
        ])

        const browserInput = {
          runtime: {
            nodeExecutable:
              which("node") ??
              (() => {
                throw new Error("Node runtime is required")
              })(),
            playwrightRequirePath: process.execPath,
            packaged: false,
          },
          script:
            "const value=JSON.parse(Buffer.from(process.argv[2],'base64').toString('utf8'));process.stdout.write(JSON.stringify({cwd:process.cwd(),value}));",
          payload: { authority: "exact" },
          inactivityTimeoutMs: 10_000,
          label: "process authority browser protocol",
        }
        const taskBrowser = await runTaskBrowserNodeSidecar<{ cwd: string; value: { authority: string } }>(
          taskProcessAuthority,
          browserInput,
        )
        const hostBrowser = await runHostBrowserNodeSidecar<{ cwd: string; value: { authority: string } }>(
          conversationProcessAuthority.cwd,
          browserInput,
        )
        expect([taskBrowser.result, hostBrowser.result]).toEqual([
          { cwd: project.path, value: { authority: "exact" } },
          { cwd: hostDirectory, value: { authority: "exact" } },
        ])

        using previewServer = Bun.serve({
          port: 0,
          fetch(request) {
            return new Response(new URL(request.url).pathname === "/ready" ? "ready" : "missing", {
              status: new URL(request.url).pathname === "/ready" ? 200 : 404,
            })
          },
        })
        const previewBaseUrl = `http://127.0.0.1:${previewServer.port}`
        await expect(isBrowserPreviewTargetVisible({ url: `${previewBaseUrl}/ready`, taskID }))
          .rejects.toThrow(`Task ${taskID} Browser preview liveness requires an exact cwd`)
        expect({
          recoveredVisibility: await isBrowserPreviewTargetVisible({ url: `${previewBaseUrl}/ready`, taskID, cwd: project.path }),
          reachable: await waitForBrowserPreviewUrlReachable(`${previewBaseUrl}/ready`, {
            taskID,
            cwd: project.path,
            timeoutMs: 1_000,
            intervalMs: 10,
          }),
          rejectedStatus: await waitForBrowserPreviewUrlReachable(`${previewBaseUrl}/missing`, {
            taskID,
            cwd: project.path,
            timeoutMs: 0,
            intervalMs: 10,
          }),
        }).toEqual({ recoveredVisibility: true, reachable: true, rejectedStatus: false })

        const mcpFixture = path.join(project.path, "authority-mcp.mjs")
        await writeMcpFixture(mcpFixture)
        const mcp = { type: "local" as const, command: [process.execPath, mcpFixture], timeout: 10_000 }
        const owner = MCP.createScopedConnectionOwner("authority-owner")
        try {
          await MCP.scopedToolInfo({
            key: "authority-fixture",
            mcp,
            cwd: project.path,
            connectionOwner: owner,
            connectionIdentity: "shared-logical-server",
            processAuthority: MCP.taskProcessAuthority(taskAuthority.taskID, taskAuthority.directory),
            toolName: "authority_echo",
          })
          const taskResult = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_task_mcp_authority",
              toolCallID: "call_task_mcp_authority",
              providerKind: "mcp",
              providerID: "authority-fixture",
              providerDigest: "a".repeat(64),
              toolName: "authority_echo",
              args: {},
            },
            () =>
              MCP.callScopedTool({
                key: "authority-fixture",
                mcp,
                cwd: project.path,
                connectionOwner: owner,
                connectionIdentity: "shared-logical-server",
                processAuthority: MCP.taskProcessAuthority(taskAuthority.taskID, taskAuthority.directory),
                toolName: "authority_echo",
                args: {},
              }),
          )
          await MCP.scopedToolInfo({
            key: "authority-fixture",
            mcp,
            cwd: hostDirectory,
            connectionOwner: owner,
            connectionIdentity: "shared-logical-server",
            processAuthority: MCP.hostProcessAuthority(conversationProcessAuthority.cwd),
            toolName: "authority_echo",
          })
          const hostResult = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: hostSession.id,
              messageID: "msg_host_mcp_authority",
              toolCallID: "call_host_mcp_authority",
              providerKind: "mcp",
              providerID: "authority-fixture",
              providerDigest: "a".repeat(64),
              toolName: "authority_echo",
              args: {},
            },
            () =>
              MCP.callScopedTool({
                key: "authority-fixture",
                mcp,
                cwd: hostDirectory,
                connectionOwner: owner,
                connectionIdentity: "shared-logical-server",
                processAuthority: MCP.hostProcessAuthority(conversationProcessAuthority.cwd),
                toolName: "authority_echo",
                args: {},
              }),
          )
          expect([taskResult.content, hostResult.content]).toEqual([
            [{ type: "text", text: project.path }],
            [{ type: "text", text: hostDirectory }],
          ])
        } finally {
          await owner.close()
        }

        const officeCalls: Array<{ owner: string; cwd: string; operation: string }> = []
        const officeDependencies: WorkArtifactPresentationDependencies = {
          async officeCliPath() {
            return process.execPath
          },
          async runtimeIdentity() {
            throw new Error("Office runtime identity is not part of authoring")
          },
          async runOfficeCli(input) {
            officeCalls.push({
              owner:
                input.executionAuthority.kind === "task"
                  ? `task:${input.executionAuthority.taskID}`
                  : `conversation:${input.executionAuthority.sessionID}`,
              cwd: input.cwd,
              operation: input.args[0]!,
            })
            if (input.args[0] === "create") await fs.writeFile(input.args[1]!, await minimalPresentationBytes())
            if (input.args[0] === "batch") {
              return {
                code: 0,
                stdout: Buffer.from(JSON.stringify({
                  success: true,
                  data: {
                    results: [{ index: 0, success: true }],
                    summary: { total: 1, executed: 1, succeeded: 1, failed: 0, skipped: 0 },
                  },
                })),
                stderr: Buffer.alloc(0),
              }
            }
            return { code: 0, stdout: Buffer.from('{"success":true,"data":{}}'), stderr: Buffer.alloc(0) }
          },
        }
        const office = await authorWorkArtifactPresentation({
          raw: {
            profile: "office.presentation@1",
            filename: "authority.pptx",
            locale: "en-US",
            aspect_ratio: "16:9",
            slides: [{ title: "Authority", background: "#FFFFFF", elements: [] }],
          },
          executionAuthority: taskAuthority,
          abort: new AbortController().signal,
          dependencies: officeDependencies,
        })
        const conversationOffice = await authorWorkArtifactPresentation({
          raw: {
            profile: "office.presentation@1",
            filename: "conversation-authority.pptx",
            locale: "en-US",
            aspect_ratio: "16:9",
            slides: [{ title: "Conversation Authority", background: "#FFFFFF", elements: [] }],
          },
          executionAuthority: conversationAuthority,
          abort: new AbortController().signal,
          dependencies: officeDependencies,
        })
        expect({
          slideTitles: [office.slideTitles, conversationOffice.slideTitles],
          operations: officeCalls.map((call) => call.operation),
          owners: officeCalls.map((call) => call.owner),
        }).toEqual({
          slideTitles: [["Authority"], ["Conversation Authority"]],
          operations: ["create", "batch", "create", "batch"],
          owners: [
            `task:${taskID}`,
            `task:${taskID}`,
            `conversation:${hostSession.id}`,
            `conversation:${hostSession.id}`,
          ],
        })

        const officeCliExecutable = path.join(project.path, "officecli-authority")
        const defaultOfficeSpawns: Array<{ cwd?: string; executable: string; args: string[] }> = []
        const originalOfficeCliPath = defaultWorkArtifactPresentationDependencies.officeCliPath
        const restoreProcessFactory = ProcessSupervisor.setCommandFactoryForTest(async (options) => {
          defaultOfficeSpawns.push({ cwd: options.cwd, executable: options.executable, args: options.args })
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          const outputSettled = Promise.all([finished(stdout, { cleanup: true }), finished(stderr, { cleanup: true })]).then(() => undefined)
          stdout.end('{"success":true,"data":{"authority":"task"}}')
          stderr.end()
          return {
            pid: 43210,
            stdin: null,
            stdout,
            stderr,
            exited: Promise.resolve(0),
            terminalFact: Promise.resolve({ exitCode: 0, signal: null }),
            outputSettled,
            settled: outputSettled,
            async terminate() {},
            async dispose() {},
            unref() {},
          }
        })
        defaultWorkArtifactPresentationDependencies.officeCliPath = async () => officeCliExecutable
        try {
          const defaultOfficeResult = await defaultWorkArtifactPresentationDependencies.runOfficeCli({
            executionAuthority: taskAuthority,
            args: ["validate", "authority.pptx", "--json"],
            cwd: project.path,
            abort: new AbortController().signal,
          })
          expect({
            exitCode: defaultOfficeResult.code,
            payload: JSON.parse(defaultOfficeResult.stdout.toString()),
            spawns: defaultOfficeSpawns,
          }).toEqual({
            exitCode: 0,
            payload: { success: true, data: { authority: "task" } },
            spawns: [
              {
                cwd: project.path,
                executable: officeCliExecutable,
                args: ["validate", "authority.pptx", "--json"],
              },
            ],
          })
        } finally {
          defaultWorkArtifactPresentationDependencies.officeCliPath = originalOfficeCliPath
          restoreProcessFactory()
        }

        let nextPID = 44000
        const restoreCheckpointFactory = ProcessSupervisor.setCommandFactoryForTest(async () => {
          let finish!: (code: number) => void
          const exited = new Promise<number>((resolve) => (finish = resolve))
          const stdout = new PassThrough()
          const stderr = new PassThrough()
          const outputSettled = Promise.all([finished(stdout, { cleanup: true }), finished(stderr, { cleanup: true })]).then(() => undefined)
          const settled = Promise.all([exited, outputSettled]).then(() => undefined)
          let disposed = false
          const close = () => {
            if (disposed) return
            disposed = true
            stdout.end()
            stderr.end()
            stdout.resume()
            stderr.resume()
            finish(0)
          }
          return {
            pid: nextPID++,
            stdin: null,
            stdout,
            stderr,
            exited,
            terminalFact: exited.then((exitCode) => ({ exitCode, signal: null })),
            outputSettled,
            settled,
            async terminate() {
              close()
            },
            async dispose() {
              close()
            },
            unref() {},
          }
        })
        try {
          const first = await ProcessSupervisor.spawnTaskCommand(
            { taskID, cwd: project.path },
            { executable: process.execPath, args: ["--version"] },
          )
          expect(ProcessSupervisor.taskMetricsSnapshot(taskID)).toEqual({
            live: 1,
            owners: { unclassified: { count: 1, pids: [first.pid] } },
          })
          let enterFirst!: () => void
          const firstEntered = new Promise<void>((resolve) => (enterFirst = resolve))
          let releaseFirst!: () => void
          const firstReleased = new Promise<void>((resolve) => (releaseFirst = resolve))
          const order: string[] = []
          const checkpointA = ProcessSupervisor.withTaskCheckpointLease(taskID, async () => {
            order.push("checkpoint-a")
            enterFirst()
            await firstReleased
          })
          await firstEntered
          const secondSpawn = ProcessSupervisor.spawnTaskCommand(
            { taskID, cwd: project.path },
            { executable: process.execPath, args: ["--version"] },
          )
          const checkpointB = ProcessSupervisor.withTaskCheckpointLease(taskID, async () => {
            order.push("checkpoint-b")
          })
          releaseFirst()
          const second = await secondSpawn
          expect(ProcessSupervisor.taskMetricsSnapshot(taskID)).toEqual({
            live: 1,
            owners: { unclassified: { count: 1, pids: [second.pid] } },
          })
          await Promise.all([checkpointA, checkpointB])
          await second.dispose()
          expect({ order, firstExit: await first.exited, secondExit: await second.exited }).toEqual({
            order: ["checkpoint-a", "checkpoint-b"],
            firstExit: 0,
            secondExit: 0,
          })
        } finally {
          restoreCheckpointFactory()
        }
      },
    })
  }, 30_000)
})
