import { expect, test } from "bun:test"
import path from "node:path"
import { createOpenCorvusClient, type PermissionRequest, type ToolPart } from "@opencorvus-ai/sdk"
import { ExitCode } from "../../src/cli/exit"
import { allowCheckout } from "../../src/cli/cmd/pr"
import { executeUninstall } from "../../src/cli/cmd/uninstall"
import { Activity, reconcile, subscribe } from "../../src/cli/execution/events"
import { interactions } from "../../src/cli/execution/interactions"
import { selectSession } from "../../src/cli/execution/session"
import { turn } from "../../src/cli/execution/turn"
import { Composer } from "../../src/cli/interactive/composer"
import { Dialogs, menu, permissionPreview } from "../../src/cli/interactive/dialogs"
import { language, t } from "../../src/cli/interactive/i18n"
import { effectiveModel, slash, type Workspace } from "../../src/cli/interactive/slash"
import { Transcript } from "../../src/cli/interactive/transcript"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { Screen } from "../../src/cli/terminal/screen"
import { timelineOrderKey } from "../../src/timeline/order"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { memoryProject } from "../fixture/memory"

const sessionID = "ses_root"
const permission: PermissionRequest = {
  id: "per_first",
  sessionID,
  projectID: "project",
  messageID: "msg_owner",
  toolCallID: "call",
  providerKind: "builtin",
  providerID: "builtin",
  providerDigest: "builtin",
  toolName: "bash",
  effectClass: "shell",
  summary: "Shell",
  fingerprint: "shell",
  mode: "ask",
  timeCreated: 1,
  choices: ["allow_once", "allow_task", "allow_project", "deny"],
  policyRevision: "1",
  scopeVersion: "3",
  projectGrantEligible: true,
  scope: { resource: { commands: [{ executable: "git", subcommand: ["push", "--force"] }] } },
}

function transport(fetch: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })
  const sdk = createOpenCorvusClient({
    baseUrl: server.url.origin,
    directory: currentTestChildEnvironment().OPENCORVUS_TEST_PROCESS_ROOT,
  })
  const w = {
    session: { id: sessionID },
    target: { sdk },
    config: { model: "p/default" },
    origin: {},
    agent: "coding",
    agents: [{ name: "coding", model: { providerID: "p", modelID: "agent" } }],
  } as Workspace
  const lines: string[] = []
  const actions = {
    busy: false,
    print: (line: string) => lines.push(line),
    signal: AbortSignal.timeout(15000),
    terminal: capabilities({}),
    pick: async () => undefined,
    applyTheme() {},
    rename() {},
    async sideChat() {},
    async login() {},
    reveal() {},
    inspect: () => [],
    clear() {},
    exit() {},
    async edit() {},
    async open() {},
    async steer() {},
    async command() {},
  } satisfies Parameters<typeof slash>[3]
  return {
    sdk,
    w,
    lines,
    actions,
    async [Symbol.asyncDispose]() {
      await server.stop(true)
    },
  }
}

test("each new permission is armed by its own rendered identity and returns focus to the original draft", async () => {
  const decisions: unknown[] = []
  await using h = transport(async (request) => {
    const { decision } = await request.json()
    decisions.push([new URL(request.url).pathname, decision])
    return Response.json({ request: permission, decision, eventID: "event" })
  })
  const dialogs = new Dialogs(
    h.sdk,
    () => {},
    h.actions.print,
    sessionID,
    () => undefined,
  )
  const draft = new Composer()
  draft.set("unsent steering")
  dialogs.present(permission)
  dialogs.present({ ...permission, id: "per_second" })
  await dialogs.key({ name: "enter" })
  await dialogs.key({ name: "text", text: "o" })
  expect([dialogs.current?.id, dialogs.armed]).toEqual([permission.id, false])
  dialogs.markRendered(permission.id)
  await dialogs.key({ name: "enter" })
  dialogs.markRendered(permission.id)
  await dialogs.key({ name: "text", text: "p" })
  expect([dialogs.current?.id, dialogs.armed]).toEqual(["per_second", false])
  dialogs.markRendered("per_second")
  await dialogs.key({ name: "text", text: "t" })
  expect(decisions).toEqual([
    ["/permission/per_first/reply", "allow_once"],
    ["/permission/per_second/reply", "allow_task"],
  ])
  expect(dialogs.input(draft).text).toBe("unsent steering")
})

