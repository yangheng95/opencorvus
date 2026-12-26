import { afterEach, expect, test } from "bun:test"
import { PassThrough } from "node:stream"
import path from "node:path"
import { mkdir } from "node:fs/promises"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Instance } from "@/project/instance"
import { PermissionAuthority } from "@/permission/authority"
import { Config } from "@/config/config"
import { Session } from "@/session"
import { detectPersistentShellFlavor, PersistentShellRegistry as registry, type PersistentShellSpawnInput } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { BashTool } from "@/tool/bash"
import { Tool } from "@/tool/tool"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await registry.disposeAll()
  await resetMemoryDatabase()
})

let sequence = 0
function worker(cwd: string, status = "0") {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough()
  const exit = Promise.withResolvers<number>(), output = Promise.withResolvers<void>()
  const terminate = async () => { exit.resolve(0); output.resolve() }
  const handle: ProcessSupervisor.Handle = {
    pid: 100_000 + sequence++, stdin, stdout, stderr, exited: exit.promise, outputSettled: output.promise,
    terminalFact: exit.promise.then(exitCode => ({ exitCode, signal: null })),
    settled: Promise.allSettled([exit.promise, output.promise]).then(() => undefined),
    terminate, dispose: terminate, unref() {},
  }
  const held = Promise.withResolvers<(directory: string) => void>()
  stdin.on("data", bytes => {
    const [header, cmd] = bytes.toString().split("\n")
    const token = header.split(" ")[1]
    const complete = (dir: string) => {
      stdout.write(`ready\n__OC_OUT_${token}__:${status}:${dir}\0`)
      if (cmd === "stdout-only") return
      stderr.write(`\n__OC_ERR_${token}__\n`)
    }
    if (cmd === "hold") held.resolve(complete)
    else complete(cwd)
  })
  return { handle, exit, output, held, stdout, stderr }
}

function launch(sessionID: string, shellID: string, spawnInput: Partial<PersistentShellSpawnInput> = {}, hold = false) {
  return registry.execute({
    sessionID, shellID, abort: AbortSignal.timeout(10_000), command: hold ? "hold" : "ready",
    ...(hold ? { handoff: { afterMs: 1, yielded: false, leaseMs: 30000 } } : { timeoutMs: 10_000 }),
    spawnInput: { shell: "bash", cwd: process.cwd(), env: {}, spawn: async options => worker(options.cwd).handle, ...spawnInput },
  })
}

test("persistent shell capability follows the supported worker protocols", () => {
  expect(["fish", "/bin/fish", "nu", "NU.EXE", "cmd", "pwsh.exe", "bash"].map(detectPersistentShellFlavor))
    .toEqual(["unsupported", "unsupported", "unsupported", "unsupported", "unsupported", "powershell", "posix"])
})

test("the native worker reports its directory across consecutive framed commands", async () => {
  await using project = await memoryDirectory()
  const windows = process.platform === "win32"
  const shell = windows
    ? path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "/bin/sh"
  const cwd = path.join(project.path, windows ? " inner space" : " inner\nspace ")
  await mkdir(cwd)
  let spawnMs: number | undefined
  const execute = async (command: string) => {
    const result = await registry.execute({
      sessionID: "native-frames", shellID: "directory", timeoutMs: 15000, abort: AbortSignal.timeout(20000),
      command, spawnInput: { shell, cwd, env: process.env, spawn: async options => {
        const started = performance.now()
        const handle = await ProcessSupervisor.spawnHostShell(options)
        spawnMs = performance.now() - started
        return handle
      } },
    })
    if (result.stopped) throw new Error(JSON.stringify({ spawnMs, stopped: result.stopped }))
    return result
  }
  try {
    const first = await execute(windows ? "[Console]::Write('first')" : "printf first")
    const next = await execute(windows ? "[Console]::Write('second')" : "printf second")
    expect(first).toMatchObject({ stdout: "first", cwd, exitCode: 0, reused: false })
    expect(next).toMatchObject({ stdout: "second", cwd, exitCode: 0, reused: true, pid: first.pid })
  } finally {
    await registry.disposeSession("native-frames")
  }
})

