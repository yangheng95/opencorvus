import {local} from "../../src/cli/interactive/i18n"
import { expect, test } from "bun:test"
import { PassThrough } from "node:stream"
import { spawn } from "node:child_process"
import { once } from "node:events"
import path from "node:path"
import fs from "node:fs/promises"
import yargs, { type CommandModule } from "yargs"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { memoryDirectory } from "../fixture/memory"
import { withTarget } from "../../src/cli/execution/target"
import { sessionSettings } from "../../src/cli/interactive/onboarding"
import { submit } from "../../src/cli/execution/actions"
import { attachments } from "../../src/cli/execution/attachments"
import { readInput } from "../../src/cli/execution/run"
import { validateInteractiveOutput } from "../../src/cli/cmd/interactive"
import { attachBaseUrl } from "../../src/cli/cmd/attach"
import { RunCommand } from "../../src/cli/cmd/run"
import { ResumeCommand } from "../../src/cli/cmd/resume"
import { ForkCommand } from "../../src/cli/cmd/fork"
import { ReviewCommand } from "../../src/cli/cmd/review"
import { StatusCommand } from "../../src/cli/cmd/status"
import { DoctorCommand } from "../../src/cli/cmd/doctor"

const root = path.resolve(import.meta.dir, "../..")

test("every execution command rejects empty and malformed remote addresses before dispatch", () => {
  for (const command of [RunCommand, ResumeCommand, ForkCommand, ReviewCommand, StatusCommand, DoctorCommand]) {
  if (typeof command.command !== "string") throw new Error("Expected an execution command name")
    const name = command.command.split(" ")[0]!
    for (const [flag, value] of [
      ["--attach", ""],
      ["--url", "  "],
      ["--attach", "ftp://host"],
      ["--url", "localhost:70000"],
    ] as const) {
      const parse = () =>
        yargs()
          .exitProcess(false)
          .strict()
          .command({ ...command, handler() {} } as CommandModule)
          .fail((message, cause) => {
            throw cause ?? new Error(message)
          })
          .parseSync([name, flag, value])
      expect(parse).toThrow(value.trim() ? local("valid HTTP(S)", "有效的 HTTP(S)") : local("one non-empty value", "一个非空值"))
    }
  }
  for (const value of [
    "",
    " ",
    "http://",
    "https://a:b@host",
    "bad host",
    "not-a-url",
    "localhost:bad",
  ]) {
    expect(() => attachBaseUrl(value)).toThrow(TypeError)
  }
  expect(attachBaseUrl(" [::1]:8181/ ")).toBe("http://[::1]:8181/")
  expect(attachBaseUrl("http:///host")).toBe("http://host/")
})

test("the implicit root reports invalid session input as one JSON event", () => {
  const result = Bun.spawnSync([process.execPath, "src/index.ts", "--format=json", "--session", "bad"], {
    cwd: root,
    env: currentTestChildEnvironment(),
    stdin: "ignore",
  })
  expect(result.exitCode).toBe(1)
  expect(JSON.parse(result.stdout.toString())).toMatchObject({
    type: "error",
    error: { name: "TypeError", data: { message: local("Invalid --session: Invalid canonical session identifier", "无效的 --session：会话标识格式无效") } },
  })
})

test("interactive output options report their print-mode boundary", () => {
  for (const args of [{ quiet: true }, { stream: false }, { showUsage: true }])
    expect(() => validateInteractiveOutput(args)).toThrow("--print")
})

