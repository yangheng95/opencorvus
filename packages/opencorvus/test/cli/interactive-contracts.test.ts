import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { Input, type Key } from "../../src/cli/terminal/input"
import { lifecycle } from "../../src/cli/terminal/lifecycle"
import { Composer, instruction, mentions } from "../../src/cli/interactive/composer"
import { History } from "../../src/cli/interactive/history"
import { commands, complete, rank, token } from "../../src/cli/interactive/completion"
import { editDraft } from "../../src/cli/interactive/editor"
import { answer, decide, permissionPreview } from "../../src/cli/interactive/dialogs"
import { formatShellOutput, Transcript } from "../../src/cli/interactive/transcript"
import type { Workspace } from "../../src/cli/interactive/slash"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { language, slashHelp, t } from "../../src/cli/interactive/i18n"
import { turn } from "../../src/cli/execution/turn"
import { enqueue } from "../../src/cli/execution/actions"
import { createInProcessFetch } from "../../src/server/in-process-client"
import { inProcessRunClientOptions } from "../../src/cli/cmd/run-client"
import { references, uploadBufferAttachments } from "../../src/cli/execution/attachments"
import { models } from "../../src/cli/interactive/onboarding"
import { interactions } from "../../src/cli/execution/interactions"
import { inboxSequence, manageInbox } from "../../src/cli/execution/inbox"
import { Bus } from "../../src/bus"
import { PermissionAuthority } from "../../src/permission/authority"
import { Session, SessionStatus } from "../../src/session"
import { FileCheckpoints } from "../../src/snapshot/checkpoint"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Server } from "../../src/server/server"
import { SessionInboxRunner } from "../../src/session/inbox-runner"
import { SessionPromptState } from "../../src/session/prompt/state"
import { UsageLedger } from "../../src/usage"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"

test("fragmented UTF-8 and bracketed paste form atomic input records", async () => {
  const events: Key[] = []
  const parser = new Input((key) => events.push(key), 15)
  for (const byte of new TextEncoder().encode("\x1b[200~中文 👩‍💻\r\n\rA\nB\x1b[201~")) parser.feed(Uint8Array.of(byte))
  parser.feed("\x1b")
  parser.feed("[A\x1bOD\x1b[13;2u\x1b[27;2;13~\n\x1b\r\x1b[Z\t\r\x1b")
  await Bun.sleep(50)
  expect(events).toEqual([
    { name: "paste", text: "中文 👩‍💻\n\nA\nB" },
    ...(["up", "left", "newline", "newline", "newline", "newline", "backtab", "tab", "enter", "escape"] as const).map(
      (name) => ({
        name,
      }),
    ),
  ])
  parser.close()
})

test("composer moves and removes grapheme clusters and edits individual lines", () => {
  const draft = new Composer()
  draft.edit({ name: "paste", text: "前\r\n中e\u0301👩‍💻尾" })
  draft.edit({ name: "left" })
  expect(draft.before).toBe("前\n中e\u0301👩‍💻")
  draft.edit({ name: "backspace" })
  draft.edit({ name: "left" })
  expect(draft.after).toBe("e\u0301尾")
  draft.edit({ name: "delete" })
  expect(draft.text).toBe("前\n中尾")
  draft.edit({ name: "killEnd" })
  draft.edit({ name: "killStart" })
  draft.insert("next line\\")
  draft.edit({ name: "enter" })
  expect(draft.text).toBe("前\nnext line\n")
  draft.edit({ name: "up" })
  draft.edit({ name: "end" })
  draft.edit({ name: "killWordLeft" })
  expect(draft.before).toBe("前\nnext ")
})

