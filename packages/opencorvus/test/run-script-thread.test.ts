import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { FileTime } from "@/file/time"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function inProject(directory: string, check: (ctx: Tool.Context) => Promise<void>) {
  await Instance.provide({
    directory,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Thread ownership contract" })
      await check({
        sessionID: session.id,
        messageID: Identifier.ascending("message"),
        callID: Identifier.ascending("call"),
        agent: "coding",
        abort: new AbortController().signal,
        messages: [],
        metadata: async () => {},
        executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID: session.id },
        executionSurface: Tool.executionSurface(["read", "run_script"], []),
      } as Tool.Context)
    },
  })
}

async function waitForRead(sessionID: string, file: string) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const receipt = FileTime.get(sessionID, file)
    if (receipt) return receipt
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error("The actual read tool did not produce its session receipt")
}

test("cancels active synchronous computation while the calling thread processes its heartbeat", async () => {
  await using project = await memoryProject("ptc-thread-cancel")
  await inProject(project.path, async (ctx) => {
    const tool = await RunScriptTool.init()
    const controller = new AbortController()
    const events: string[] = []
    const source = path.join(project.path, "entered.txt")
    await fs.writeFile(source, "THREAD_ENTERED", "utf8")
    const execution = tool
      .execute(
        {
          code: 'await tools.read({filePath:"entered.txt",limit:1}); console.log("CPU_ENTERED"); const end=Date.now()+10000; while(Date.now()<end){}; return "finished";',
          timeout_ms: 15000,
        },
        { ...ctx, abort: controller.signal },
      )
      .catch((cause: unknown) => cause)
    expect(await waitForRead(ctx.sessionID, source)).toBeString()
    const heartbeat = setTimeout(() => events.push("heartbeat"), 200)
    const cancel = setTimeout(() => {
      events.push("cancel")
      controller.abort()
    }, 1000)
    try {
      const error = await execution
      events.push("settled")
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain("PTC script aborted")
      expect((error as Error).message).toContain("CPU_ENTERED")
      expect(events).toEqual(["heartbeat", "cancel", "settled"])
      const next = await tool.execute({ code: "return { afterCancellation: 37 };" }, ctx)
      expect(next.output).toBe('Result:\n{\n  "afterCancellation": 37\n}')
    } finally {
      clearTimeout(heartbeat)
      clearTimeout(cancel)
    }
  })
})

test("returns bounded computation after its caller has completed independent work", async () => {
  await using project = await memoryProject("ptc-thread-normal")
  await inProject(project.path, async (ctx) => {
    const events: string[] = []
    const tool = await RunScriptTool.init()
    const source = path.join(project.path, "entered.txt")
    await fs.writeFile(source, "THREAD_ENTERED", "utf8")
    const script = tool
      .execute(
        {
          code: 'await tools.read({filePath:"entered.txt",limit:1}); const end=Date.now()+600; while(Date.now()<end){}; return 37;',
        },
        ctx,
      )
      .then((result) => {
        events.push("script")
        return result
      })
    expect(await waitForRead(ctx.sessionID, source)).toBeString()
    await new Promise<void>((resolve) =>
      setTimeout(() => {
        events.push("caller")
        resolve()
      }, 100),
    )
    const result = await script
    expect(events).toEqual(["caller", "script"])
    expect(result.output).toBe("Result:\n37")
  })
})

test("reports the original syntax error contract across thread transport", async () => {
  await using project = await memoryProject("ptc-thread-syntax")
  await inProject(project.path, async (ctx) => {
    const error = await (await RunScriptTool.init())
      .execute({ code: "const broken: = 1;" }, ctx)
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/^PTC run_script failed: SyntaxError:/)
  })
})

test("parallel scripts read identical relative paths under each original project authority", async () => {
  await using north = await memoryProject("ptc-thread-north")
  await using south = await memoryProject("ptc-thread-south")
  await fs.writeFile(path.join(north.path, "source.txt"), "NORTH_ORIGINAL", "utf8")
  await fs.writeFile(path.join(south.path, "source.txt"), "SOUTH_ORIGINAL", "utf8")
  const values = await Promise.all(
    [north, south].map(async (project) => {
      let output = ""
      await inProject(project.path, async (ctx) => {
        const result = await (
          await RunScriptTool.init()
        ).execute(
          {
            code: 'const source=await tools.read({filePath:"source.txt",limit:1}); return source.output;',
          },
          ctx,
        )
        expect(result.metadata).toMatchObject({ rpcCalls: 1, hasResult: true })
        output = result.output
      })
      return output
    }),
  )
  expect(values[0]).toContain("1: NORTH_ORIGINAL")
  expect(values[1]).toContain("1: SOUTH_ORIGINAL")
})
