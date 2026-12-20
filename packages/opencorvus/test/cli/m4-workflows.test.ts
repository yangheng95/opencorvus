import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import yargs from "yargs"
import type { AssistantMessage, Session, StepFinishPart } from "@opencorvus-ai/sdk"
import { Identifier } from "../../src/id/id"
import { Server } from "../../src/server/server"
import { memoryProject, memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { executionOptions } from "../../src/cli/cmd/run"
import { deletionCandidates } from "../../src/cli/cmd/session"
import { statsRow } from "../../src/cli/cmd/stats"
import { validateSubmission } from "../../src/cli/execution/actions"
import { prepareInput } from "../../src/cli/execution/attachments"
import { diagnose, summary } from "../../src/cli/execution/diagnostics"
import { exportSession } from "../../src/cli/execution/export"
import { resolveReview, reviewTarget } from "../../src/cli/execution/review"
import { selectSession, sessionChoice, sessionPage, sessionTitle } from "../../src/cli/execution/session"
import { withTarget, type Target } from "../../src/cli/execution/target"
import { preferences } from "../../src/cli/interactive/app"
import { commandName, registry } from "../../src/cli/interactive/commands"
import { local, slashHelp, t } from "../../src/cli/interactive/i18n"
import { copyText, nextPreset, slash, type Workspace } from "../../src/cli/interactive/slash"
import { listenerURL } from "../../src/cli/network"
import { wireEvent } from "../../src/cli/output/jsonl"
import { billedCost, progress } from "../../src/cli/output/progress"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { displayWidth } from "../../src/cli/terminal/width"

afterEach(resetMemoryDatabase)
const id = Identifier.ascending("session")
const base = { id, directory: "/repo", kind: "assistant", title: "Review", time: { updated: 1000 } } as Session

test("each attachment consumes one operand and execution selectors survive parsing", () => {
  const parse = (...args: string[]) => executionOptions(yargs().exitProcess(false)).parseSync(args)
  expect(parse("-f", "a", "-i", "b", "-f", "c", "-i", "d", "Explain", "-w", "--output-format", "json")).toMatchObject({
    _: ["Explain"],
    file: ["a", "c"],
    image: ["b", "d"],
    worktree: true,
    format: "json",
  })
  expect(parse("-r")).toMatchObject({ resume: "" })
  expect(parse("--resume", id, "--worktree")).toMatchObject({ resume: id, worktree: true })
  expect(() => validateSubmission("review", {})).toThrow(
    local("Cannot combine --command and --output-schema", "命名命令不能与 --output-schema 同时使用"),
  )
})

test("session selection rolls back exactly the managed worktree on failed admission", async () => {
  const calls: unknown[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      calls.push([req.method, url.pathname, url.searchParams.get("directory"), await req.json()])
      if (url.pathname === "/session")
        return Response.json({ name: "AdmissionError", data: { message: "failed" } }, { status: 400 })
      return Response.json(req.method === "DELETE" ? true : { directory: "/tree", occurrenceID: "selected" })
    },
  })
  try {
    await withTarget({ attach: server.url.origin, dir: "/repo" }, async (target) => {
      await expect(selectSession(target, { worktree: true })).rejects.toMatchObject({ name: "AdmissionError" })
    })
    expect(calls).toEqual([
      ["POST", "/experimental/worktree", "/repo", {}],
      ["POST", "/session", "/tree", { kind: "assistant" }],
      ["DELETE", "/experimental/worktree", "/repo", { directory: "/tree", occurrenceID: "selected" }],
    ])
  } finally {
    await server.stop(true)
  }
})