test("explicit control syntax preserves natural prose and source spans", () => {
  const text = 'read @src/例.ts#L2-L6 @"case files/a"'
  const refs = mentions(text)
  expect(refs.map((m) => [m.path, m.start, m.end, text.slice(m.text.start, m.text.end)])).toEqual([
    ["src/例.ts", 2, 6, "@src/例.ts#L2-L6"],
    ["case files/a", undefined, undefined, '@"case files/a"'],
  ])
  expect(instruction("/review branch foo")).toEqual({ kind: "slash", name: "review", args: "branch foo" })
  expect(instruction("!echo hello")).toEqual({ kind: "shell", command: "echo hello" })
  expect(instruction("Please /review !echo")).toEqual({ kind: "prompt", text: "Please /review !echo" })
  expect(token("see @src/例")).toEqual({ start: 4, end: 10, kind: "@", query: "src/例", quoted: false })
})

test("project history persists unique recent prompts and recalls the scratch draft", async () => {
  const project = crypto.randomUUID()
  const history = await History.open(project, 3)
  for (const prompt of ["old", "Find one", "Find two", "next\nline", "Find one"]) await history.add(prompt)
  const reopened = await History.open(project)
  expect(reopened.search("")).toEqual(["Find one", "next\nline", "Find two"])
  expect(reopened.search("FIND")).toEqual(["Find one", "Find two"])
  expect([reopened.recall(1, "draft"), reopened.recall(-1, "Find one")]).toEqual(["Find one", "draft"])
})

test("command and file matches rank exact and contiguous hits first", () => {
  expect(rank(slashHelp(), "resume")[0]?.value).toBe("resume")
  expect(
    rank(
      ["src/reader.ts", "src/readme.ts", "readme"].map((value) => ({ value })),
      "readme",
    ).map((m) => m.value),
  ).toEqual(["readme", "src/readme.ts"])
})

test("locale selection gives the explicit interface language priority", () => {
  expect(language({ OPENCORVUS_LANG: "zh-CN", LC_ALL: "en_US" })).toBe("zh-CN")
  expect(language({ LC_ALL: "en_US.UTF-8", LANG: "zh_CN.UTF-8" })).toBe("en-US")
})

test("permission evidence preserves the requested path and grant root, and shell output is extracted", () => {
  const preview = permissionPreview({
    id: "perm_1",
    projectID: "proj_1",
    sessionID: "ses_1",
    messageID: "msg_1",
    toolCallID: "call_1",
    toolName: "write",
    providerKind: "builtin",
    providerID: "builtin",
    providerDigest: "a".repeat(64),
    effectClass: "write_local",
    mode: "ask",
    policyRevision: "1",
    scopeVersion: "3",
    fingerprint: "fp_1",
    projectGrantEligible: true,
    choices: ["allow_once", "allow_task", "allow_project", "deny"],
    summary: "Write workspace file",
    timeCreated: 1,
    scope: {
      provider_digest: "a".repeat(64),
      resource: {
        scope_type: "filesystem",
        paths: ["src/greeting.ts"],
        payload_sha256: "b".repeat(64),
      },
      grant_pattern: {
        kind: "workspace_write",
        workspace_root: "/workspace",
      },
    },
  })
  expect(preview).toContain("src/greeting.ts")
  expect(preview).toContain("/workspace")
  expect(
    formatShellOutput(
      '{\n  "stdout": "SHELL_OK\\n",\n  "stderr": ""\n}\n\n<bash_metadata>\nexit code: 0\n</bash_metadata>',
      0,
    ),
  ).toBe("SHELL_OK")
})

for (const outcome of ["complete", "error"])
  test("terminal synchronously restores captured modes on " + outcome, () => {
    const writes: string[] = []
    const input = {
      isRaw: false,
      paused: true,
      get readableFlowing() {
        return !this.paused
      },
      setRawMode(value: boolean) {
        this.isRaw = value
        return this
      },
      pause() {
        this.paused = true
        return this
      },
      resume() {
        this.paused = false
        return this
      },
    }
    const modes = lifecycle(
      () => {},
      input as unknown as NodeJS.ReadStream,
      (text) => writes.push(text),
      {},
    )
    try {
      expect([input.isRaw, input.paused]).toEqual([true, false])
      modes.suspend()
      expect([input.isRaw, input.paused]).toEqual([false, true])
      modes.resume()
      if (outcome === "error") throw new Error("recoverable")
    } catch (error) {
      expect(error).toMatchObject({ message: "recoverable" })
    } finally {
      modes.close()
      modes.close()
    }
    expect([input.isRaw, input.paused]).toEqual([false, true])
    const enter = "\x1b[?2004h"
    const leave = "\x1b[?2026l\x1b[?2004l\x1b[?25h\x1b[0m"
    expect(writes).toEqual([enter, leave, enter, leave])
  })

