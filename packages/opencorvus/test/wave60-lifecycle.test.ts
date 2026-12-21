import { captureFailedUnitDiagnostics } from "@/execution-capsule/oci-task-container"
import { defaultSpawnCommand } from "@/shell/process-supervisor/spawn"
import { startScreencast, stopScreencast } from "@/browser-use/worker-entry.cast"
import type { ManagedSession, ManagedTab } from "@/browser-use/worker-entry.model"
import { runFormatterProcess } from "@/format/process"
import { afterEach, expect, spyOn, test } from "bun:test"
import { Writable } from "node:stream"
import fs from "node:fs/promises"
import path from "node:path"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { McpAuth } from "@/mcp/auth"
import { LeaseRevokedError } from "@/mcp/auth-store"
import { hostProcessAuthority } from "@/mcp/contracts"
import { createSafely } from "@/mcp/connection-factory"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { StdioTransportClosedError, SupervisedStdioClientTransport } from "@/mcp/stdio-transport"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { LspClient } from "@/lsp/client"
import { Instance } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { tmpdir } from "./fixture/fixture"

afterEach(resetMemoryDatabase)

test("a superseded MCP lease returns the typed revocation and retains the current generation", async () => {
  const key = "wave60-" + crypto.randomUUID()
  const first = await McpAuth.beginCredentialLease(key)
  const second = await McpAuth.beginCredentialLease(key)
  await expect(McpAuth.updateCodeVerifier(key, "obsolete", first)).rejects.toBeInstanceOf(LeaseRevokedError)
  expect(await McpAuth.revision(key)).toBe(second)
  await McpAuth.remove(key)
})

test("attachment admission retains the caller's exact cancellation", async () => {
  const reason = new Error("caller cancelled before publication")
  await expect(
    materializeMcpToolResult({
      projectID: "cancelled",
      signal: AbortSignal.abort(reason),
      result: { content: [{ type: "image", data: "AQ==", mimeType: "image/png" }] },
    }),
  ).rejects.toBe(reason)
})

function transport() {
  return new SupervisedStdioClientTransport(
    {
      command: process.execPath,
      args: ["-e", "process.stdin.resume()"],
    },
    hostProcessAuthority(process.cwd()),
  )
}

test("close joins a real late stdio spawn and a successor can send and close", async () => {
  const client = transport()
  const exited = Promise.withResolvers<void>()
  client.onclose = () => exited.resolve()
  const start = client.start().catch((error) => error)
  await Promise.all([client.close(), client.close(), exited.promise])
  expect(await start).toBeInstanceOf(StdioTransportClosedError)
  expect(client.pid).toBeNull()
  const next = transport()
  try {
    await next.start()
    await next.send({ jsonrpc: "2.0", method: "notifications/initialized" })
    expect(next.pid).toBeGreaterThan(0)
  } finally {
    await next.close()
  }
})

test("cancellation while awaiting the local initialize reply retires the process", async () => {
  await using root = await memoryDirectory()
  const start = path.join(root.path, "started")
  const done = path.join(root.path, "retired")
  const controller = new AbortController()
  const command = [
    process.execPath,
    "-e",
    'const fs = require("node:fs");process.stdin.once("data", () => fs.writeFileSync("started", "ready"));' +
      'process.stdin.on("end", () => fs.writeFileSync("retired", "closed"));',
  ]
  const connect = createSafely(
    "wave60",
    { type: "local", command, timeout: 30_000 },
    {
      serverID: "wave60",
      cwd: root.path,
      processAuthority: hostProcessAuthority(root.path),
      credentialAuthority: { kind: "independent" },
      signal: controller.signal,
    },
  )
  const deadline = Date.now() + 15_000
  while (!(await Bun.file(start).exists()) && Date.now() < deadline) await Bun.sleep(25)
  controller.abort(new Error("cancel initialize"))
  expect((await connect).status).toEqual({ status: "failed", error: "cancel initialize" })
  expect(await fs.readFile(done, "utf8")).toBe("closed")
})