test("ACP and attached clients authenticate against the same protected endpoint", async () => {
  const password = crypto.randomUUID()
  const authorization = "Basic " + btoa("contract:" + password)
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (request.headers.get("authorization") !== authorization) return new Response(null, { status: 401 })
      return Response.json({ healthy: true })
    },
  })
  try {
    const code = [
      'import { createOpenCorvusClient } from "@opencorvus-ai/sdk"',
      'import { serverClientOptions } from "./src/cli/cmd/server-client"',
      'import { attach } from "./src/cli/cmd/attach"',
      "const url = process.env.OPENCORVUS_URL",
      "const clients = [createOpenCorvusClient(serverClientOptions(url)), attach({ url }).client]",
      "for (const client of clients) console.log((await client.global.health()).response.status)",
    ].join("\n")
    const child = Bun.spawn([process.execPath, "-e", code], {
      cwd: root,
      env: currentTestChildEnvironment({
        OPENCORVUS_URL: server.url.origin,
        OPENCORVUS_SERVER_USERNAME: "contract",
        OPENCORVUS_SERVER_PASSWORD: password,
      }),
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(await child.exited, await new Response(child.stderr).text()).toBe(0)
    expect((await new Response(child.stdout).text()).trim().split(/\s+/)).toEqual(["200", "200"])
  } finally {
    await server.stop(true)
  }
})

test("session defaults stay server-owned while an explicit model travels with its turn", async () => {
  const bodies: unknown[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const route = new URL(request.url).pathname
      if (route === "/provider")
        return Response.json({
          connected: ["p"],
          all: [{ id: "p", name: "P", models: { project: {}, chosen: {}, session: {} } }],
        })
      if (route.endsWith("/config"))
        return Response.json({
          config: { model: route === "/session/second/config" ? "p/session" : "p/project" },
        })
      bodies.push(await request.json())
      return Response.json({ info: { role: "assistant" }, parts: [] })
    },
  })
  try {
    await withTarget({ attach: server.url.origin }, async (target) => {
      const signal = new AbortController().signal
      for (const [sessionID, options] of [
        ["first", {}],
        ["first", { model: "p/chosen" }],
        ["second", {}],
      ] as const) {
        const { config, modelOverride } = await sessionSettings(target, sessionID, options, signal)
        expect(config.model).toBe(sessionID === "first" ? "p/project" : "p/session")
        await submit(
          target.sdk,
          { sessionID, messageID: "message", files: [], model: modelOverride, text: "hello" },
          signal,
        )
      }
    })
    const input = { messageID: "message", parts: [{ type: "text", text: "hello" }] }
    expect(bodies).toEqual([input, { ...input, model: { providerID: "p", modelID: "chosen" } }, input])
  } finally {
    await server.stop(true)
  }
})

test("cancellation interrupts an open input pipe and a pending attachment upload", async () => {
  const stdin = new PassThrough()
  const input = new AbortController()
  const reading = readInput(stdin, input.signal)
  stdin.write("partial input")
  input.abort()
  await expect(reading).rejects.toThrow(local("Interrupted","已中断"))

  // Keep the peer in another process so aborting the fetch never tears
  // down both sides of a pending upload in the same Windows event loop.
  const peer = spawn(
    "node",
    [
      "-e",
      [
        'const server = require("node:http").createServer((req, res) => {',
        '  req.on("end", () => console.log("received"))',
        "  req.resume()",
        '  res.on("close", () => server.close())',
        "})",
        'server.listen(0, "127.0.0.1", () => console.log(server.address().port))',
      ].join("\n"),
    ],
    { windowsHide: true, env: currentTestChildEnvironment() },
  )
  const exited = once(peer, "exit")
  try {
    const [port] = await once(peer.stdout, "data")
    const received = once(peer.stdout, "data")
    const controller = new AbortController()
    const sending = withTarget({ attach: "http://127.0.0.1:" + String(port).trim() }, (target) =>
      attachments(target, [import.meta.path], [], controller.signal),
    )
    expect(String((await received)[0]).trim()).toBe("received")
    controller.abort()
    await expect(sending).rejects.toMatchObject({ name: "AbortError" })
  } finally {
    if (peer.exitCode === null) peer.kill()
    await exited
  }
})