test("native progress, sanitized titles and attention bells are scoped to the active terminal lease", () => {
  const writes: string[] = []
  const input = {
    isTTY: true,
    isRaw: false,
    readableFlowing: false,
    setRawMode(this: { isRaw: boolean }, value: boolean) {
      this.isRaw = value
    },
    pause() {},
    resume() {},
  } as unknown as NodeJS.ReadStream
  const lease = lifecycle(
    () => {},
    input,
    (s) => writes.push(s),
    { WT_SESSION: "test" },
  )
  try {
    lease.setTitle("workspace\nitem\x1b]0;untrusted\x07")
    lease.status("busy")
    lease.status("attention")
    lease.bell()
    lease.status("idle")
    lease.status("error")
    lease.suspend()
    lease.resume()
    lease.status("busy")
  } finally {
    lease.close()
  }
  expect(writes.slice(1, 7)).toEqual([
    "\x1b[22;0t\x1b]0;OpenCorvus · workspace item\x07",
    "\x1b]9;4;3;0\x07",
    "\x1b]9;4;4;0\x07",
    "\x07",
    "\x1b]9;4;0;0\x07",
    "\x1b]9;4;2;100\x07",
  ])
  const cleanup = ["\x1b]9;4;0;0\x07", "\x1b]0;\x07\x1b[23;0t", "\x1b[?2026l\x1b[<u\x1b[?2004l\x1b[?25h\x1b[0m"]
  expect(writes.slice(7, 10)).toEqual(cleanup)
  expect(writes.slice(-3)).toEqual(cleanup)
  expect(capabilities({ isTTY: true }, "auto", { OPENCORVUS_CLI_BELL: "0" }).bell).toBe(false)
  expect(capabilities({}, "auto", {}).bell).toBe(false)
})

test("an editor with quoted arguments returns the exact edited draft", async () => {
  const root = currentTestChildEnvironment().OPENCORVUS_TEST_PROCESS_ROOT!
  const file = path.join(root, "editor " + crypto.randomUUID() + ".js")
  const steps: string[] = []
  await fs.writeFile(file, 'require("node:fs").appendFileSync(process.argv[2], "\\r\\n编辑 👩‍💻\\n")')
  try {
    const value = await editDraft(
      "first\nline ",
      {
        suspend() {
          steps.push("pause")
        },
        resume() {
          steps.push("resume")
        },
      },
      '"' + process.execPath + '" "' + file + '"',
    )
    expect(value).toBe("first\nline \r\n编辑 👩‍💻\n")
    expect(steps).toEqual(["pause", "resume"])
  } finally {
    await fs.unlink(file)
  }
})

afterEach(resetMemoryDatabase)
const model = { providerID: "cli-interactive", modelID: "session-prompt-owner-model" }
const name = model.providerID + "/" + model.modelID
const strict = { throwOnError: true } as const
async function host(options: Parameters<typeof startControlledStreamingProvider>[0] = {}) {
  const project = await memoryProject("interactive-" + crypto.randomUUID())
  const provider = startControlledStreamingProvider({ autoRelease: true, ...options })
  await writeControlledProject(project.path, model, provider.apiURL, { permission_mode: "full_access" })
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 120, fetch: Server.App().fetch })
  const sdk = createOpenCorvusClient({ baseUrl: server.url.origin, directory: project.path })
  const { data: session } = await sdk.session.create({ kind: "assistant", title: "Interactive" }, strict)
  const sessionID = session.id
  const signal = AbortSignal.timeout(35000)
  function submit(present?: Parameters<typeof turn>[5], command?: string) {
    return turn(
      sdk,
      { sessionID, messageID: Identifier.ascending("message"), text: "report", files: [], model: name, command },
      {},
      () => {},
      signal,
      present,
    )
  }
  return {
    sessionID,
    project,
    provider,
    sdk,
    submit,
    signal,
    url: server.url.origin,
    async [Symbol.asyncDispose]() {
      for (const rq of provider.requests) rq.release()
      await server.stop(true)
      await Instance.disposeAll()
      await provider.server.stop(true)
      await project[Symbol.asyncDispose]()
    },
  }
}