test("permission scopes and exact live and hydrated calls retain subcommand and redacted target", async () => {
  await using h = transport(() => Response.json(true))
  const transcript = new Transcript(new Screen(), h.w)
  const part = {
    id: "prt_tool",
    orderKey: timelineOrderKey({ domain: "part", time: 1, id: "prt_tool" }),
    sessionID,
    messageID: permission.messageID,
    callID: "call",
    tool: "bash",
    type: "tool",
    state: { status: "running", input: { command: "git push --force --token example" }, time: { start: 1 } },
  } satisfies ToolPart
  transcript.snapshot({ info: { role: "assistant", id: permission.messageID, time: {} }, parts: [part] } as Parameters<
    Transcript["snapshot"]
  >[0])
  transcript.emit({ type: "tool_start", part: { ...part, id: "prt_other", messageID: "msg_other" } })
  expect(permissionPreview(permission, transcript.invocation(permission)).split("\n")).toEqual([
    "Shell",
    t("invocation") + ": git push --force --token <redacted>",
    t("scopeCommand") + ": git push --force",
  ])
  const canonical = { scheme: "https", hostname: "example.test", port: "8443", pathname: "/hook" }
  expect(permissionPreview({ ...permission, scope: { resource: { endpoint: canonical } } })).toBe(
    "Shell\n" + t("scopeUrl") + ": https://example.test:8443/hook",
  )
  const request = { ...permission, scope: { resource: { endpoint: "https://example.test", host: "example.test" } } }
  transcript.observe({
    type: "message.part.updated",
    properties: {
      orderKey: part.orderKey,
      part: {
        ...part,
        state: { status: "running", input: { url: "https://example.test?token=demo" }, time: { start: 2 } },
      },
    },
  })
  expect(permissionPreview(request, transcript.invocation(request)).split("\n")).toEqual([
    "Shell",
    t("invocation") + ": https://example.test?token=<redacted>",
    t("scopeUrl") + ": https://example.test, example.test",
  ])
})

test("single-choice editing, cancellation and retry yield exactly the newly selected answer", async () => {
  const replies: unknown[] = []
  await using h = transport(async (request) => {
    replies.push(await request.json())
    return replies.length === 1
      ? Response.json({ name: "Conflict", data: { message: "retry" } }, { status: 409 })
      : Response.json(true)
  })
  const dialogs = new Dialogs(
    h.sdk,
    () => {},
    h.actions.print,
    sessionID,
    () => undefined,
  )
  const options = ["a", "b"].map((value) => ({ value, label: value, description: "option" }))
  dialogs.present({
    id: "que_1",
    sessionID,
    timeCreated: 1,
    questions: [{ header: "Test", question: "Select", options, custom: true }],
  })
  dialogs.markRendered("que_1")
  await dialogs.key({ name: "text", text: " " })
  expect(dialogs.current?.choices[dialogs.current.index]?.value).toBe("a")
  await dialogs.key({ name: "up" })
  await dialogs.key({ name: "enter" })
  expect(dialogs.current?.editing).toBe(true)
  await dialogs.key({ name: "escape" })
  expect(dialogs.current).toMatchObject({ editing: false, index: 2 })
  await dialogs.key({ name: "down" })
  await expect(dialogs.key({ name: "enter" })).rejects.toMatchObject({ name: "Conflict" })
  await dialogs.key({ name: "down" })
  await dialogs.key({ name: "enter" })
  expect(replies).toEqual([{ answers: [["a"]] }, { answers: [["b"]] }])
  expect(menu([{ value: "x", label: "X", hint: "long ".repeat(12), disabled: true }], 0, 22)[0]).toContain(
    "X " + t("disabled"),
  )
})

test("compaction uses the effective model and distinguishes a rejected summary from a measured change", async () => {
  const models: string[] = []
  const counts = [800, 800, 200]
  await using h = transport(async (request) => {
    if (request.method === "GET") return Response.json({ composition: { totalTokens: counts.shift() } })
    models.push((await request.json()).modelID)
    return Response.json(models.length === 2)
  })
  await expect(slash(h.w, "compact", "", h.actions)).rejects.toThrow(t("compactFailed"))
  await slash(h.w, "compact", "", h.actions)
  expect(models).toEqual(["agent", "agent"])
  expect(h.lines).toEqual([
    t("compressed", { before: 800, after: 200, delta: (-0.75).toLocaleString(language(), { style: "percent" }) }),
  ])
  h.w.origin.model = "session"
  expect(effectiveModel(h.w)).toBe("p/default")
  h.w.modelOverride = "p/explicit"
  expect(effectiveModel(h.w)).toBe("p/explicit")
})

