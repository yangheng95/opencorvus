import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Session } from "@/session"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function inProject(check: (tool: Awaited<ReturnType<typeof RunScriptTool.init>>, ctx: Tool.Context) => Promise<void>) {
  await using project = await memoryProject("ptc-result-integrity")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Real worker result integrity" })
    await check(await RunScriptTool.init(), {
      sessionID: session.id, messageID: Identifier.ascending("message"), callID: Identifier.ascending("call"),
      agent: "coding", abort: new AbortController().signal, messages: [], metadata: async () => {},
      executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID: session.id },
      executionSurface: Tool.executionSurface(["read", "run_script"], []),
    } as Tool.Context)
  } })
}

test("retains a complete structured result in the authoritative recovery file", async () => {
  await inProject(async (tool, ctx) => {
    const value = { records: Array.from({ length: 2400 }, (_, index) => ({ id: index + 1, note: "公开🙂登记".repeat(20) })), total: 2400 }
    const result = await tool.execute({ code: 'return {records:Array.from({length:2400},(_,index)=>({id:index+1,note:"公开🙂登记".repeat(20)})),total:2400};' }, ctx)
    const metadata = result.metadata as Record<string, unknown>
    expect(metadata).toMatchObject({ rpcCalls: 0, hasResult: true, truncated: true })
    const outputPath = String(metadata.outputPath)
    expect(path.dirname(outputPath)).toBe(ProjectRuntimePaths.rootSessionToolOutputDir(Instance.project.worktree, ctx.sessionID))
    const original = await fs.readFile(outputPath, "utf8")
    expect(original).toBe(`Result:\n${JSON.stringify(value, null, 2)}`)
    expect(JSON.parse(original.slice("Result:\n".length))).toEqual(value)
  })
})

test("retains full stdout, structured result and stderr in their original sections", async () => {
  await inProject(async (tool, ctx) => {
    const lines = Array.from({ length: 1600 }, (_, index) => `${index}:公开🙂输出记录${"·".repeat(30)}`)
    const stderr = "诊断🚀".repeat(20000) + "END-DIAGNOSTIC"
    const result = await tool.execute({ code: 'for(let i=0;i<1600;i++)console.log(`${i}:公开🙂输出记录${"·".repeat(30)}`);process.stderr.write("诊断🚀".repeat(20000)+"END-DIAGNOSTIC");return {records:1600,complete:true};' }, ctx)
    const metadata = result.metadata as Record<string, unknown>
    expect(metadata).toMatchObject({ hasResult: true, truncated: true })
    const original = await fs.readFile(String(metadata.outputPath), "utf8")
    expect(original).toBe(`Stdout:\n${lines.join("\n")}\n\nResult:\n${JSON.stringify({ records: 1600, complete: true }, null, 2)}\n\nStderr:\n${stderr}`)
  })
})

test("returns the explicit successful empty-result contract", async () => {
  await inProject(async (tool, ctx) => {
    const result = await tool.execute({ code: "return undefined;" }, ctx)
    expect(result.output).toBe("(script completed with no output)")
    expect(result.metadata).toMatchObject({ rpcCalls: 0, hasResult: true, truncated: false })
  })
})

test("executes the declared TypeScript body through the worker runtime", async () => {
  await inProject(async (tool, ctx) => {
    const result = await tool.execute({ code: "const value: number = 37; return {typedWorker:value};" }, ctx)
    expect(result.output).toBe(`Result:\n${JSON.stringify({ typedWorker: 37 }, null, 2)}`)
    expect(result.metadata).toMatchObject({ rpcCalls: 0, hasResult: true, truncated: false })
  })
})

for (const exitCode of [0, 9]) {
  test(`maps worker exit ${exitCode} to its explicit protocol error and captured diagnostic`, async () => {
    await inProject(async (tool, ctx) => {
      await expect(tool.execute({ code: `console.error("worker-exit-${exitCode}");process.exit(${exitCode});` }, ctx))
        .rejects.toMatchObject({ name: "RunScriptWorkerError", data: {
          reason: exitCode === 0 ? "worker_result" : "worker_exit", exitCode,
          message: expect.stringContaining(`worker-exit-${exitCode}`),
        } })
    })
  })
}

test("maps an unserializable function result to the explicit result-frame error", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: "return function unsupportedResult() {};" }, ctx))
      .rejects.toMatchObject({ name: "RunScriptWorkerError", data: { reason: "worker_result", exitCode: 0 } })
  })
})

test("preserves a script-authored failure as a tool execution error", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: 'throw new Error("source-contract-failure");' }, ctx))
      .rejects.toThrow("PTC run_script failed: Error: source-contract-failure")
  })
})

test("delivers a complete large script-authored error frame before worker exit", async () => {
  await inProject(async (tool, ctx) => {
    const message = "公开🙂错误".repeat(100000) + "END-WORKER-ERROR"
    const error = await tool.execute({
      code: 'throw new Error("公开🙂错误".repeat(100000) + "END-WORKER-ERROR");',
    }, ctx).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message.indexOf(`PTC run_script failed: Error: ${message}`)).toBe(0)
  })
})

test("reports the configured execution timeout after the real worker settles", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: "await new Promise(resolve=>setTimeout(resolve,30000));", timeout_ms: 500 }, ctx))
      .rejects.toThrow("PTC run_script timed out after 500ms")
  })
})

test("reports an explicit cancellation after the real worker settles", async () => {
  await inProject(async (tool, ctx) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 500)
    try {
      await expect(tool.execute({ code: "await new Promise(resolve=>setTimeout(resolve,30000));" }, { ...ctx, abort: controller.signal }))
        .rejects.toThrow("PTC script aborted")
    } finally { clearTimeout(timer) }
  })
})

test("the declared script call budget completes 100 real reads with their source text", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "rpc-budget.txt"), "RPC_BOUNDARY_READY", "utf8")
    expect(tool.description).toContain("at most 100 total host-tool calls across all concurrent branches")
    const result = await tool.execute({
      code: 'let reads=0,last="";for(let i=0;i<100;i++){const page=await tools.read({filePath:"rpc-budget.txt",limit:1});last=page.output;reads++;}return {reads,last};',
      timeout_ms: 120000,
    }, ctx)
    expect(result.metadata).toMatchObject({ rpcCalls: 100, hasResult: true, truncated: false })
    const returned = JSON.parse(result.output.slice("Result:\n".length))
    expect(returned.reads).toBe(100)
    expect(returned.last).toContain("1: RPC_BOUNDARY_READY")
  })
})

test("a script exceeding its declared call budget returns the exact execution error", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "rpc-budget.txt"), "RPC_BOUNDARY_READY", "utf8")
    await expect(tool.execute({
      code: 'for(let i=0;i<101;i++)await tools.read({filePath:"rpc-budget.txt",limit:1});return "completed";',
      timeout_ms: 120000,
    }, ctx)).rejects.toThrow("PTC run_script failed: Error: PTC exceeded max tool RPC calls (100)")
  })
})