test("the live server supplies instruction sources, Git review statistics and session search", async () => {
  await using project = await memoryProject("m4-review")
  const cwd = project.path
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim()
  const head = git("rev-parse", "HEAD")
  const branch = git("branch", "--show-current")
  await writeFile(path.join(cwd, "AGENTS.md"), "Use the project conventions.\n")
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
  try {
    await withTarget({ attach: server.url.origin, dir: cwd }, async (target) => {
      const signal = AbortSignal.timeout(30000)
      const resolve = (args: Parameters<typeof reviewTarget>[0]) => resolveReview(target, reviewTarget(args), signal)
      expect(await resolve({ commit: head.slice(0, 12) })).toMatchObject({ head, files: 1, additions: 1, deletions: 0 })
      expect(await resolve({ base: branch })).toMatchObject({ head, base: head, files: 0, additions: 0, deletions: 0 })
      expect(await resolve({ staged: true })).toMatchObject({ kind: "staged", files: 0 })
      expect((await resolve({ unstaged: true })).additions).toBeGreaterThan(0)
      await expect(resolve({ base: "missing-revision" })).rejects.toMatchObject({
        name: "VcsPrerequisiteError",
        data: { reason: "invalid_branch" },
      })
      const { session } = await selectSession(target, { title: "M4 selection" }, signal)
      expect((await sessionPage(target, false, "M4 selec")).sessions.map((s) => s.id)).toEqual([session.id])
      const sources = await target.sdk.session.instructions({ sessionID: session.id }, { throwOnError: true })
      expect(sources.data).toContain(path.join(cwd, "AGENTS.md"))
      const input = await prepareInput(target, "Explain @AGENTS.md", [], "@literal.ts")
      expect(input).toMatchObject({ text: "Explain @AGENTS.md\n@literal.ts", files: [{ filename: "AGENTS.md" }] })
      expect(await sessionTitle({ title: "" }, "Read this project")).toBe("Read this project")
    })
  } finally {
    await server.stop(true)
  }
}, 60000)

test("deletion walks the compound cursor and preserves the active project scope", () => {
  const pages: unknown[] = []
  function* list(options: any) {
    pages.push(options)
    const start = options.cursorSessionID ? 500 : 0
    for (let i = start; i < (start ? 502 : 500); i++)
      yield { ...base, id: "s" + i, projectID: i === 500 ? "other" : "mine", project: null }
  }
  const result = deletionCandidates(list as Parameters<typeof deletionCandidates>[0], "mine")
  expect([result.length, result.at(-1)?.id]).toEqual([501, "s501"])
  expect(pages[1]).toEqual({ cursorUpdated: 1000, cursorSessionID: "s499", limit: 500, roots: true, archived: true })
  const hint = sessionChoice(base, "streaming", 61000).hint
  for (const value of ["/repo", id.slice(-8), local("active", "执行中"), local("ago", "前")])
    expect(hint).toContain(value)
  expect(displayWidth(statsRow("调用次数 · 研究助手", "1,203"))).toBe(58)
})