test("inline approval commits its ledger event and releases the real write", async () => {
  await using h = await host({
    promptToolCalls: [{ name: "write", arguments: { filePath: "approved.txt", content: "accepted" } }],
  })
  const { sdk, sessionID } = h
  await sdk.session.config.update({ sessionID, permission_mode: "ask" }, strict)
  const result = Promise.withResolvers<Awaited<ReturnType<typeof decide>>>()
  const reply = await h.submit((request) => {
    if ("toolName" in request) decide(sdk, request, "allow_once").then(result.resolve, result.reject)
  })
  const receipt = await result.promise
  expect(receipt).toMatchObject({ decision: "allow_once", request: { sessionID, toolName: "write" } })
  const history = (await sdk.permission.history({}, strict)).data
  expect(history.find((e) => e.id === receipt.eventID)).toMatchObject({
    request_id: receipt.request.id,
    event_type: "allowed_once",
    decision_scope: "invocation",
  })
  expect(await fs.readFile(path.join(h.project.path, "approved.txt"), "utf8")).toBe("accepted")
  expect(reply.info.finish).toBe("stop")
}, 60000)

test("inline answers retain ordered multi-select values and custom text in committed tool metadata", async () => {
  const options = ["blue", "red"].map((value) => ({ value, label: value, description: value }))
  await using h = await host({
    promptToolCalls: [
      {
        name: "question",
        arguments: {
          questions: [
            { header: "Colours", question: "Which?", multiple: true, options },
            { header: "Name", question: "Name?", custom: true, options },
          ],
        },
      },
    ],
  })
  const answers = [["red", "blue"], ["自定义 answer"]]
  const finished = Promise.withResolvers<unknown>()
  await h.submit((request) => {
    if ("questions" in request) answer(h.sdk, request, answers).then(finished.resolve, finished.reject)
  })
  await finished.promise
  const rows = (await h.sdk.session.messages({ sessionID: h.sessionID }, strict)).data
  expect(rows.flatMap((m) => m.parts).find((p) => p.type === "tool" && p.tool === "question")).toMatchObject({
    state: { status: "completed", metadata: { answers } },
  })
}, 60000)

test("committed inbox lanes, positions and revisions follow a live owner through closing", async () => {
  await using h = await host()
  const { sessionID, sdk } = h
  const directory = h.project.path
  await Instance.provide({
    directory,
    fn: async () => {
      const owner = SessionPromptState.start(sessionID, directory)!
      const send = (lane: "next_step" | "next_turn", text: string) =>
        enqueue(sdk, { sessionID, lane, model, parts: [{ type: "text", text }] })
      try {
        const step = await send("next_step", "steer")
        const queued = await send("next_turn", "queue")
        SessionPromptState.beginTermination(sessionID, owner, directory)
        const late = await send("next_step", "late")
        expect([step, queued, late].map((r) => [r.item.lane, r.position, r.view.revision])).toEqual([
          ["next_step", 0, 1],
          ["next_turn", 0, 2],
          ["next_turn", 1, 4],
        ])
        expect(late.view.nextTurn.map((item) => item.textPreview)).toEqual(["queue", "late"])
      } finally {
        const { data } = await sdk.session.inbox.get({ sessionID }, strict)
        await sdk.session.inbox.clear({ sessionID, expectedRevision: data.revision }, strict)
        await SessionPromptState.release(sessionID, directory)
      }
    },
  })
}, 60000)