test("a failed local handoff publishes one error and preserves the previous result file", async () => {
  await using project = await memoryDirectory()
  const file = path.join(project.path, "result.txt")
  await fs.writeFile(file, "previous")
  // Keep the fault and module replacements in a private process. The real
  // withTarget callback must return before bootstrap can fail settlement.
  const code = [
    'import { mock } from "bun:test"',
    'mock.module("./src/cli/bootstrap", () => ({ bootstrap: async (_, execute) => {',
    "  await execute()",
    '  throw new Error("handoff failed")',
    "} }))",
    'const { sessionAgent } = await import("./src/cli/execution/session")',
    'mock.module("./src/cli/execution/session", () => ({ sessionAgent, sessionTitle: async () => undefined, selectSession: async target => ({ target, session: { id: "ses_case" } }) }))',
    'mock.module("./src/cli/execution/turn", () => ({ stallTimeout: () => 0, turn: async (_, input, policy, emit) => {',
    '  const part = { type: "text", text: "complete", messageID: "msg_case" }',
    '  emit({ type: "text", part })',
    "  return { info: { id: part.messageID }, parts: [part] }",
    "} }))",
    'const { run } = await import("./src/cli/execution/run")',
    'await run({ words: ["hello"], format: "json", dir: process.env.CASE_DIR, outputLastMessage: process.env.CASE_RESULT })',
  ].join("\n")
  const child = Bun.spawnSync([process.execPath, "-e", code], {
    cwd: root,
    stdin: "ignore",
    timeout: 15000,
    env: currentTestChildEnvironment({ CASE_DIR: project.path, CASE_RESULT: file }),
  })
  expect(child.exitCode, child.stderr.toString()).toBe(1)
  const events = child.stdout
    .toString()
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
  expect(events.map((event) => event.type)).toEqual(["text", "error"])
  expect(events.at(-1)).toMatchObject({ sessionID: "ses_case", error: { data: { message: "handoff failed" } } })
  expect(await fs.readFile(file, "utf8")).toBe("previous")
})