for (const event of ["drain", "close", "error", "transport"] as const) {
  test("a backpressured MCP write settles and detaches its listeners on " + event, async () => {
    const client = transport()
    let release = () => {}
    const stdin = new Writable({
      highWaterMark: 1,
      write(_data, _encoding, next) {
        release = next
      },
    })
    const restore = ProcessSupervisor.setCommandFactoryForTest(async () => ({
      pid: 60,
      stdin,
      stdout: null,
      stderr: null,
      exited: exit.promise,
      outputSettled: Promise.resolve(),
      settled: Promise.resolve(),
      terminalFact: Promise.resolve({ exitCode: 0, signal: null }),
      async terminate() {
        exit.resolve(0)
      },
      async dispose() {
        exit.resolve(0)
      },
      unref() {},
    }))
    const exit = Promise.withResolvers<number>()
    try {
      await client.start()
      const baseline = ["drain", "close", "error"].map((name) => stdin.listenerCount(name))
      const result = client.send({ jsonrpc: "2.0", method: "notifications/initialized" }).then(
        () => "sent",
        (e) => e,
      )
      const error = new Error("broken pipe")
      if (event === "transport") void client.close()
      else if (event === "drain") release()
      else stdin.emit(event, error)
      const value = await result
      if (event === "drain") expect(value).toBe("sent")
      else if (event === "error") expect(value).toBe(error)
      else expect(value).toBeInstanceOf(StdioTransportClosedError)
      expect(["drain", "close", "error"].map((name) => stdin.listenerCount(name))).toEqual(baseline)
    } finally {
      restore()
      exit.resolve(0)
      stdin.destroy()
      await client.close()
    }
  })
}

test("browser host disposal retries the same physical child after failed settlement", async () => {
  const host = new BrowserRuntimeHost()
  const child = await ProcessSupervisor.spawnHostCommand({
    executable: process.execPath,
    args: ["-e", "process.stdin.resume()"],
    stdin: "pipe",
    cwd: process.cwd(),
  })
  Reflect.set(host, "child", child)
  const failure = new Error("delayed browser worker settlement")
  const dispose = spyOn(ProcessSupervisor, "disposeAndWaitForExit").mockRejectedValueOnce(failure)
  try {
    const initial = host.dispose()
    expect(host.dispose()).toBe(initial)
    await expect(initial).rejects.toThrow(failure.message)
    await host.dispose()
    expect(dispose.mock.calls.map(([handle]) => handle.pid)).toEqual([child.pid, child.pid])
    await child.settled
    expect(await child.exited).toBe((await child.terminalFact).exitCode ?? 1)
  } finally {
    dispose.mockRestore()
    await ProcessSupervisor.disposeAndWaitForExit(child, "test worker")
  }
})

test("timeout and explicit cancellation both retire requests on the real language-server pipe", async () => {
  await using root = await memoryDirectory()
  const server = `
    let buffer = Buffer.alloc(0)
    const cancelled = []
    const reply = (id, result) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id, result })
      process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body)
    }
    process.stdin.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        const end = buffer.indexOf("\\r\\n\\r\\n")
        if (end < 0) return
        const length = Number(buffer.toString("utf8", 0, end).split(":")[1])
        if (buffer.length < end + 4 + length) return
        const q = JSON.parse(buffer.toString("utf8", end + 4, end + 4 + length))
        buffer = buffer.subarray(end + 4 + length)
        if (q.method === "initialize") reply(q.id, { capabilities: {} })
        if (q.method === "$/cancelRequest") cancelled.push(q.params.id)
        if (q.method === "workspace/symbol" && q.params.query === "receipt") reply(q.id, cancelled)
        if (q.method === "shutdown") reply(q.id, null)
        if (q.method === "exit") process.exit(0)
      }
    })`
  const client = new LspClient({
    id: "wave60",
    cwd: root.path,
    command: [process.execPath, "-e", server],
    requestTimeoutMs: 1500,
  })
  try {
    await client.ready()
    await expect(client.workspaceSymbols("slow")).rejects.toThrow("timed out after 1500ms")
    const caller = new AbortController()
    const result = client.workspaceSymbols("cancel", caller.signal)
    await Bun.sleep(40)
    const reason = new Error("cancel workspace symbols")
    caller.abort(reason)
    await expect(result).rejects.toBe(reason)
    expect(await client.workspaceSymbols("receipt")).toEqual([2, 3])
  } finally {
    await client.dispose()
  }
})