test("standalone prediction is bound to the settled user and assistant IDs", async () => {
  await using h = await host({ promptDeltas: [{ content: '{"suggestion":"Inspect the output"}' }] })
  await h.sdk.config.update({ body: { composer_predictions: { enabled: true } } }, strict)
  const { info } = await h.submit()
  const pair = { sessionID: h.sessionID, inputMessageID: info.parentID, assistantMessageID: info.id }
  const result = await h.sdk.session.composerPrediction({ ...pair, trigger: "live" }, strict)
  expect(result.data).toMatchObject({
    inputMessageID: info.parentID,
    assistantMessageID: info.id,
    suggestion: "Inspect the output",
  })
  const draft = new Composer()
  await draft.predict(h.sdk, info, "catch_up")
  draft.edit({ name: "tab" })
  expect(draft.text).toBe("Inspect the output")
  expect(h.provider.promptRequests().map((r) => r.body)).toContainEqual(
    expect.objectContaining({ stream: true, model: model.modelID }),
  )
}, 60000)

test("lightweight command catalog executes its real template and find resolves workspace mentions", async () => {
  await using h = await host()
  await h.sdk.config.update(
    { body: { command: { audit_cli: { template: "Examine $ARGUMENTS carefully", description: "Audit" } } } },
    strict,
  )
  const catalog = await commands(h.sdk, slashHelp())
  expect(await complete(h.sdk, token("/")!, catalog, h.signal)).toEqual(catalog)
  expect(catalog.find((c) => c.value === "audit_cli")).toEqual({ value: "audit_cli", hint: "Audit" })
  const reply = await h.submit(undefined, "audit_cli")
  expect(reply.info.finish).toBe("stop")
  expect(JSON.stringify(h.provider.promptRequests()[0]!.body)).toContain("Examine report carefully")
  const files = await complete(h.sdk, token("@opencorvus.jsonc")!, catalog, h.signal)
  expect(files.map((f) => f.value)).toContain(".opencorvus/opencorvus.jsonc")
  const parts = await references(
    {
      directory: h.project.path,
      remote: true,
      sdk: h.sdk,
      at() {
        return this
      },
    },
    "@sample.ts#L2-L5",
  )
  expect(parts[0]).toMatchObject({ filename: "sample.ts", url: expect.stringContaining("?start=2&end=5") })
}, 60000)

test("session usage reads priced ledger events for the fork independently of copied messages", async () => {
  await using h = await host()
  await h.submit()
  const { sdk, sessionID } = h
  function charge(id: string, costUSD: number) {
    UsageLedger.record({
      ...model,
      sessionID: id,
      tokens: { input: 12, output: 5, reasoning: 2, cache: { read: 3, write: 0 }, total: 20 },
      costUSD,
      billing: { status: "priced" },
    })
  }
  charge(sessionID, 4)
  const fork = (await sdk.session.fork({ sessionID }, strict)).data
  const copied = (await sdk.session.messages({ sessionID: fork.id }, strict)).data
  expect(copied.find((m) => m.info.role === "assistant")?.info.copySources).toBeArray()
  charge(fork.id, 0.125)
  expect((await sdk.session.usage({ sessionID: fork.id }, strict)).data).toMatchObject({
    calls: 1,
    costUSD: 0.125,
    tokens: { total: 20 },
  })
  expect((await sdk.session.usage({ sessionID }, strict)).data.costUSD).toBeGreaterThanOrEqual(4)
}, 60000)

