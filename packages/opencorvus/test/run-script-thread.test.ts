import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { CapabilityRules } from "@/capability/rules"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { FileTime } from "@/file/time"
import { ToolResultDelivery } from "@/tool/execution-mode"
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
        executionAuthority: await resolveSessionExecutionAuthority({
          sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
        }),
        executionSurface: Tool.executionSurface(["read", "run_script"], []),
      })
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

test("the worker publishes observed stdout while a script can still be stopped", async () => {
  await using project = await memoryProject("ptc-logged-stop")
  await inProject(project.path, async (ctx) => {
    const tool = await RunScriptTool.init()
    const controller = new AbortController()
    const progress: unknown[] = []
    const result = tool.execute({
      code: 'console.log("样本一：蓝色"); await new Promise(resolve => setTimeout(resolve, 1200)); return 42',
    }, {
      ...ctx,
      abort: controller.signal,
      metadata: ({ metadata }) => {
        progress.push(metadata?.output)
        controller.abort()
      },
    })
    expect(await result.catch(error => error)).toBe(controller.signal.reason)
    expect(progress).toEqual(["Stdout:\n样本一：蓝色"])
  })
})

test("a nested patch and previously logged script output share the recorded progress", async () => {
  await using project = await memoryProject("ptc-patch-progress")
  await inProject(project.path, async (ctx) => {
    const tool = await RunScriptTool.init()
    const patch = "*** Begin Patch\n*** Add File: note.txt\n+first line\n*** End Patch"
    let latest: unknown
    const result = await tool.execute({
      allow_mutations: true,
      code: `console.log("checkpoint"); await tools.apply_patch({ patchText: ${JSON.stringify(patch)} }); return "written"`,
    }, {
      ...ctx,
      executionSurface: Tool.executionSurface(["apply_patch", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
      metadata: ({ metadata }) => { latest = metadata },
    })
    expect(await fs.readFile(path.join(project.path, "note.txt"), "utf8")).toBe("first line\n")
    expect(result.output).toBe("Stdout:\ncheckpoint\n\nResult:\nwritten")
    expect(result.metadata.files).toMatchObject([{ filePath: path.join(project.path, "note.txt"), type: "add", after: "first line\n" }])
    expect(latest).toMatchObject({ output: "Stdout:\ncheckpoint", diff: expect.stringContaining("+first line") })
  })
})

test("a script can overwrite an observed file and the outer result preserves the committed revision", async () => {
  await using project = await memoryProject("ptc-read-write")
  await inProject(project.path, async (ctx) => {
    const target = path.join(project.path, "note.txt")
    await fs.writeFile(target, "before")
    const delivery = new ToolResultDelivery()
    const result = await (await RunScriptTool.init()).execute({
      allow_mutations: true,
      code: `const page = await tools.read({filePath:"note.txt"})
        await tools.write({filePath:"note.txt",content:page.metadata.preview + " and after"})
        return "done"`,
    }, {
      ...ctx,
      delivery,
      executionSurface: Tool.executionSurface(["read", "write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
    })
    delivery.delivered()
    expect(result.metadata.files).toMatchObject([{ filePath: target, before: "before", after: "before and after" }])
    const bytes = await fs.readFile(target)
    expect(bytes.toString()).toBe("before and after")
    FileTime.assert(ctx.sessionID, target, bytes)
  })
})

test("a script keeps ordered native file receipts even when its return value omits the changes", async () => {
  await using project = await memoryProject("ptc-files")
  await inProject(project.path, async (ctx) => {
    await fs.writeFile(path.join(project.path, "source.txt"), "source bytes")
    const result = await (await RunScriptTool.init()).execute({
      allow_mutations: true,
      code: `const ref = (await tools.read({filePath:"source.txt",asAttachment:true})).metadata.source
        await Promise.all([
          tools.write({filePath:"one.txt",attachmentUrl:ref.url}),
          tools.write({filePath:"note.txt",content:"notes"}),
          tools.write({filePath:"two.txt",attachmentUrl:ref.url})
        ])
        return 3`,
    }, {
      ...ctx,
      executionSurface: Tool.executionSurface(["read", "write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
    })
    expect(result.output).toBe("Result:\n3")
    expect(result.metadata.files).toMatchObject([
      { filepath: path.join(project.path, "one.txt"), exists: false, source: { size: 12 } },
      { filePath: path.join(project.path, "note.txt"), type: "add", before: "", after: "notes" },
      { filepath: path.join(project.path, "two.txt"), exists: false, source: { size: 12 } },
    ])
    expect(await fs.readFile(path.join(project.path, "two.txt"), "utf8")).toBe("source bytes")
  })
}, 30_000)

test("script replacement retains the two verified versions when the script returns only a number", async () => {
  await using project = await memoryProject("ptc-replace-original")
  await inProject(project.path, async (ctx) => {
    await fs.writeFile(path.join(project.path, "live.bin"), Buffer.from([1, 0, 3]))
    await fs.writeFile(path.join(project.path, "next.bin"), Buffer.from([1, 0, 4, 5]))
    const result = await (await RunScriptTool.init()).execute({
      allow_mutations: true,
      code: `const current = (await tools.read({filePath:"live.bin",asAttachment:true})).metadata.source
        const next = (await tools.read({filePath:"next.bin",asAttachment:true})).metadata.source
        await tools.write({filePath:"live.bin", attachmentUrl:next.url, expectedAttachmentUrl:current.url})
        return 1`,
    }, {
      ...ctx,
      executionSurface: Tool.executionSurface(["read", "write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
    })
    expect(result.output).toBe("Result:\n1")
    expect(result.metadata.files).toMatchObject([{
      filepath: path.join(project.path, "live.bin"), exists: true, previousSource: { size: 3 }, source: { size: 4 },
    }])
    expect(await fs.readFile(path.join(project.path, "live.bin"))).toEqual(Buffer.from([1, 0, 4, 5]))
  })
}, 30_000)

test("failed scripts publish the committed comparisons in their final progress", async () => {
  await using project = await memoryProject("ptc-files-partial")
  await inProject(project.path, async (ctx) => {
    let latest: unknown
    await expect((await RunScriptTool.init()).execute({
      allow_mutations: true,
      code: `await tools.write({filePath:"note.txt",content:"saved"})
        console.log("done")
        throw new Error("after write")`,
    }, {
      ...ctx,
      executionSurface: Tool.executionSurface(["write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
      metadata: ({ metadata }) => { latest = metadata },
    })).rejects.toThrow("after write")
    expect(await fs.readFile(path.join(project.path, "note.txt"), "utf8")).toBe("saved")
    expect(latest).toMatchObject({
      output: "Stdout:\ndone",
      files: [{ filePath: path.join(project.path, "note.txt"), type: "add", after: "saved" }],
    })
  })
}, 30_000)

test("script stderr is byte-bounded in progress and retained in its successful result", async () => {
  await using project = await memoryProject("ptc-logged-completion")
  await inProject(project.path, async (ctx) => {
    const tool = await RunScriptTool.init()
    const progress: unknown[] = []
    const result = await tool.execute({
      code: 'console.warn("蓝".repeat(2000)); return "finished"',
    }, { ...ctx, metadata: ({ metadata }) => progress.push(metadata?.output) })
    expect(progress).toEqual(["Stderr:\n" + "蓝".repeat(1361) + "\n\n..."])
    expect(result.output).toBe("Result:\nfinished\n\nStderr:\n" + "蓝".repeat(2000))
  })
})

test("cancels active synchronous computation while the calling thread processes its heartbeat", async () => {
  await using project = await memoryProject("ptc-thread-cancel")
  await inProject(project.path, async (ctx) => {
    const tool = await RunScriptTool.init()
    const controller = new AbortController()
    const events: string[] = []
    const progress: unknown[] = []
    const source = path.join(project.path, "entered.txt")
    await fs.writeFile(source, "THREAD_ENTERED", "utf8")
    const execution = tool
      .execute(
        {
          code: 'await tools.read({filePath:"entered.txt",limit:1}); console.log("CPU_ENTERED"); const end=Date.now()+10000; while(Date.now()<end){}; return "finished";',
          timeout_ms: 15000,
        },
        { ...ctx, abort: controller.signal, metadata: value => progress.push(value.metadata?.output) },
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
      expect(error).toBe(controller.signal.reason)
      expect(progress.at(-1)).toBe("Stdout:\nCPU_ENTERED")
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
