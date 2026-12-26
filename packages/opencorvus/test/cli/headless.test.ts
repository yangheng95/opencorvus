import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { Server } from "../../src/server/server"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Question } from "../../src/question"
import { Config } from "../../src/config/config"
import { ShellOutputAccumulator } from "../../src/shell/output"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { controlledProviderDefinition, startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { enqueue } from "../../src/cli/execution/actions"
import { subscribe } from "../../src/cli/execution/events"
import { local } from "../../src/cli/interactive/i18n"
import { turn } from "../../src/cli/execution/turn"
import { Identifier } from "../../src/id/id"

afterEach(resetMemoryDatabase)
const model = { providerID: "cli-headless", modelID: "session-prompt-owner-model" }
const modelName = model.providerID + "/" + model.modelID
const root = path.resolve(import.meta.dir, "../..")

async function fixture(options: Parameters<typeof startControlledStreamingProvider>[0] = {}) {
  const project = await memoryProject("headless-" + crypto.randomUUID())
  const provider = startControlledStreamingProvider({ autoRelease: true, ...options })
  const definition = controlledProviderDefinition(model.modelID, provider.apiURL)
  Object.assign(definition.models![model.modelID]!, { reasoning: true, variants: { high: { reasoningEffort: "high" } } })
  const settings = { permission_mode: "full_access" as const, provider: { [model.providerID]: definition } }
  await writeControlledProject(project.path, model, provider.apiURL, settings)
  const requests: { path: string; dir: string | null; body?: unknown }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const url = new URL(request.url)
      requests.push({
        path: url.pathname,
        dir: url.searchParams.get("directory"),
        body: url.pathname === "/attachment" ? Buffer.from(await request.clone().arrayBuffer()) : undefined,
      })
      return Server.App().fetch(request)
    },
  })
  const sdk = createOpenCorvusClient({ baseUrl: server.url.origin, directory: project.path })
  function start(args: string[], input = "", preload?: string) {
    const child = Bun.spawn(
      [
        process.execPath,
        "run",
        "--no-env-file",
        "--tsconfig-override=" + path.join(root, "tsconfig.json"),
        ...(preload ? ["--preload", preload] : []),
        path.join(root, "src/index.ts"),
        ...args,
        "--attach",
        server.url.origin,
        "-m",
        modelName,
      ],
      {
        cwd: project.path,
        env: currentTestChildEnvironment({ OPENCORVUS_RUN_STALL_TIMEOUT_MS: "30000" }),
        stdin: input ? new Blob([input]) : "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const timer = setTimeout(() => child.kill(), 40000)
    const result = Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
      .then(([exit, out, err]) => ({ exit, out, err }))
      .finally(() => clearTimeout(timer))
    return { child, result }
  }
  const run = (args: string[], input = "") => start(args, input).result
  return {
    run,
    start,
    requests,
    sdk,
    provider,
    dir: project.path,
    async [Symbol.asyncDispose]() {
      for (const req of provider.requests) req.release()
      await server.stop(true)
      await Instance.disposeAll()
      await provider.server.stop(true)
      await project[Symbol.asyncDispose]()
    },
  }
}

function events(out: string) {
  return out
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
}

test("exec and root print use the canonical stream, remote directory, byte upload and atomic final result", async () => {
  await using host = await fixture({
    promptDeltas: [{ reasoning_content: "Inspect." }, { content: "Answer" }, { content: " ready." }],
  })
  const output = path.join(host.dir, "final.txt")
  const bytes = Buffer.from("设备 name λ")
  await fs.writeFile(path.join(host.dir, "输入.txt"), bytes)
  const a = await host.run(["exec", "read", "-f", "输入.txt", "--thinking", "--format", "json", "-o", output])
  expect(a.exit, a.err + a.out).toBe(0)
  const stream = events(a.out)
  expect(stream.filter((e) => e.type.endsWith("_delta")).map((e) => [e.type, e.delta])).toEqual([
    ["reasoning_delta", "Inspect."],
    ["text_delta", "Answer"],
    ["text_delta", " ready."],
  ])
  expect(stream.at(-1)).toMatchObject({ type: "result", result: "Answer ready." })
  expect(await fs.readFile(output, "utf8")).toBe("Answer ready.")
  expect(host.requests.find((r) => r.path === "/attachment")).toEqual({
    path: "/attachment",
    dir: host.dir,
    body: bytes,
  })
  expect(host.provider.promptRequests()[0]!.body).toMatchObject({ stream: true, model: model.modelID })
  const b = await host.run(["-p", "review", "--thinking", "--show-usage"], "piped input")
  expect(b.exit, b.err + b.out).toBe(0)
  expect(b.out.trim()).toBe("Answer ready.")
  expect(b.err).toContain("Inspect.")
  expect(b.err).toContain(local("cache hit", "缓存命中"))
  const c = await host.run(["--print", "quiet", "--quiet", "--no-stream"])
  expect(c).toEqual({ exit: 0, out: "Answer ready.\n", err: "" })
}, 120000)

test("validated StructuredOutput is the result on disk and stdout", async () => {
  await using host = await fixture({ promptToolCalls: [{ name: "StructuredOutput", arguments: { answer: 42 } }] })
  await fs.writeFile(
    path.join(host.dir, "schema.json"),
    JSON.stringify({ type: "object", properties: { answer: { type: "number" } }, required: ["answer"] }),
  )
  const result = await host.run([
    "run",
    "answer",
    "--title",
    "Structured",
    "--output-schema",
    "schema.json",
    "-o",
    "answer.json",
  ])
  expect(result.exit, result.out + result.err).toBe(0)
  expect(JSON.parse(result.out)).toEqual({ answer: 42 })
  expect(JSON.parse(await fs.readFile(path.join(host.dir, "answer.json"), "utf8"))).toEqual({ answer: 42 })
}, 60000)

test("session security, prediction eligibility, catalog, and inbox variant use the actual backend", async () => {
  await using host = await fixture({ promptDeltas: [{ content: '{"suggestion":"Check the results"}' }] })
  await Instance.provide({
    directory: host.dir,
    fn: () => Config.updateProjectPatch({ composer_predictions: { enabled: true } }),
  })
  const a = await host.run([
    "exec",
    "report",
    "--preset",
    "auto",
    "--permission-mode",
    "ask",
    "--sandbox",
    "read-only",
    "--format=json",
  ])
  expect(a.exit, a.err + a.out).toBe(0)
  const result = events(a.out).at(-1)
  const sessionID = result.sessionID
  const options = { throwOnError: true } as const
  const { data: session } = await host.sdk.session.get({ sessionID }, options)
  expect(session.metadata?.configOverlay).toMatchObject({
    security_preset: "auto",
    permission_mode: "ask",
    sandbox: { mode: "read-only" },
  })
  expect((await host.sdk.session.config.get({ sessionID }, options)).data.config).toMatchObject({
    permission_mode: "ask",
    sandbox: { mode: "read-only" },
  })
  expect((await host.sdk.config.get({}, options)).data.permission_mode).toBe("full_access")
  expect((await host.sdk.command.list({ catalog: "true" }, options)).data.map((item) => item.name)).toContain("review")
  const reply = (await host.sdk.session.message({ sessionID, messageID: result.messageID }, options)).data
  if (reply.info.role !== "assistant") throw new Error("Expected assistant")
  const prediction = await host.sdk.session.composerPrediction(
    { sessionID, inputMessageID: reply.info.parentID, assistantMessageID: reply.info.id, trigger: "live" },
    options,
  )
  expect(prediction.data.suggestion).toBe("Check the results")
  const queued = await enqueue(host.sdk, {
    sessionID,
    model,
    variant: "high",
    wakeup: false,
    parts: [{ type: "text", text: "continue" }],
  })
  expect(queued.item.variant).toBe("high")
}, 60000)

test("an owned permission request exits 3 with exact request and aborts the owner", async () => {
  await using host = await fixture({
    promptToolCalls: [{ name: "write", arguments: { filePath: "check.txt", content: "report" } }],
  })
  const a = await host.run(["exec", "write", "--title", "Write", "--permission-mode", "ask", "--format=json"])
  expect(a.exit, a.err + a.out).toBe(3)
  const rows = events(a.out)
  const permission = rows.find((e) => e.type === "permission_requested")
  expect(rows.at(-1)).toMatchObject({
    type: "error",
    error: {
      name: "InteractionRequired",
      data: { sessionID: permission.sessionID, requestID: permission.permission.requestID },
    },
  })
  expect(host.requests.map((r) => r.path)).toContain("/session/" + permission.sessionID + "/abort")
}, 60000)

test("managed policy rejects a broader local preset before submitting the turn", async () => {
  await using project = await memoryProject("managed-headless")
  const managed = path.join(project.path, "admin")
  await fs.mkdir(managed)
  await fs.writeFile(path.join(managed, "opencorvus.jsonc"), JSON.stringify({ security_preset: "read-only" }))
  const child = Bun.spawn(
    [
      process.execPath,
      "./src/index.ts",
      "run",
      "inspect",
      "--preset",
      "full-access",
      "--dir",
      project.path,
      "--format=json",
    ],
    {
      cwd: root,
      env: currentTestChildEnvironment({ OPENCORVUS_TEST_MANAGED_CONFIG_DIR: managed }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [exit, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect(exit, out + err).toBe(1)
  expect(events(out).at(-1)).toMatchObject({
    type: "error",
    error: { data: { statusCode: 400, message: "Session security would exceed managed policy" } },
  })
}, 90000)

test("a completed answer without the requested structured result exits 4", async () => {
  await using host = await fixture({ promptDeltas: [{ content: "Answer" }] })
  await fs.writeFile(path.join(host.dir, "schema.json"), JSON.stringify({ type: "object", required: ["answer"] }))
  const result = await host.run([
    "exec",
    "answer",
    "--title",
    "Output",
    "--output-schema",
    "schema.json",
    "--format=json",
  ])
  expect(result.exit, result.out + result.err).toBe(4)
  expect(events(result.out).at(-1)).toMatchObject({ type: "error", error: { name: "StructuredOutputPayloadError" } })
}, 60000)

test("review sends the selected comparison and user focus through the review command", async () => {
  await using host = await fixture()
  const result = await host.run(["review", "check ordering", "--unstaged", "--title", "Review", "--quiet"])
  expect(result.exit, result.err).toBe(0)
  const requests = JSON.stringify(host.provider.promptRequests().map((request) => request.body))
  expect(requests).toContain("unstaged")
  expect(requests).toContain("check ordering")
}, 60000)

test("worktree fork binds the submission to the fork directory", async () => {
  await using host = await fixture()
  const original = (await host.sdk.session.create({ kind: "assistant" }, { throwOnError: true })).data
  const a = await host.run(["run", "check", "-s", original.id, "--worktree", "--format=json"])
  expect(a.exit, a.err + a.out).toBe(0)
  const id = events(a.out).at(-1).sessionID
  const fork = await Session.get(id)
  expect(Session.forkLineage(fork.metadata)?.sourceSessionID).toBe(original.id)
  expect(host.requests.find((r) => r.path === "/session/" + id + "/message")?.dir).toBe(fork.directory)
}, 60000)

test("shell previews retain redacted latest output and monotone offsets", () => {
  const shell = new ShellOutputAccumulator()
  shell.append("stdout", Buffer.from("first\n" + "x".repeat(5000)))
  const first = shell.metadata()
  shell.append("stderr", Buffer.from("\ntoken=example\nready ✓"))
  const next = shell.metadata()
  expect(next.tail.endsWith("token=<redacted>\nready ✓")).toBe(true)
  expect(Buffer.byteLength(next.tail)).toBeLessThanOrEqual(4096)
  expect(next.output_bytes).toBeGreaterThan(first.output_bytes)
})

test("an owned question produces a diagnostic tied to the pending request", async () => {
  await using host = await fixture({
    promptToolCalls: [
      {
        name: "question",
        arguments: {
          questions: [
            {
              header: "Choice",
              question: "Choose a color",
              options: [
                { value: "blue", label: "Blue", description: "Cold" },
                { value: "red", label: "Red", description: "Warm" },
              ],
            },
          ],
        },
      },
    ],
  })
  const result = await host.run(["exec", "ask", "--title", "Questions", "--format=json"])
  expect(result.exit, result.out + result.err).toBe(3)
  const rows = events(result.out)
  const question = rows.find((e) => e.type === "question_requested")
  expect(rows.at(-1).error).toMatchObject({
    name: "InteractionRequired",
    data: { kind: "question", requestID: question.question.requestID },
  })
}, 60000)

test("a child question on the live conversation tree exits headless execution with the exact interaction", async () => {
  await using host = await fixture({ autoRelease: false })
  const options = { throwOnError: true } as const
  const root = (await host.sdk.session.create({ kind: "assistant", title: "Delegation" }, options)).data
  const child = (await host.sdk.session.create({ kind: "assistant", parentID: root.id, title: "Worker" }, options)).data
  const other = (await host.sdk.session.create({ kind: "assistant", title: "Independent" }, options)).data
  const cli = host.run(["exec", "ask", "--session", root.id, "--format=json"])
  await until(() => host.provider.promptRequests().length > 0)
  await Instance.provide({
    directory: host.dir,
    fn: async () => {
      const requests = [other.id, child.id].map((sessionID) => ({
        sessionID,
        requestID: Identifier.ascending("question"),
        tool: { messageID: Identifier.ascending("message"), callID: Identifier.ascending("call") },
        questions: [{ header: "Review", question: "Which change?", options: [] }],
        expireOnDeadline: false,
      }))
      const asking = requests.map((request) => Question.ask(request).catch(() => {}))
      try {
        const result = await cli
        expect(result.exit, result.out + result.err).toBe(3)
        const expected = requests[1]!
        const identity = {
          sessionID: child.id,
          requestID: expected.requestID,
          messageID: expected.tool.messageID,
          toolCallID: expected.tool.callID,
        }
        const rows = events(result.out)
        expect(rows.find((row) => row.type === "question_requested")).toMatchObject({
          sessionID: child.id,
          question: identity,
        })
        expect(rows.at(-1).error).toMatchObject({
          name: "InteractionRequired",
          data: { ...identity, kind: "question" },
        })
      } finally {
        for (const request of requests) await Question.reject(request.requestID)
        await Promise.all(asking)
      }
    },
  })
}, 60000)

// Windows kill() unconditionally terminates the process. Deliver the signal
// event in the isolated CLI there, and use the OS signal on POSIX.
async function interruptible(host: Awaited<ReturnType<typeof fixture>>, args: string[]) {
  const windows = process.platform === "win32"
  const preload = path.join(host.dir, "interrupt.ts")
  const trigger = path.join(host.dir, "interrupt")
  if (windows)
    await fs.writeFile(
      preload,
      [
        'import { existsSync } from "node:fs"',
        'const timer = setInterval(() => { if (existsSync("interrupt")) { clearInterval(timer); process.emit("SIGINT") } },25)',
        "timer.unref()",
      ].join("\n"),
    )
  const { child, result } = host.start(args, "", windows ? preload : undefined)
  return {
    result,
    async signal() {
      if (windows) await fs.writeFile(trigger, "")
      else child.kill("SIGINT")
      return result
    },
  }
}

async function until(ready: () => boolean) {
  const deadline = Date.now() + 30000
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the live turn")
    await Bun.sleep(30)
  }
}

test("SIGINT aborts the active turn and preserves the queued inbox", async () => {
  await using host = await fixture({ autoRelease: false })
  const options = { throwOnError: true } as const
  const sessionID = (await host.sdk.session.create({ kind: "assistant", title: "Interrupt" }, options)).data.id
  const cli = await interruptible(host, ["run", "wait", "-s", sessionID, "--format=json"])
  await until(() => host.provider.promptRequests().length > 0)
  const pending = await enqueue(host.sdk, {
    sessionID,
    wakeup: false,
    lane: "next_turn",
    parts: [{ type: "text", text: "later" }],
  })
  const result = await cli.signal()
  expect(result.exit, result.out + result.err).toBe(130)
  expect(host.requests.map((r) => r.path)).toContain("/session/" + sessionID + "/abort")
  const inbox = (await host.sdk.session.inbox.get({ sessionID }, options)).data
  expect(inbox.nextTurn.map((e) => e.id)).toEqual([pending.item.id])
}, 60000)

test("interrupting an observer preserves the original owner's pending request", async () => {
  await using host = await fixture({
    promptToolCalls: [{ name: "write", arguments: { filePath: "notes.txt", content: "notes" } }],
  })
  const options = { throwOnError: true } as const
  const sessionID = (await host.sdk.session.create({ kind: "assistant", title: "Original owner" }, options)).data.id
  await host.sdk.session.config.update({ sessionID, permission_mode: "ask" }, options)
  const owner = host.sdk.session.prompt({
    sessionID,
    model,
    messageID: Identifier.ascending("message"),
    parts: [{ type: "text", text: "write" }],
  })
  try {
    await until(() => host.provider.promptRequests().length > 0)
    let requestID: string | undefined
    for (let i = 0; i < 100 && !requestID; i++) {
      requestID = (await host.sdk.permission.list({}, options)).data.find((p) => p.sessionID === sessionID)?.id
      if (!requestID) await Bun.sleep(50)
    }
    if (!requestID) throw new Error("Missing pending request")
    const cli = await interruptible(host, ["exec", "wait", "-s", sessionID, "--format=json"])
    await until(
      () =>
        host.requests.some((r) => r.path === "/event") &&
        host.requests.some((r) => r.path === `/session/${sessionID}/conversation`),
    )
    await Bun.sleep(200)
    const result = await cli.signal()
    expect(result.exit, result.err + result.out).toBe(130)
    expect(events(result.out)[0]).toMatchObject({ type: "permission_requested", permission: { requestID } })
    expect((await host.sdk.permission.list({}, options)).data.map((p) => p.id)).toContain(requestID)
  } finally {
    await host.sdk.session.abort({ sessionID }, options)
    await owner
  }
}, 60000)

test("a second turn observer shares the live directory stream and reconciles the saved answer", async () => {
  await using host = await fixture({ promptDeltas: [{ content: "Shared" }, { content: " answer" }] })
  const { id: sessionID } = (
    await host.sdk.session.create({ kind: "assistant", title: "Observers" }, { throwOnError: true })
  ).data
  const signal = AbortSignal.timeout(30000)
  const observer = new AbortController()
  const connected = Promise.withResolvers<void>()
  const deltas: string[] = []
  const stream = subscribe(host.sdk, AbortSignal.any([signal, observer.signal]), async (event) => {
    if (event.type === "server.connected") connected.resolve()
    if (event.type === "message.part.delta" && event.properties.sessionID === sessionID)
      deltas.push(event.properties.delta)
  })
  try {
    await connected.promise
    const answers: string[] = []
    const messageID = Identifier.ascending("message")
    const reply = await turn(
      host.sdk,
      { sessionID, messageID, model: modelName, text: "respond", files: [] },
      {},
      (event) => {
        if (event.type === "text" && event.part.type === "text") answers.push(event.part.text)
      },
      signal,
    )
    expect(reply.info.parentID).toBe(messageID)
    expect(answers).toEqual(["Shared answer"])
    expect(deltas).toEqual(["Shared", " answer"])
    expect(host.requests.filter((r) => r.path === "/event")).toHaveLength(1)
  } finally {
    observer.abort()
    await stream
  }
}, 60000)

test("fresh worktree, bounded automation input and identity-only continuation use the target server", async () => {
  await using host = await fixture({ promptDeltas: [{ content: "Done." }] })
  const messageID = Identifier.ascending("message")
  const result = await host.run(
    [
      "run",
      "-w",
      "--request-id",
      messageID,
      "--append-system-prompt",
      "Focus on invariants.",
      "--max-turns",
      "1",
      "--output-format=json",
      "inspect",
    ],
    "@literal.txt",
  )
  expect(result.exit, result.err + result.out).toBe(0)
  const rows = events(result.out)
  const last = rows.at(-1)
  expect(last).toMatchObject({
    type: "result",
    schemaVersion: 2,
    inputMessageID: messageID,
    model: modelName,
    stepCount: 1,
    usage: {
      input: expect.any(Number),
      output: expect.any(Number),
      reasoning: expect.any(Number),
      cacheRead: expect.any(Number),
      cacheWrite: expect.any(Number),
    },
    finishReason: "stop",
    costUSD: expect.any(Number),
    durationMs: expect.any(Number),
    result: "Done.",
  })
  const session = await Session.get(last.sessionID)
  expect(session.kind).toBe("assistant")
  expect(host.requests.find((r) => r.path === "/session/" + session.id + "/message")?.dir).toBe(session.directory)
  const body = JSON.stringify(host.provider.promptRequests().map((req) => req.body))
  expect(body).toContain("Focus on invariants.")
  const retry = await host.run(
    [
      "run",
      "-s",
      session.id,
      "--dir",
      session.directory,
      "--request-id",
      messageID,
      "--append-system-prompt",
      "Focus on invariants.",
      "--max-turns",
      "1",
      "--output-format=json",
      "--timeout",
      "15000",
      "inspect",
    ],
    "@literal.txt",
  )
  expect(retry.exit, retry.out + retry.err).toBe(0)
  expect(events(retry.out).at(-1)).toMatchObject({
    messageID: last.messageID,
    inputMessageID: messageID,
    stepCount: 1,
    result: "Done.",
  })
  expect(body).toContain("@literal.txt")
  const output = path.join(host.dir, "identity.json")
  const resume = await host.run(["-r", session.id, "--dir", session.directory, "--output-format=json", "-o", output])
  expect(resume.exit, resume.err + resume.out).toBe(0)
  expect(JSON.parse(await fs.readFile(output, "utf8"))).toEqual(JSON.parse(resume.out))
  expect(JSON.parse(resume.out)).toMatchObject({ sessionID: session.id, directory: session.directory })
}, 90000)

test("deadline covers initialization and positional files are separate from literal stdin", async () => {
  await using host = await fixture({ promptDeltas: [{ content: "OK" }] })
  const deadline = await host.run(["-p", "--timeout", "1", "--format=json", "Hi"])
  expect(events(deadline.out).at(-1)).toMatchObject({ type: "error", error: { name: "TimeoutError" } })
  await fs.writeFile(path.join(host.dir, "position.txt"), "unique positional material")
  const run = await host.run(
    ["exec", "-f", "position.txt", "Explain @position.txt", "--output-format=json"],
    "@literal-missing.txt",
  )
  expect(run.exit, run.err + run.out).toBe(0)
  expect(events(run.out).at(-1)).toMatchObject({ schemaVersion: 2, result: "OK" })
  expect(JSON.stringify(host.provider.promptRequests().map((req) => req.body))).toContain("@literal-missing.txt")
}, 90000)