test("the projected model and an explicit shell invocation work across idle standby and subsequent turns", async () => {
  await using h = await host({ promptDeltas: [{ content: "reply ok" }] })
  const { sdk, sessionID } = h
  expect((await models(sdk)).map((item) => item.value)).toContain(name)
  const firstTurn = await h.submit()
  expect(firstTurn.info.finish).toBe("stop")
  const messageID = Identifier.ascending("message")
  const result = await sdk.session.shell(
    { sessionID, messageID, model, agent: "coding", command: "echo interactive-shell" },
    strict,
  )
  expect(result.data.info).toMatchObject({ sessionID, parentID: messageID, finish: "stop" })
  expect(result.data.parts.find((p) => p.type === "tool")).toMatchObject({
    tool: "bash",
    state: { status: "completed", output: expect.stringContaining("interactive-shell") },
  })
  const lines: string[] = []
  const transcript = new Transcript(
    { terminal: { ...capabilities({}, "never"), theme: "auto" }, commit: (line) => lines.push(line) },
    { target: { sdk, remote: true }, session: { id: sessionID } } as Workspace,
  )
  const messages = (await sdk.session.messages({ sessionID }, strict)).data
  transcript.reconcile(messages, (await sdk.session.todo({ sessionID }, strict)).data)
  transcript.snapshot(result.data)
  expect(lines.filter((line) => line.trim() === "interactive-shell")).toHaveLength(1)
  const followUp = await h.submit()
  expect(followUp.info.finish).toBe("stop")
}, 60000)

test("root prompt, piped input and JSON use the shared execution protocol", async () => {
  await using h = await host({ promptDeltas: [{ content: "headless result" }] })
  const root = path.resolve(import.meta.dir, "../..")
  for (const args of [["ask", "--format=json"], [], ["ask", "-p"]]) {
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "--tsconfig-override=" + path.join(root, "tsconfig.json"),
        path.join(root, "src/index.ts"),
        ...args,
        "--attach",
        h.url,
        "-m",
        name,
        "--quiet",
      ],
      {
        cwd: h.project.path,
        env: currentTestChildEnvironment(),
        stdin: new Blob(["from pipe"]),
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect(exit, err + out).toBe(0)
    if (args.includes("--format=json"))
      expect(JSON.parse(out.trim().split("\n").at(-1)!)).toMatchObject({ type: "result", result: "headless result" })
    else expect(out.trim()).toBe("headless result")
  }
}, 90000)

test("reviewed rewind binds later messages and separates fork from file restore", async () => {
  await using h = await host()
  const { sdk, sessionID } = h
  const first = await h.submit()
  const second = await h.submit()
  const filePath = path.join(h.project.path, "review.txt")
  await fs.writeFile(filePath, "changed")
  await Instance.provide({
    directory: h.project.path,
    fn: () =>
      FileCheckpoints.record({
        sessionID,
        messageID: second.info.id,
        tool: "write",
        files: [
          { filePath, existedBefore: true, beforeBytes: Buffer.from("original"), afterBytes: Buffer.from("changed") },
        ],
      }),
  })
  const target = { sessionID, targetMessageID: first.info.id }
  const preview = async () =>
    (await sdk.session.rewind({ ...target, applyFiles: false, forkConversation: false }, strict)).data
  const previous = await preview()
  expect(previous.affectedFiles).toEqual(["review.txt"])
  await h.submit()
  const stale = await sdk.session.rewind({ ...target, applyFiles: true, expectedPreviewToken: previous.previewToken })
  expect([stale.response?.status, stale.error]).toMatchObject([409, { name: "RewindPreviewStaleError" }])
  const expectedPreviewToken = (await preview()).previewToken
  const fork = await sdk.session.rewind(
    { ...target, expectedPreviewToken, applyFiles: false, forkConversation: true },
    strict,
  )
  expect(fork.data.forkedSession?.id).toStartWith("ses_")
  expect(await fs.readFile(filePath, "utf8")).toBe("changed")
  const restored = await sdk.session.rewind(
    { ...target, expectedPreviewToken, applyFiles: true, forkConversation: false },
    strict,
  )
  expect(restored.data).toMatchObject({ filesReverted: true, affectedFiles: ["review.txt"] })
  expect(await fs.readFile(filePath, "utf8")).toBe("original")
}, 90000)