test("bounded wire deltas and usage summarize prices from distinct completed steps", () => {
  expect(
    wireEvent(
      {
        type: "text_delta",
        messageID: "a",
        sessionID: id,
        partID: "p",
        field: "text",
        partType: "text",
        value: "xy",
        delta: "y",
      },
      2,
    ),
  ).toEqual({
    type: "text_delta",
    messageID: "a",
    partID: "p",
    field: "text",
    partType: "text",
    sequence: 2,
    delta: "y",
  })
  const display = progress(id, { quiet: true })
  const priced = {
    id: "one",
    type: "step-finish",
    cost: 0.3,
    billing: { status: "priced" },
    tokens: { total: 15, input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
  } as StepFinishPart
  for (const part of [priced, priced, { ...priced, id: "two", billing: { status: "unpriced" as const }, cost: 0 }])
    display.emit({ type: "step_finish", part })
  const receipt = display.finish({ id: "a", providerID: "p", modelID: "m", finish: "stop" } as AssistantMessage)
  expect(receipt).toMatchObject({
    stepCount: 2,
    costUSD: 0.3,
    billingCoveragePct: 50,
    usage: { input: 2, output: 4, reasoning: 6, cacheRead: 8, cacheWrite: 10 },
  })
  expect(billedCost(0, 0)).toBe(t("unpriced"))
  expect(billedCost(0.3, 50)).toContain(t("partial"))
})

test("localized catalog covers aliases, preferences and indexed code blocks", () => {
  for (const lang of ["en-US", "zh-CN"] as const) {
    const catalog = slashHelp(lang)
    for (const [key, entry] of Object.entries(registry))
      for (const word of [key, ...entry.aliases]) {
        expect(commandName(word)).toBe(key)
        expect(catalog.find((c) => c.value === word)?.hint).toContain(entry.description[lang === "en-US" ? 0 : 1])
      }
  }
  const w = { modelOverride: "p/m", agent: "coding", thinking: true, variant: "high" } as Workspace
  expect(preferences(w, { words: [], outputLastMessage: "a", outputSchema: "b" }, "dark")).toEqual({
    model: "p/m",
    agent: "coding",
    thinking: true,
    variant: "high",
    theme: "dark",
    outputLastMessage: "a",
    outputSchema: "b",
  })
  const reply = "~~~ts\none\n~~~\ntext\n~~~\ntwo\n~~~"
  expect([copyText(reply, "code"), copyText(reply, "code 1")]).toEqual(["two", "one"])
})

async function service(fn: (target: Target) => Promise<void>) {
  const routes: Record<string, unknown> = {
    "/global/health": { healthy: true, version: "other-build" },
    "/config": { model: "p/m" },
    "/provider": {
      all: [{ id: "p", name: "P", models: { m: { variants: { high: {} } } } }],
      connected: ["p"],
      issues: [{}],
    },
    "/vcs": { branch: "main" },
    "/session": [],
    "/session/status": {},
    "/permission": [],
    "/question": [],
    "/mcp": { files: { status: "connected" } },
    "/mcp/connect": true,
    "/mcp/disconnect": true,
    "/mcp/auth/authenticate": { status: "connected" },
    "/skill": [{ name: "review", description: "Audit" }],
    "/skill/issues": [],
    "/skill/mounts": {
      matrix: [{ grants: [{ name: "review", effective: true, agent_id: "coding" }] }],
      active_profile: "base",
    },
    "/tasks": { tasks: [{ task: { id: "t1", title: "Build", status: "running" }, pending_interactions: 1 }] },
    "/mission": [{ missionID: "m1", title: "Deploy", boardLane: "running" }],
    "/work-ledger": { rows: [{ kind: "project", id: "project", title: "Design" }] },
    "/experimental/project-memory": { filename: "MEMORY.MD", content: "Workspace", revision: 2, pendingCount: 3 },
    "/global/user-memory": {
      filename: "USER_MEMORY.MD",
      content: "Preferences",
      notes: [],
      pendingChanges: 0,
      revision: 3,
    },
    "/find/file": ["one.ts"],
  }
  const prefix = "/session/" + id
  Object.assign(routes, {
    [prefix]: base,
    [prefix + "/todo"]: [{ status: "pending", content: "Read file" }],
    [prefix + "/conversation"]: {
      agentView: { sessions: [{ sessionID: "child", agentID: "scout", status: "running" }] },
    },
    [prefix + "/side-chat"]: { id: "side" },
    [prefix + "/instructions"]: ["/repo/AGENTS.md"],
    [prefix + "/message"]: [{ info: { role: "assistant" }, parts: [{ type: "text", text: "Answer" }] }],
    [prefix + "/config"]: { config: { model: "p/m", apiKey: "example" }, origin: { model: "session" } },
    [prefix + "/rewind"]: { messagesAfterTarget: 2, affectedFiles: ["a.ts"] },
  })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/question")
        return Response.json({ name: "ProbeError", data: { message: "question offline" } }, { status: 503 })
      if (req.method === "PATCH") {
        const body = await req.json()
        return Response.json(
          url.pathname === prefix
            ? { ...base, title: body.title }
            : { config: { security_preset: body.security_preset }, origin: {} },
        )
      }
      return Response.json(routes[url.pathname] ?? { name: "Unknown", data: { message: url.pathname } }, {
        status: Object.hasOwn(routes, url.pathname) ? 200 : 404,
      })
    },
  })
  try {
    await withTarget({ attach: server.url.origin, dir: "/repo" }, fn)
  } finally {
    await server.stop(true)
  }
}

