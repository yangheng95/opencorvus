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
import { formatShellOutput } from "../../src/cli/interactive/transcript"
import { language, slashHelp, t } from "../../src/cli/interactive/i18n"
import { turn } from "../../src/cli/execution/turn"
import { enqueue } from "../../src/cli/execution/actions"
import { references } from "../../src/cli/execution/attachments"
import { models } from "../../src/cli/interactive/onboarding"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Server } from "../../src/server/server"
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
    ...["up", "left", "newline", "newline", "newline", "newline", "backtab", "tab", "enter", "escape"].map((name) => ({
      name,
    })),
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
  draft.edit({ name: "killWord" })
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
  expect(token("see @src/例")).toEqual({ start: 4, kind: "@", query: "src/例" })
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

test("locales and named interpolation use explicit interface language first", () => {
  expect(language({ OPENCORVUS_LANG: "zh-CN", LC_ALL: "en_US" })).toBe("zh-CN")
  expect(language({ LC_ALL: "en_US.UTF-8", LANG: "zh_CN.UTF-8" })).toBe("en-US")
  expect(t("cleared", { count: 3 }, "zh-CN")).toBe("已清除 3 条队列项")
  expect(t("cleared", { count: 3 }, "en-US")).toBe("Removed 3 queued items")
})

test("permission preview formats human-readable paths and grant scope concisely", () => {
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
  expect(preview.split("\n")).toEqual([
    "Write workspace file",
    `${t("scopePath")}: src/greeting.ts`,
    `${t("scopeGrant")}: /workspace`,
  ])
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
        await sdk.session.inbox.clear({ sessionID }, strict)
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