test("completion preserves the complete path through a NUL-delimited frame", async () => {
  const cwd = path.join(process.cwd(), " leading\nand trailing \t ")
  const result = await launch("frames", "path", { spawn: async () => worker(cwd, "17").handle })
  expect(result).toMatchObject({ stdout: "ready", cwd, exitCode: 17 })
  expect(registry.find("frames", "path")?.cwd).toBe(cwd)
})

test.each(["", "0suffix", "1.5", "9007199254740992"])("rejects malformed exit metadata %j", async status => {
  await expect(launch("frames", "invalid", { spawn: async () => worker(process.cwd(), status).handle }))
    .rejects.toThrow("Persistent shell protocol failure: malformed completion metadata")
})

test.each([8, 32])("the only idle victim can fund exactly one replacement at capacity %i", async limit => {
  const disposing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const session = (i: number) => "owner-" + Math.floor(i / 8)
  await launch(session(0), "idle", { acquireResources: async () => async () => {
    disposing.resolve()
    await release.promise
  } })
  await Promise.all(Array.from({ length: limit - 1 }, (_, i) => launch(session(i + 1), String(i + 1), {}, true)))
  const owner = limit === 8 ? session(0) : "another"
  const replacement = launch(owner, "first")
  try {
    await disposing.promise
    await expect(launch(owner, "second")).rejects.toThrow(limit === 8 ? "8 active persistent shells" : "32 active shells")
  } finally { release.resolve() }
  expect(await replacement).toMatchObject({ exitCode: 0, reused: false })
  const owners = new Set([session(0), session(8), session(16), session(24), owner])
  expect([...owners].reduce((n, id) => n + registry.openCount(id), 0)).toBe(limit)
})

test("queued spawn and reuse share one resource lifetime with composed startup abort and deadline", async () => {
  const events: string[] = []
  const deadlineAt = Date.now() + 5000
  const input: Partial<PersistentShellSpawnInput> = {
    deadlineAt,
    acquireResources: async () => {
      events.push("acquire")
      return async () => { events.push("release") }
    },
    spawn: async options => {
      expect(options.signal).toBeInstanceOf(AbortSignal)
      expect(options.deadlineAt).toBe(deadlineAt)
      events.push("spawn")
      return worker(options.cwd).handle
    },
  }
  const pair = await Promise.all([launch("s", "x", input), launch("s", "x", input)])
  expect(pair.map(value => value.reused)).toEqual([false, true])
  await registry.disposeSession("s")
  await expect(launch("s", "x", { ...input, spawn: async () => { throw new Error("admission failed") } }))
    .rejects.toThrow("admission failed")
  expect(events).toEqual(["acquire", "spawn", "release", "acquire", "release"])
  expect(await launch("s", "x")).toMatchObject({ reused: false, exitCode: 0 })
})

test("the worker receives abort during startup and the next occurrence obtains the released slot", async () => {
  const admitted = Promise.withResolvers<void>()
  const controller = new AbortController()
  const running = registry.execute({
    sessionID: "s", shellID: "start", command: "ready", timeoutMs: 1000, abort: controller.signal,
    spawnInput: { shell: "bash", cwd: process.cwd(), env: {}, spawn: async ({ signal }) => {
      admitted.resolve()
      return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
    } },
  })
  await admitted.promise
  controller.abort(new Error("caller cancelled startup"))
  await expect(running).rejects.toThrow("caller cancelled startup")
  expect(await launch("s", "start")).toMatchObject({ reused: false, stdout: "ready" })
})

test("worker exit waits for both pipe tails before settling a frame", async () => {
  const child = worker(process.cwd())
  const completion = registry.execute({ sessionID: "s", shellID: "tail", command: "hold",
    abort: AbortSignal.timeout(5000), timeoutMs: 5000,
    spawnInput: { shell: "bash", cwd: process.cwd(), env: {}, spawn: async () => child.handle },
  })
  await child.held.promise
  child.exit.resolve(7)
  await Bun.sleep(5)
  child.stdout.write("delayed output")
  child.stderr.write("delayed error")
  child.output.resolve()
  expect(await completion).toMatchObject({ exitCode: 7, stdout: "delayed output", stderr: "delayed error" })
})

