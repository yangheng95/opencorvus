import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { parseConfigPath } from "@/cli/config-path"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const PKG_DIR = path.resolve(import.meta.dir, "..")

function runCliSubprocess(args: string[], options: { home: string; cwd?: string }) {
  const proc = Bun.spawnSync([process.execPath, "--no-env-file", "src/index.ts", ...args], {
    cwd: options.cwd ?? PKG_DIR,
    env: {
      ...currentTestChildEnvironment(),
      OPENCORVUS_HOME: options.home,
      OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "true",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  })
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  }
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
}, 30_000)

describe("R32 harness positive contract tests", () => {
  test("R32-01: clean optional-body HTTP routes accept 0-byte bodies (including JS SDK session.fork / ACP path) and still reject malformed JSON", async () => {
    await using project = await memoryProject("r32-optional-body")
    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path }

    const source = await Instance.provide({
      directory: project.path,
      fn: () => Session.create({ kind: "assistant", title: "R32 Fork Source" }),
    })

    // 1. Direct 0-byte POST /session/:sessionID/fork
    const rawFork = await app.request(`http://localhost/session/${source.id}/fork`, {
      method: "POST",
      headers,
    })
    expect(rawFork.status).toBe(200)
    const rawForked = (await rawFork.json()) as { id: string }
    expect(rawForked.id.startsWith("ses_")).toBe(true)
    expect(rawForked.id === source.id).toBe(false)

    // 2. JS SDK session.fork (exact call used by ACP unstable_forkSession)
    const sdk = createOpenCorvusClient({
      baseUrl: "http://localhost",
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init))) as typeof fetch,
    })
    const sdkFork = await sdk.session.fork({ sessionID: source.id, directory: project.path }, { throwOnError: true })
    expect(sdkFork.data.id.startsWith("ses_")).toBe(true)
    expect(sdkFork.data.id === source.id).toBe(false)

    // 3. Non-empty malformed JSON still fails with 400
    const badFork = await app.request(`http://localhost/session/${source.id}/fork`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: "{bad",
    })
    expect(badFork.status).toBe(400)
    expect(await badFork.json()).toMatchObject({
      success: false,
      error: [{ message: "Malformed JSON in request body" }],
    })

    // 4. POST /lsp/problems with 0-byte body
    const lspProblems = await app.request("http://localhost/lsp/problems", {
      method: "POST",
      headers,
    })
    expect(lspProblems.status).toBe(200)
    const lspPayload = (await lspProblems.json()) as { files: unknown[] }
    expect(Array.isArray(lspPayload.files)).toBe(true)

    // 5. POST /global/welcome-suggestions/refresh with 0-byte body
    const refreshWelcome = await app.request("http://localhost/global/welcome-suggestions/refresh", {
      method: "POST",
    })
    expect(refreshWelcome.status).toBe(200)
    const welcomePayload = (await refreshWelcome.json()) as { items: unknown[] }
    expect(Array.isArray(welcomePayload.items)).toBe(true)

    // 6. POST /interaction/:interactionID/reject with 0-byte body reaches domain lookup (404, not 400 malformed JSON)
    const rejectMissing = await app.request("http://localhost/interaction/int_00000000000000000000000000/reject", {
      method: "POST",
      headers,
    })
    expect(rejectMissing.status).toBe(404)

    // 7. Browser operator optional-body routes with 0-byte body reach browser service lookup (BROWSER_SESSION_NOT_FOUND)
    for (const suffix of ["tabs", "screenshot", "devtools/clear"]) {
      const res = await app.request(`http://localhost/browser/bs_missing/${suffix}?sessionID=${source.id}`, {
        method: "POST",
        headers,
      })
      expect(res.status, suffix).toBe(400)
      expect(await res.json(), suffix).toMatchObject({
        success: false,
        data: { code: "BROWSER_SESSION_NOT_FOUND" },
      })
    }
  }, 30_000)

  test("R32-02: top-level fork/resume failed lookups keep project registry empty and invalid --dir reports a clean diagnostic", async () => {
    await using home = await memoryDirectory("r32-cli-ghost-home")
    await using freshDir = await memoryDirectory("r32-cli-ghost-fresh")

    const forkFail = runCliSubprocess(["fork", "bad-session", "--dir", freshDir.path], { home: home.path })
    expect(forkFail.exitCode).toBe(1)

    const resumeFail = runCliSubprocess(["resume", "bad-session", "--dir", freshDir.path], { home: home.path })
    expect(resumeFail.exitCode).toBe(1)

    const scrap = runCliSubprocess(["debug", "scrap"], { home: home.path })
    expect(scrap.exitCode, scrap.stderr).toBe(0)
    expect(JSON.parse(scrap.stdout)).toEqual([])

    const missingDir = path.join(freshDir.path, "does-not-exist-r32")
    const badDir = runCliSubprocess(["run", "hello", "--dir", missingDir], { home: home.path })
    expect(badDir.exitCode).toBe(1)
    expect(badDir.stderr.trim()).toBe(`Failed to change directory to ${missingDir}`)
  }, 60_000)

  test("R32-03: config path rejects blank segments while preserving literal paths, and session/fork CLI flags report direct validation errors", async () => {
    expect(() => parseConfigPath("")).toThrow(/Invalid configuration path/)
    expect(() => parseConfigPath("   ")).toThrow(/Invalid configuration path/)
    expect(() => parseConfigPath("provider.   .models")).toThrow(/Invalid configuration path/)
    expect(() => parseConfigPath(" .model")).toThrow(/Invalid configuration path/)
    expect(parseConfigPath('provider.di2.models["v1.5"]').segments.map((s) => s.key)).toEqual([
      "provider",
      "di2",
      "models",
      "v1.5",
    ])
    expect(parseConfigPath(String.raw`provider.di2.models.v1\.5`).segments.map((s) => s.key)).toEqual([
      "provider",
      "di2",
      "models",
      "v1.5",
    ])

    await using home = await memoryDirectory("r32-cli-diag-home")
    await using workdir = await memoryDirectory("r32-cli-diag-dir")

    const cases: { args: string[]; expectedMatch: RegExp }[] = [
      { args: ["config", "unset", "   ", "--dir", workdir.path], expectedMatch: /Invalid configuration path/ },
      { args: ["session", "rollout", "bad-session", "--dir", workdir.path], expectedMatch: /Invalid sessionID:/ },
      {
        args: ["session", "import-rollout", "bad-session", "missing.jsonl", "--dir", workdir.path],
        expectedMatch: /Invalid sessionID:/,
      },
      { args: ["session", "events", "bad-session", "--dir", workdir.path], expectedMatch: /Invalid sessionID:/ },
      {
        args: ["session", "submit", "bad-session", "--op", "{}", "--dir", workdir.path],
        expectedMatch: /Invalid sessionID:/,
      },
      { args: ["session", "context", "bad-session", "--dir", workdir.path], expectedMatch: /Invalid sessionID:/ },
      {
        args: ["session", "rewind", "bad-session", "--to", "msg_1", "--dir", workdir.path],
        expectedMatch: /Invalid sessionID:/,
      },
      {
        args: ["session", "rewind", "ses_00000000000000000000000000", "--to", "bad-msg", "--dir", workdir.path],
        expectedMatch: /Invalid --to message ID:/,
      },
      {
        args: ["fork", "--through", "bad-msg", "--dir", workdir.path],
        expectedMatch: /Invalid --through message ID:/,
      },
    ]

    for (const entry of cases) {
      const result = runCliSubprocess(entry.args, { home: home.path })
      expect(result.exitCode, entry.args.join(" ")).toBe(1)
      expect(result.stderr, entry.args.join(" ")).toMatch(entry.expectedMatch)
      expect(result.stderr.trim().startsWith("Error: Unexpected error"), entry.args.join(" ")).toBe(false)
    }
  }, 60_000)

  test("R32-04: tightened clean HTTP routes reject unknown query keys with 400 while preserving project ?directory= routing", async () => {
    await using project = await memoryProject("r32-strict-query")
    const app = Server.App()
    const dirHeader = { "x-opencorvus-directory": project.path }
    const jsonDirHeaders = { ...dirHeader, "content-type": "application/json" }

    const session = await Instance.provide({
      directory: project.path,
      fn: () => Session.create({ kind: "assistant", title: "R32 Strict Query Session" }),
    })
    const fakeTaskID = "tsk_00000000000000000000000000"
    const fakeMessageID = "msg_00000000000000000000000000"
    const fakePartID = "prt_00000000000000000000000000"

    // Valid ?directory= on project-scoped route still succeeds
    const validWithDir = await app.request(
      `http://localhost/session/${session.id}?directory=${encodeURIComponent(project.path)}`,
    )
    expect(validWithDir.status).toBe(200)

    const cases: { label: string; url: string; method?: string; headers?: Record<string, string>; body?: string }[] = [
      { label: "POST /global/chat", url: "http://localhost/global/chat?__r32_bogus=1", method: "POST" },
      { label: "POST /global/work", url: "http://localhost/global/work?__r32_bogus=1", method: "POST" },
      {
        label: "POST /global/chat/start",
        url: "http://localhost/global/chat/start?__r32_bogus=1",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "hi" }),
      },
      { label: "GET /global/publication", url: "http://localhost/global/publication?projectID=p1&__r32_bogus=1" },
      {
        label: "GET /global/publication/source",
        url: "http://localhost/global/publication/source?projectID=p1&occurrenceID=occ1&__r32_bogus=1",
      },
      { label: "GET /session/:id", url: `http://localhost/session/${session.id}?__r32_bogus=1`, headers: dirHeader },
      {
        label: "GET /session/:id/children",
        url: `http://localhost/session/${session.id}/children?__r32_bogus=1`,
        headers: dirHeader,
      },
      {
        label: "GET /session/:id/forks",
        url: `http://localhost/session/${session.id}/forks?__r32_bogus=1`,
        headers: dirHeader,
      },
      {
        label: "GET /session/:id/todo",
        url: `http://localhost/session/${session.id}/todo?__r32_bogus=1`,
        headers: dirHeader,
      },
      {
        label: "POST /session",
        url: "http://localhost/session?__r32_bogus=1",
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({ kind: "assistant" }),
      },
      {
        label: "POST /session/:id/message",
        url: `http://localhost/session/${session.id}/message?__r32_bogus=1`,
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({ messageID: fakeMessageID, parts: [{ type: "text", text: "hi" }] }),
      },
      {
        label: "POST /session/:id/composer-prediction",
        url: `http://localhost/session/${session.id}/composer-prediction?__r32_bogus=1`,
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({}),
      },
      {
        label: "GET /session/:id/message/:mid",
        url: `http://localhost/session/${session.id}/message/${fakeMessageID}?__r32_bogus=1`,
        headers: dirHeader,
      },
      {
        label: "GET /session/:id/message/:mid/part/:pid",
        url: `http://localhost/session/${session.id}/message/${fakeMessageID}/part/${fakePartID}?__r32_bogus=1`,
        headers: dirHeader,
      },
      {
        label: "GET /task/:tid/conversation/board",
        url: `http://localhost/task/${fakeTaskID}/conversation/board?__r32_bogus=1`,
        headers: dirHeader,
      },
      {
        label: "PUT /task/:tid/browser-preview/target",
        url: `http://localhost/task/${fakeTaskID}/browser-preview/target?__r32_bogus=1`,
        method: "PUT",
        headers: jsonDirHeaders,
        body: JSON.stringify({ url: "http://127.0.0.1:3000" }),
      },
      {
        label: "POST /task",
        url: "http://localhost/task?__r32_bogus=1",
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({ request: "audit" }),
      },
      {
        label: "POST /coding/chat/session",
        url: "http://localhost/coding/chat/session?__r32_bogus=1",
        method: "POST",
        headers: dirHeader,
      },
      {
        label: "GET /coding/chat/sessions",
        url: "http://localhost/coding/chat/sessions?__r32_bogus=1",
        headers: dirHeader,
      },
      {
        label: "POST /global/providers/discovery/dismiss",
        url: "http://localhost/global/providers/discovery/dismiss?__r32_bogus=1",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fingerprints: ["fp1"] }),
      },
      {
        label: "POST /provider/discovery/dismiss",
        url: "http://localhost/provider/discovery/dismiss?__r32_bogus=1",
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({ fingerprints: ["fp1"] }),
      },
      {
        label: "POST /global/skill/install",
        url: "http://localhost/global/skill/install?__r32_bogus=1",
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "url", source: "https://example.com/skill.md" }),
      },
      {
        label: "POST /log",
        url: "http://localhost/log?__r32_bogus=1",
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({ entries: [{ service: "test", level: "info", message: "hi" }] }),
      },
      {
        label: "POST /attachment/directory-reference",
        url: "http://localhost/attachment/directory-reference?__r32_bogus=1",
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({ path: project.path }),
      },
      {
        label: "POST /browser/sessions/open",
        url: "http://localhost/browser/sessions/open?__r32_bogus=1",
        method: "POST",
        headers: jsonDirHeaders,
        body: JSON.stringify({ sessionID: session.id }),
      },
    ]

    for (const entry of cases) {
      const res = await app.request(entry.url, {
        method: entry.method ?? "GET",
        headers: entry.headers,
        body: entry.body,
      })
      expect(res.status, entry.label).toBe(400)
      expect(await res.json(), entry.label).toMatchObject({ success: false })
    }
  }, 30_000)
})