test.each(["SIGINT", "SIGTERM"])("%s during interactive session admission exits as interrupted", async (signal) => {
  // Stop on the first HTTP request, while session selection owns the process
  // and before a terminal or any rendering machinery has been opened.
  const code = [
    'import { start } from "./src/cli/interactive/app"',
    'const peer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {',
    "  process.emit(process.env.TEST_SIGNAL)",
    "  return new Response(null, { status: 503 })",
    "} })",
    "try { await start({ attach: peer.url.origin, words: [] }) } finally { await peer.stop(true) }",
  ].join("\n")
  const child = Bun.spawn([process.execPath, "-e", code], {
    cwd: root,
    env: currentTestChildEnvironment({ TEST_SIGNAL: signal }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(await child.exited, await new Response(child.stderr).text()).toBe(130)
})

test("a termination signal while reading the CLI pipe yields the interrupted terminal event", async () => {
  const code = [
    'import { run } from "./src/cli/execution/run"',
    'const before = process.listenerCount("SIGTERM")',
    'const pending = run({ words: [], format: "json" })',
    'if (process.listenerCount("SIGTERM") <= before) throw new Error("Missing command interruption listener")',
    'process.stdin.once("readable", () => process.emit("SIGTERM"))',
    "await pending",
  ].join("\n")
  const child = Bun.spawn([process.execPath, "-e", code], {
    cwd: root,
    env: currentTestChildEnvironment(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  const deadline = setTimeout(() => child.kill(), 30_000)
  try {
    child.stdin.write("unclosed")
    await child.stdin.flush()
    expect(await child.exited, await new Response(child.stderr).text()).toBe(130)
    expect(JSON.parse(await new Response(child.stdout).text())).toMatchObject({
      type: "error",
      error: { name: "Interrupted" },
    })
  } finally {
    clearTimeout(deadline)
    child.stdin.end()
  }
})

test("command timeout joins interruption and target cleanup before publishing the occurrence", () => {
  const code = [
    'import { mock } from "bun:test"',
    'const phases = []',
    'mock.module("./src/cli/bootstrap", () => ({ bootstrap: async (_, execute) => {',
    '  try { return await execute() } finally { await new Promise(resolve => setImmediate(resolve)); phases.push("released") }',
    '} }))',
    'const { sessionAgent } = await import("./src/cli/execution/session")',
    'mock.module("./src/cli/execution/session", () => ({ sessionAgent, sessionTitle: async () => undefined, selectSession: async target => ({ target, session: { id: "ses_timeout" } }) }))',
    'mock.module("./src/cli/execution/events", () => ({ acceptsInput: () => true, projection: () => ({ owns: () => true }), sessionOf: () => "", subscribe: async (_, signal, observe) => { await observe({ type: "server.connected" }); await new Promise(resolve => signal.addEventListener("abort", resolve, {once:true})) } }))',
    'mock.module("./src/cli/execution/interactions", () => ({ interactions: () => ({ snapshot: async () => {}, waiting: new Map() }) }))',
    'mock.module("./src/cli/execution/actions", () => ({ validateSubmission() {}, configure: async () => {}, submit: async () => new Promise(() => {}), interrupt: async (_, sessionID, messageID) => { await new Promise(resolve => setImmediate(resolve)); phases.push(messageID); return { outcome: "accepted" } }, interruptionMessage: () => "" }))',
    'const { run } = await import("./src/cli/execution/run")',
    'await run({ words: ["hello"], requestId: "msg_timeout", format: "json", timeout: 1500 })',
    'console.log(JSON.stringify(phases))',
  ].join("\n")
  const child = Bun.spawnSync([process.execPath, "-e", code], { cwd: root, stdin: "ignore", env: currentTestChildEnvironment(), timeout: 20000 })
  expect(child.exitCode, child.stderr.toString()).toBe(1)
  const rows = child.stdout.toString().trim().split(/\r?\n/).map(row => JSON.parse(row))
  expect(rows).toEqual([
    expect.objectContaining({ type: "error", error: { name: "TimeoutError", data: expect.objectContaining({
      sessionID: "ses_timeout", inputMessageID: "msg_timeout", cleanup: "settled", interruption: { outcome: "accepted" },
    }) } }),
    ["msg_timeout", "released"],
  ])
}, 30_000)

test("an unresponsive target has an explicit bounded uncertainty receipt", async () => {
  const { joinTarget } = await import("@/cli/execution/target")
  const receipt = { sessionID: "ses_pending", inputMessageID: "msg_pending", cleanup: "uncertain" }
  await expect(joinTarget(new Promise(() => {}), AbortSignal.abort(), () => receipt, 10)).rejects.toBe(receipt)
})

test("rewind JSON returns a single structured missing-preview error", () => {
  const child = Bun.spawnSync([process.execPath, "src/index.ts", "session", "rewind", "ses_wave", "--to", "msg_wave", "--apply", "--json"], {
    cwd: root, env: currentTestChildEnvironment(), stdin: "ignore",
  })
  expect(child.exitCode).toBe(1)
  expect(JSON.parse(child.stdout.toString())).toEqual({
    type: "error",
    timestamp: expect.any(Number),
    error: { name: "RewindPreviewRequiredError", data: { message: expect.any(String) } },
  })
})

test("serve diagnostics release exactly their installed listeners on teardown", async () => {
  const { installServeDiagnostics } = await import("@/cli/cmd/serve-impl")
  const counts = () => [process.listenerCount("uncaughtException"), process.listenerCount("unhandledRejection")]
  const initial = counts()
  const dispose = installServeDiagnostics()
  try {
    expect(counts()).toEqual(initial.map(count => count + 1))
  } finally {
    dispose()
  }
  expect(counts()).toEqual(initial)
})

test("an empty logout store is a command failure", () => {
  const child = Bun.spawnSync([process.execPath, "-e", [
    'import { mock } from "bun:test"',
    'mock.module("./src/auth", () => ({ Auth: { all: async () => ({}) } }))',
    'mock.module("./src/provider/models", () => ({ ModelsDev: {} }))',
    'mock.module("./src/provider/auth", () => ({ ProviderAuth: {} }))',
    'const { AuthLogoutCommand } = await import("./src/cli/cmd/auth")',
    'await AuthLogoutCommand.handler({})',
  ].join("\n")], { cwd: root, stdin: "ignore", env: currentTestChildEnvironment() })
  expect(child.exitCode).toBe(1)
  expect(child.stdout.toString() + child.stderr.toString()).toMatch(/No credentials found|未找到凭据/)
})

test("upgrade failure terminates with the reported installation error", () => {
  const child = Bun.spawnSync([process.execPath, "-e", [
    'import { mock } from "bun:test"',
    'mock.module("./src/installation", () => ({ Installation: { VERSION: "1", method: async () => "native", UpgradeFailedError: class extends Error {}, upgrade: async () => { throw new Error("installer rejected") } } }))',
    'const messages = []',
    'const record = message => messages.push(message)',
    'mock.module("@clack/prompts", () => ({ intro: record, outro: record, log: { info: record, error: record }, spinner: () => ({ start: record, stop: record }) }))',
    'const { UpgradeCommand } = await import("./src/cli/cmd/upgrade")',
    'await UpgradeCommand.handler({ target: "2" })',
    'console.log(JSON.stringify(messages.slice(-2)))',
  ].join("\n")], { cwd: root, stdin: "ignore", env: currentTestChildEnvironment() })
  expect(child.exitCode, child.stderr.toString()).toBe(1)
  expect(JSON.parse(child.stdout.toString().trim().split(/\r?\n/).at(-1)!)).toEqual(["Upgrade failed", "installer rejected"])
})

test("an attached command waits for its delayed server interruption receipt at the deadline", async () => {
  const phases: string[] = []
  const done = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const route = new URL(request.url).pathname
      if (route === "/session") return Response.json({ id: "ses_delayed", kind: "assistant" })
      if (route === "/event") return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"server.connected","properties":{}}\n\n'))
        },
      }), { headers: { "content-type": "text/event-stream" } })
      if (route.endsWith("/conversation")) return Response.json({ pendingPermissions: [], pendingQuestions: [] })
      if (route.endsWith("/message")) {
        const input = await request.json() as { messageID: string }
        phases.push("submitted " + input.messageID)
        await done.promise
        return Response.json({})
      }
      if (route.endsWith("/abort")) {
        const input = await request.json() as { expectedInputMessageID: string }
        await Bun.sleep(120)
        phases.push("accepted " + input.expectedInputMessageID)
        done.resolve()
        return Response.json(true)
      }
      return new Response(route, { status: 404 })
    },
  })
  try {
    const child = Bun.spawn([process.execPath, "-e", [
      'import { run } from "./src/cli/execution/run"',
      'await run({ attach: process.env.TEST_TARGET, format: "json", timeout: 1800, requestId: "msg_delayed", words: ["hello"] })',
    ].join("\n")], {
      cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      env: currentTestChildEnvironment({ TEST_TARGET: server.url.origin }),
    })
    const [exit, output, diagnostic] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect(exit, diagnostic).toBe(1)
    expect(JSON.parse(output)).toMatchObject({ type: "error", error: { name: "TimeoutError", data: {
      sessionID: "ses_delayed", inputMessageID: "msg_delayed", interruption: { outcome: "accepted" }, cleanup: "settled",
    } } })
    expect(phases).toEqual(["submitted msg_delayed", "accepted msg_delayed"])
  } finally {
    done.resolve()
    await server.stop(true)
  }
}, 30_000)

test("failed managed startup unwinds the process diagnostic subscriptions", () => {
  const child = Bun.spawnSync([process.execPath, "-e", [
    'process.argv.push("serve")',
    'const { handleServeCommand } = await import("./src/cli/cmd/serve-impl")',
    'const counts = () => [process.listenerCount("uncaughtException"), process.listenerCount("unhandledRejection")]',
    'const before = counts()',
    'const failure = await handleServeCommand({ "parent-pid": -1 }).catch(error => error.message)',
    'console.log(JSON.stringify({ before, after: counts(), failure }))',
  ].join("\n")], { cwd: root, stdin: "ignore", env: currentTestChildEnvironment() })
  expect(child.exitCode, child.stderr.toString()).toBe(0)
  const receipt = JSON.parse(child.stdout.toString().trim().split(/\r?\n/).at(-1)!)
  expect(receipt.after).toEqual(receipt.before)
  expect(receipt.failure).toBe("Managed serve requires a positive safe-integer --parent-pid")
})