test("a later competing Git edit returns the completed prefix and pending paths", async () => {
  await using root = await tmpdir({ git: true })
  await Instance.provideProjectIdentity({
    directory: root.path,
    fn: async () => {
      const names = ["first.txt", "second.txt", "last.txt"]
      for (const name of names) await fs.writeFile(path.join(root.path, name), "reviewed")
      const entries = (await Vcs.status())
        .filter((row) => names.includes(row.path))
        .map((row) => ({
          path: row.path,
          expectedRevision: row.revision,
          expectedEntryIdentity: row.entryIdentity,
        }))
        .sort((a, b) => names.indexOf(a.path) - names.indexOf(b.path))
      const unlink = fs.unlink
      const change = spyOn(fs, "unlink").mockImplementation(async (target) => {
        await unlink(target)
        if (path.basename(String(target)) === names[0])
          await fs.writeFile(path.join(root.path, names[1]), "other writer")
      })
      try {
        await expect(Vcs.discard({ entries, includeUntracked: true })).rejects.toMatchObject({
          name: "VcsReviewConflictError",
          data: {
            reason: "discard_partial",
            target: names[1],
            recovery: {
              completed: [names[0]],
              restored: [],
              conflicted: [names[1]],
              uncertain: [],
              pending: [names[2]],
            },
          },
        })
        expect(await fs.readFile(path.join(root.path, names[1]), "utf8")).toBe("other writer")
        expect((await Vcs.status()).map((row) => row.path).filter((file) => names.includes(file))).toEqual([
          "last.txt",
          "second.txt",
        ])
      } finally {
        change.mockRestore()
      }
    },
  })
})

test("cancelled screencast startup detaches its own protocol session and preserves a successor", async () => {
  const sent = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const commands: string[] = []
  const channel = {
    on() {},
    async send(method: string) {
      commands.push(method)
      if (method === "Page.startScreencast") {
        sent.resolve()
        await started.promise
      }
    },
    async detach() {
      commands.push("detach")
    },
  }
  const tab = {
    page: {
      context: () => ({ newCDPSession: async () => channel }),
      viewportSize: () => ({ width: 640, height: 480 }),
    },
  } as unknown as ManagedTab
  const session = { sessionId: "cast" } as ManagedSession
  const caller = new AbortController()
  const reason = new Error("subscriber cancelled")
  const request = startScreencast(session, tab, "original", caller.signal)
  await sent.promise
  caller.abort(reason)
  started.resolve()
  await expect(request).rejects.toBe(reason)
  expect(commands).toEqual(["Page.startScreencast", "Page.stopScreencast", "detach"])
  const successor = { occurrence: "successor", tab }
  session.screencast = successor
  await stopScreencast(session, "original")
  expect(session.screencast).toBe(successor)
  await stopScreencast(session, "successor")
})

test("formatter limits combined output during capture and returns normal diagnostics on retry", async () => {
  await using root = await memoryDirectory()
  const run = (code: string) =>
    runFormatterProcess(
      { kind: "host", cwd: root.path },
      {
        command: [process.execPath, "-e", code],
        captureOutput: true,
        timeoutMs: 15_000,
        env: process.env,
      },
    )
  await expect(run('process.stdout.write("x".repeat(40000)); process.stderr.write("x".repeat(40000))')).rejects.toThrow(
    "Process output exceeded 65536 bytes",
  )
  expect(await run('process.stdout.write("ready")')).toEqual({ exitCode: 0, stdout: "ready", stderr: "" })
})

test("the container controller drains real supervised command output through terminal cleanup", async () => {
  await using root = await memoryDirectory()
  const calls: string[] = []
  const restore = ProcessSupervisor.setCommandFactoryForTest((options) => {
    const action = options.args[1]!
    calls.push(options.owner + "/" + action)
    return defaultSpawnCommand({
      ...options,
      executable: process.execPath,
      args: ["-e", 'console.log(process.argv[1]); console.error("診断"); process.exitCode = 3', action],
    })
  })
  try {
    const result = await captureFailedUnitDiagnostics({
      systemctl: "systemctl",
      cwd: root.path,
      unitName: "task-test",
      environment: process.env,
    })
    expect(calls).toEqual(["show", "status", "stop", "reset-failed"].map((action) => "oci-task-controller/" + action))
    expect(result.unitProperties).toEqual({ stdout: "show", stderr: "診断", code: 3 })
    expect(result.unitReset).toEqual({ stdout: "reset-failed", stderr: "診断", code: 3 })
  } finally {
    restore()
  }
})