test("slash dispatch updates server presets and reads live scoped resources over the SDK", async () => {
  await using directory = await memoryDirectory()
  await service(async (target) => {
    const w = {
      session: base,
      target,
      config: { security_preset: "read-only", model: "p/m" },
      origin: {},
      agents: [],
      agent: "coding",
      modelOverride: "p/m",
      catalog: slashHelp(),
    } as unknown as Workspace
    const lines: string[] = []
    const actions: Parameters<typeof slash>[3] = {
      busy: false,
      signal: AbortSignal.timeout(30000),
      terminal: capabilities({}),
      print: (line) => lines.push(line),
      pick: async (_title, choices) => choices[0]?.value,
      async sideChat(side, text) {
        lines.push(side.id + " · " + text)
      },
      async login() {
        lines.push("auth")
      },
      rename: (s) => lines.push(s.title),
      applyTheme() {},
      reveal() {},
      inspect: () => [],
      clear() {},
      exit() {},
      async edit() {},
      async open() {},
      async steer() {},
      async command() {},
    }
    const invoke = async (command: string, args = "") => {
      await slash(w, command, args, actions)
      return lines.at(-1)
    }
    for (const next of ["auto", "full-access", "read-only"]) {
      await invoke("mode", nextPreset(w))
      expect(w.config.security_preset).toBe(next)
    }
    await invoke("plan", "off")
    expect(w.config.security_preset).toBe("full-access")
    await invoke("plan", "on")
    expect(w.config.security_preset).toBe("read-only")
    await invoke("variant", "high")
    expect(w.variant).toBe("high")
    await invoke("effort", "default")
    expect(w.variant ?? "default").toBe("default")
    expect(await invoke("rename", "My session")).toBe("My session")
    await slash(w, "btw", "Question", { ...actions, busy: true })
    expect(lines.at(-1)).toBe("side · Question")
    expect(await invoke("connect")).toBe("auth")
    const picks: string[] = []
    await slash(w, "undo", "msg_target", {
      ...actions,
      pick: async (_, choices) => {
        picks.push(...choices.map((c) => c.value))
        return "cancel"
      },
    })
    expect(picks).toEqual(["cancel", "both", "fork", "files"])
    for (const [command, args, term] of [
      ["memory", "project", "Workspace"],
      ["memory", "user", "Preferences"],
      ["instructions", "", "AGENTS.md"],
      ["tasks", "", "Build"],
      ["missions", "", "Deploy"],
      ["ledger", "", "Design"],
      ["agents", "", "scout"],
      ["todos", "", "Read file"],
      ["skills", "review", "Audit"],
      ["files", "", "one.ts"],
      ["mcp", "connect files", "files"],
      ["mcp", "disconnect files", "files"],
      ["mcp", "auth files", "files"],
      ["config", "", "<redacted>"],
      ["settings", "", "sessionOverrides"],
      ["keybindings", "ctrl", "Ctrl"],
      ["doctor", "", "other-build"],
    ] as const)
      expect(await invoke(command, args), command).toContain(term)
    w.modelOverride = "p/other"
    expect(await invoke("model", "default")).toContain("p/m")
    const file = path.join(directory.path, "session.md")
    await invoke("export", "md " + file)
    expect(await readFile(file, "utf8")).toContain("# Review")
    expect(await exportSession(target, id, "text")).toContain("Answer")
    expect(JSON.parse(await exportSession(target, id, "json")).info).toEqual(base)
  })
}, 60000)

test("one failed probe preserves other evidence, version and provider warnings have remedies", async () => {
  expect(listenerURL({ hostname: "localhost", port: 5987 })).toBe("http://localhost:5987")
  await service(async (target) => {
    const report = await diagnose({ target })
    expect(report.workspace).toMatchObject({
      branch: "main",
      providerIssues: 1,
      runnable: true,
      server: { version: "other-build", mismatch: true },
      pending: { permissions: 0, questions: null },
    })
    expect(summary(report.workspace!)).toContain("other-build")
    for (const [id, state] of [
      ["question.list", "fail"],
      ["server", "warn"],
      ["credentials", "warn"],
    ])
      expect(report.items.find((i) => i.id === id)).toMatchObject({ state, hint: expect.any(String) })
  })
})

test("GitHub scopes Git settings to the child process and preserves every text part", async () => {
  const { extractResponseText, gitEnvironment } = await import("../../src/cli/cmd/github-impl")
  const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "original" }
  const scoped = gitEnvironment(env, "fixture")
  expect([env.GIT_CONFIG_COUNT, env.GIT_CONFIG_VALUE_0, scoped.GIT_CONFIG_COUNT, scoped.GIT_CONFIG_KEY_3]).toEqual([
    "1",
    "original",
    "5",
    "user.name",
  ])
  expect(
    extractResponseText([
      { type: "text", text: "first" },
      { type: "text", text: "second" },
    ] as Parameters<typeof extractResponseText>[0]),
  ).toBe("first\nsecond")
})