test("scoped cancellation preserves a successor until its own input is interrupted", async () => {
  await using h = await host({ autoRelease: false })
  const { sessionID, sdk, provider } = h
  async function accepted(index: number) {
    while (!provider.promptRequests()[index]) {
      h.signal.throwIfAborted()
      await Bun.sleep(25)
    }
    return provider.promptRequests()[index]!
  }
  const first = h.submit()
  ;(await accepted(0)).release()
  const previous = (await first).info.parentID
  const messageID = Identifier.ascending("message")
  const current = sdk.session.prompt({ sessionID, messageID, model, parts: [{ type: "text", text: "successor" }] })
  await accepted(1)
  const cancel = async (expectedInputMessageID: string) =>
    (await sdk.session.abort({ sessionID, expectedInputMessageID }, strict)).data
  const parked = await enqueue(sdk, {
    sessionID,
    lane: "next_turn",
    model,
    parts: [{ type: "text", text: "resume me" }],
  })
  expect(await cancel(previous)).toBe(false)
  expect(SessionStatus.executionOccurrence(sessionID)).toMatchObject({
    inputMessageID: messageID,
    status: { type: "streaming" },
  })
  expect(await cancel(messageID)).toBe(true)
  await current
  expect(await cancel(messageID)).toBe(false)
  const view = (await sdk.session.inbox.get({ sessionID }, strict)).data
  expect(view).toMatchObject({ parked: true, nextTurn: [{ id: parked.item.id }] })
  const resumed = await manageInbox(sdk, view, "resume", h.signal)
  expect(resumed.view).toMatchObject({ sessionID, parked: false })
  ;(await accepted(2)).release()
  await SessionInboxRunner.waitForDrainForTest(sessionID)
  const messages = (await sdk.session.messages({ sessionID }, strict)).data
  expect(
    messages
      .flatMap((row) => row.parts)
      .filter((part) => part.type === "text")
      .map((part) => part.text),
  ).toContain("resume me")
}, 60000)

test("the interactive tree observer presents the child’s own durable request and decision", async () => {
  await using h = await host()
  const { sessionID, sdk, signal } = h
  await sdk.config.update({ body: { permission_mode: "ask" } }, strict)
  await Instance.provide({
    directory: h.project.path,
    fn: async () => {
      const child = await Session.create({ kind: "assistant", title: "Delegate", parentID: sessionID })
      const asked = Promise.withResolvers<PermissionAuthority.Request>()
      const off = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
        if (properties.sessionID === child.id) asked.resolve(properties)
      })
      const execution = PermissionAuthority.authorizeAndExecute(
        {
          sessionID: child.id,
          projectID: child.projectID,
          messageID: Identifier.ascending("message"),
          toolCallID: Identifier.ascending("part"),
          providerID: "builtin",
          providerKind: "builtin",
          toolName: "write",
          args: { filePath: path.join(h.project.path, "child.txt"), content: "delegated" },
        },
        async () => "delegated",
      )
      try {
        const request = await asked.promise
        const presented: string[] = []
        const pending = interactions(
          sdk,
          sessionID,
          signal,
          () => {},
          () => true,
          (r) => presented.push(r.sessionID, r.id),
        )
        await pending.observe({ type: "permission.asked", properties: request })
        await pending.snapshot()
        expect(presented).toEqual([child.id, request.id])
        await decide(sdk, request, "allow_once")
        expect(await execution).toBe("delegated")
      } finally {
        off()
        await PermissionAuthority.cancelPendingForSession(child.id, "test complete")
        await Promise.allSettled([execution])
      }
    },
  })
}, 60000)