test("a stale rewind receipt requires a fresh selection with the new preview token", async () => {
  const inputs: unknown[] = []
  await using h = transport(async (request) => {
    const input = await request.json()
    inputs.push(input)
    if (inputs.length === 2)
      return Response.json({ name: "RewindPreviewStaleError", data: { message: "drift" } }, { status: 409 })
    return Response.json({ previewToken: "review-" + inputs.length, affectedFiles: ["doc"], messagesAfterTarget: 1 })
  })
  const choices = ["fork", "files"]
  await slash(h.w, "rewind", "msg_target", { ...h.actions, pick: async () => choices.shift() })
  expect(inputs).toMatchObject([
    { applyFiles: false, forkConversation: false },
    { expectedPreviewToken: "review-1", applyFiles: false, forkConversation: true },
    { applyFiles: false, forkConversation: false },
    { expectedPreviewToken: "review-3", applyFiles: true, forkConversation: false },
  ])
  expect(h.lines[0]).toBe(t("stale"))
})

test("a late terminal observation preserves the newer execution input", () => {
  const activity = new Activity()
  const first = {
    sessionID,
    inputMessageID: "msg_1",
    orderKey: timelineOrderKey({ domain: "session", time: 1, id: "msg_1" }),
  }
  const second = {
    sessionID,
    inputMessageID: "msg_2",
    orderKey: timelineOrderKey({ domain: "session", time: 2, id: "msg_2" }),
  }
  activity.observe({ ...first, status: { type: "streaming" } })
  activity.observe({ ...second, status: { type: "streaming" } })
  activity.observe({ ...first, status: { type: "idle" } })
  expect(activity.inputMessageID).toBe("msg_2")
})

test("target onboarding can cancel before session creation", async () => {
  await using h = transport(() => Response.json({ id: "created" }))
  const cancelled = new Error("onboarding cancelled")
  await expect(
    selectSession(h.w.target, {}, h.actions.signal, async () => {
      throw cancelled
    }),
  ).rejects.toBe(cancelled)
})

test("divergent PR branches require explicit reset and a partial uninstall reports failure", async () => {
  await using project = await memoryProject()
  const prior = process.exitCode
  try {
    expect(allowCheckout("pr/4", 3, false)).toBe(false)
    expect(process.exitCode).toBe(ExitCode.FAILURE)
    expect(allowCheckout("pr/4", 3, true)).toBe(true)
    expect(allowCheckout("pr/4", 0, false)).toBe(true)
    process.exitCode = ExitCode.OK
    const removed = await executeUninstall("native", { directories: [], binary: null, shellConfig: project.path })
    expect([removed, process.exitCode]).toEqual([false, ExitCode.FAILURE])
  } finally {
    process.exitCode = prior ?? ExitCode.OK
  }
})

test("missing PR repository, MCP server, credentials and export candidates return failure", async () => {
  const root = path.resolve(import.meta.dir, "../..")
  const cwd = currentTestChildEnvironment().OPENCORVUS_TEST_PROCESS_ROOT!
  for (const [args, diagnostic] of [
    [["pr", "4"], t("prRepo")],
    [["mcp", "auth", "missing"], t("mcpNoServers")],
    [["mcp", "logout", "missing"], t("mcpNoCredentials")],
    [["mcp", "debug", "missing"], t("mcpMissing", { name: "missing" })],
    [["export"], t("noSessions")],
  ] as const) {
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "--tsconfig-override=" + path.join(root, "tsconfig.json"),
        path.join(root, "src/index.ts"),
        ...args,
      ],
      {
        cwd,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: currentTestChildEnvironment(),
      },
    )
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect(stdout + stderr).toContain(diagnostic)
    expect(exit, args.join(" ") + "\n" + stdout + stderr).toBe(ExitCode.FAILURE)
  }
}, 120000)