async function context(): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Shell binding" })
  return { sessionID: session.id, messageID: "msg_shell", callID: "call_shell", agent: "coding",
    abort: AbortSignal.timeout(20000), messages: [], metadata() {},
    executionAuthority: await resolveSessionExecutionAuthority({ sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" } }),
    executionSurface: Tool.executionSurface(["bash"], []),
  }
}

test.each(["directory", "occurrence"])("authorized bash detects a changed %s before admitting the next frame", async drift => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "full_access" })
    const ctx = await context()
    const child = worker(project.path)
    const shellID = "bound"
    const dir = path.join(project.path, "changed")
    await mkdir(dir)
    const input = { command: "echo accepted", description: "binding", shell_id: shellID }
    const bash = await BashTool.init()
    await launch(ctx.sessionID, shellID, { cwd: project.path, spawn: async () => child.handle }, drift === "directory")
    const approved = PermissionAuthority.authorizeAndExecute({
      sessionID: ctx.sessionID, projectID: Instance.project.id, messageID: ctx.messageID,
      toolCallID: ctx.callID!, providerKind: "builtin", providerID: "builtin", toolName: "bash", args: input,
    }, async () => {
      if (drift === "directory") {
        const release = await child.held.promise
        setTimeout(() => release(dir), 100)
      } else {
        await registry.stop(ctx.sessionID, shellID)
        await launch(ctx.sessionID, shellID, { cwd: project.path })
      }
      return bash.execute(input, ctx)
    })
    await expect(approved).rejects.toBeInstanceOf(PermissionAuthority.StaleContinuationError)
    expect(registry.find(ctx.sessionID, shellID)?.cwd).toBe(drift === "directory" ? dir : project.path)
  } })
})

test("background bash publishes the settled streams with the terminal process receipt", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const child = worker(project.path)
    const restore = ProcessSupervisor.setFactoryForTest(async () => {
      setTimeout(() => child.exit.resolve(7), 5)
      setTimeout(() => {
        child.stdout.write("late stdout")
        child.stderr.write("late stderr")
        child.output.resolve()
      }, 40)
      return child.handle
    })
    try {
      const result = await (await BashTool.init()).execute({
        command: "echo receipt", description: "delayed streams", background: true, timeout: 10000,
      }, ctx)
      expect(result.metadata.exit).toBe(7)
      expect(result.output).toContain("late stdout")
      expect(result.output).toContain("late stderr")
    } finally { restore() }
  } })
})

test("termination drains the remaining bytes and records the first stop cause independently of the worker code", async () => {
  const controller = new AbortController()
  const child = worker(process.cwd())
  child.handle.terminate = async () => {
    child.exit.resolve(1)
    setTimeout(() => {
      child.stderr.write("termination tail")
      child.output.resolve()
    }, 10)
  }
  const completion = registry.execute({ sessionID: "s", shellID: "abort", command: "hold",
    abort: controller.signal, timeoutMs: 5000,
    spawnInput: { shell: "bash", cwd: process.cwd(), env: {}, spawn: async () => child.handle },
  })
  await child.held.promise
  const reason = new Error("caller ended frame")
  controller.abort(reason)
  expect(await completion).toMatchObject({ exitCode: null, stderr: "termination tail", stopped: { kind: "abort", reason } })
})

test("a failed pipe reports the original output failure after physical exit", async () => {
  const child = worker(process.cwd())
  const completion = registry.execute({ sessionID: "s", shellID: "failed-output", command: "hold",
    abort: AbortSignal.timeout(5000), timeoutMs: 5000,
    spawnInput: { shell: "bash", cwd: process.cwd(), env: {}, spawn: async () => child.handle },
  })
  await child.held.promise
  const failure = new Error("output stream interrupted")
  child.output.reject(failure)
  child.exit.resolve(0)
  await expect(completion).rejects.toBe(failure)
})

test("timeout snapshots the completed stdout frame before termination drains either pipe", async () => {
  const child = worker(process.cwd())
  const result = await registry.execute({
    sessionID: "timing", shellID: "partial", command: "stdout-only", timeoutMs: 100,
    abort: AbortSignal.timeout(5000),
    spawnInput: { shell: "bash", cwd: process.cwd(), env: {}, spawn: async () => child.handle },
  })
  const stop = result.stopped
  if (stop?.kind !== "timeout") throw new Error("Expected the incomplete frame to time out")
  expect([stop.stdoutDone, stop.stderrDone]).toEqual([true, false])
  expect(stop.firstOutMs).toBeGreaterThanOrEqual(0)
  expect(stop.elapsedMs).toBeGreaterThanOrEqual(stop.firstOutMs!)
})