test("serialized inbox commands preserve request identities, literal edits, neighbor order and lane transitions", async () => {
  await using h = await host()
  const { sdk, sessionID, signal } = h
  await Instance.provide({
    directory: h.project.path,
    fn: async () => {
      const owner = SessionPromptState.start(sessionID, h.project.path)!
      const sequence = inboxSequence()
      let view = (await sdk.session.inbox.get({ sessionID }, strict)).data
      const add = (text: string, delay: number) =>
        sequence(async () => {
          await Bun.sleep(delay)
          const result = await enqueue(
            sdk,
            { sessionID, lane: "next_turn", model, parts: [{ type: "text", text }] },
            signal,
          )
          view = result.view
          return result.item
        })
      const run = (action: string) =>
        sequence(async () => {
          view = (await manageInbox(sdk, view, action, signal)).view
          return view
        })
      try {
        const [one, two, three, edited] = await Promise.all([
          add("one", 80),
          add("two", 5),
          add("three", 1),
          run("edit 2 new text"),
        ])
        expect([one, two, three].map((item) => item.requestID)).toEqual([
          expect.any(String),
          expect.any(String),
          expect.any(String),
        ])
        expect(edited.nextTurn.map((item) => item.textPreview)).toEqual(["one", "new text", "three"])
        expect((await run("move 2 up")).nextTurn.map((item) => item.id)).toEqual([two.id, one.id, three.id])
        expect((await run("remove " + three.id)).nextTurn.map((item) => item.id)).toEqual([two.id, one.id])
        expect((await run("promote 1")).nextStep.map((item) => item.id)).toEqual([two.id])
        await expect(run("send " + one.id)).rejects.toMatchObject({
          name: "SessionInboxMoveConflictError",
          data: { sessionID, itemID: one.id },
        })
        expect((await run("promote " + one.id)).nextStep.map((item) => item.id)).toEqual([two.id, one.id])
        const [, cleared] = await Promise.all([add("four", 30), run("clear")])
        expect(cleared.revision).toBeGreaterThan(edited.revision)
        expect((await manageInbox(sdk, cleared, "resume", signal)).view).toEqual(cleared)
      } finally {
        const { data } = await sdk.session.inbox.get({ sessionID }, strict)
        await sdk.session.inbox.clear({ sessionID, expectedRevision: data.revision }, strict)
        await SessionPromptState.finish(sessionID, owner, h.project.path)
      }
    },
  })
}, 60000)

test("directory completion, references and clipboard bytes use the real local and attached server contracts", async () => {
  await using h = await host()
  const directory = h.project.path
  const folder = path.join(directory, "my dir")
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, "alpha.ts"), "export const n = 1\n")
  const choices = await complete(h.sdk, token("@my")!, [], h.signal)
  expect(choices.map((c) => c.value)).toContain("my dir/")
  const nested = await complete(h.sdk, token('@"my dir/a')!, [], h.signal)
  expect(nested.map((c) => c.value)).toContain("my dir/alpha.ts")
  const root = await complete(h.sdk, token("@")!, [], h.signal)
  expect(root.map((c) => c.value)).toEqual(expect.arrayContaining(["my dir/", "my dir/alpha.ts"]))
  const bytes = new Uint8Array(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  )
  Server.installInProcessClient()
  const local = createOpenCorvusClient(inProcessRunClientOptions(directory, createInProcessFetch()))
  for (const sdk of [h.sdk, local]) {
    const target = {
      directory,
      sdk,
      remote: sdk === h.sdk,
      at() {
        return this
      },
    }
    if (!target.remote) {
      const draft = new Composer()
      draft.insert("read @missing.ts ")
      draft.paste("a\nb\nc\nd\ne\nf")
      const before = draft.snapshot()
      await expect(
        draft.submit(async (text) => {
          await references(target, text)
        }),
      ).rejects.toThrow(t("noFile", { path: "missing.ts" }))
      expect(draft.snapshot()).toEqual(before)
    }
    const refs = await references(target, 'See (@"my dir/").')
    expect(refs[0]).toMatchObject({
      mime: "application/x-directory",
      filename: "my dir",
      source: { path: folder, text: { value: '@"my dir/"' } },
    })
    const [part] = await uploadBufferAttachments(
      target,
      [{ filename: "clipboard.png", mime: "image/png", bytes }],
      h.signal,
    )
    expect(part).toMatchObject({ type: "file", filename: "clipboard.png", mime: "image/png" })
    const response = await fetch(new URL(part!.url, h.url), {
      headers: { "x-opencorvus-directory": directory },
    })
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  }
}, 60000)