test("stream recovery reconciles the pending tree and inbox while a human waits beyond the stall budget", async () => {
  const input = "msg_input"
  const info = { id: permission.messageID, sessionID, role: "assistant", parentID: input, time: { created: 1 } }
  const row = {
    info: { ...info, time: { created: 1, completed: 2 } },
    parts: [{ id: "prt_answer", type: "text", sessionID, messageID: info.id, text: "retained answer" }],
  }
  const release = Promise.withResolvers<string>()
  const restored = Promise.withResolvers<void>()
  let connections = 0
  let stream: ReadableStreamDefaultController<Uint8Array>
  const event = (type: string, properties: unknown) =>
    stream.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ type, properties }) + "\n\n"))
  await using h = transport(async (request) => {
    const route = new URL(request.url).pathname
    if (route === "/event") {
      connections++
      return new Response(
        new ReadableStream({
          start(controller) {
            stream = controller
            event("server.connected", {})
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      )
    }
    if (route.endsWith("/conversation"))
      return Response.json({
        events: [],
        transcript: [],
        pendingPermissions: connections > 1 ? [permission] : [],
        pendingQuestions: [],
      })
    if (route.endsWith("/todo"))
      return Response.json([{ content: "restored", status: "in_progress", priority: "high" }])
    if (route.endsWith("/status")) return Response.json({ [sessionID]: { type: "streaming" } })
    if (route.endsWith("/inbox")) return Response.json({ revision: connections, sessionID, nextStep: [], nextTurn: [] })
    if (route.endsWith("/abort")) {
      release.resolve("aborted")
      return Response.json(true)
    }
    if (request.method === "GET") return Response.json([row])
    event("message.updated", { info })
    stream.close()
    const finish = await release.promise
    return Response.json({ ...row, info: { ...row.info, finish } })
  })
  const prior = process.env.OPENCORVUS_RUN_STALL_TIMEOUT_MS
  process.env.OPENCORVUS_RUN_STALL_TIMEOUT_MS = "800"
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, h.actions.signal])
  const draft = new Composer()
  draft.set("still editing")
  const transcript = new Transcript(new Screen(), h.w)
  const dialogs = new Dialogs(h.sdk, () => {}, h.actions.print, sessionID, transcript.invocation)
  const pending = interactions(
    h.sdk,
    sessionID,
    signal,
    () => {},
    () => true,
    dialogs.present,
    dialogs.remove,
  )
  const snapshots: unknown[] = []
  const states: string[] = []
  const observer = subscribe(
    h.sdk,
    signal,
    async (frame) => {
      if (frame.type === "server.connected") {
        const view = await reconcile(h.sdk, sessionID, signal, pending)
        transcript.reconcile(view.messages, view.todos)
        snapshots.push([view.inbox.revision, view.messages.map((m) => m.info.id), [...pending.waiting.keys()]])
        if (view.inbox.revision === 2) restored.resolve()
      } else await pending.observe(frame)
    },
    { reconnect: true, onState: (state) => states.push(state) },
  )
  try {
    const reply = turn(h.sdk, { sessionID, messageID: input, text: "go", files: [] }, {}, () => {}, signal, {
      waiting: pending.waiting,
      receipt: transcript.snapshot,
    })
    await Promise.race([restored.promise, reply])
    await Bun.sleep(1200)
    expect(transcript.todos).toMatchObject([{ content: "restored", status: "in_progress" }])
    expect(dialogs.current?.id).toBe(permission.id)
    event("permission.replied", { requestID: permission.id, sessionID, decision: "allow_once" })
    while (pending.waiting.size) {
      signal.throwIfAborted()
      await Bun.sleep(10)
    }
    release.resolve("stop")
    expect((await reply).info.finish).toBe("stop")
    expect(states).toEqual(["connected", "reconnecting", "connected"])
    expect(snapshots).toEqual([
      [1, [info.id], []],
      [2, [info.id], [permission.id]],
    ])
    expect(h.w.last).toBe("retained answer")
    expect(dialogs.input(draft).text).toBe("still editing")
  } finally {
    controller.abort()
    release.resolve("cleanup")
    await observer
    if (prior === undefined) delete process.env.OPENCORVUS_RUN_STALL_TIMEOUT_MS
    else process.env.OPENCORVUS_RUN_STALL_TIMEOUT_MS = prior
  }
}, 25000)
