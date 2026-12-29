import { afterEach, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import fs from "node:fs/promises"
import path from "node:path"
import { capturePersistedBrowserPreviewTarget } from "@/browser-preview/capture"
import { persistBrowserPreviewTarget } from "@/browser-preview/persist"
import { runBrowserPreviewVerification } from "@/browser-preview/verification-core"
import { local } from "@/cli/interactive/i18n"
import { File } from "@/file"
import { Ripgrep } from "@/file/ripgrep"
import { Identifier } from "@/id/id"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { missionRecord } from "@/mission/projection"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { parsePorcelainV2 } from "@/project/vcs-porcelain"
import { ProtocolStore } from "@/protocol/store"
import { serverErrorResponse } from "@/server/error-handler"
import { BrowserPreviewRoutes } from "@/server/routes/browser-preview"
import { VcsRoutes } from "@/server/routes/vcs"
import { Server } from "@/server/server"
import { writeVcsCommitMessageStreamError } from "@/server/vcs-stream-error"
import { probeWebEmbedUrl } from "@/server/web-embed-probe"
import { Session } from "@/session"
import { executionLifecycleOrderKey } from "@/session/status"
import { SessionShell } from "@/session/shell-exec"
import { DEFAULT_BASH_TIMEOUT_MS } from "@/shell/timeout"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { MemoryTool } from "@/tool/memory"
import * as source from "@/util/git-source-stage"
import { Log } from "@/util/log"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { persistEstablishedTask } from "./fixture/engine-task"
import { copyFixtureGit } from "./fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)
const model = { providerID: "wave112", modelID: "local" }
const json = (body: object) => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
})

test("Y-01 shell deadline publishes a failed occurrence with partial output", async () => {
  expect(DEFAULT_BASH_TIMEOUT_MS).toBe(300_000)
  await using project = await memoryDirectory()
  await fs.mkdir(path.join(project.path, ".opencorvus"))
  await fs.writeFile(path.join(project.path, ".opencorvus", "opencorvus.jsonc"), JSON.stringify({ security_preset: "full-access" }))
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant" })
    const messageID = Identifier.ascending("message")
    const result = await SessionShell.shell({
      sessionID: session.id, messageID, agent: "chat", model, command: "echo partial-result\nsleep 60",
    }, 12_000)
    const part = result.parts[0]
    if (part?.type !== "tool" || part.state.status !== "error") throw new Error("Unexpected receipt " + JSON.stringify(part))
    const { message } = part.state.failure
    expect(message).toMatch(/^Tool execution timed out after 12000ms including preparation \(deadline \d+\)$/)
    expect((await Session.messages({ sessionID: session.id })).find(row => row.info.id === result.info.id)).toMatchObject({
      info: { role: "assistant", finish: "error", error: { data: { message: expect.stringContaining(message) } } },
      parts: [{ state: {
        status: "error", failure: { kind: "session-shell-timeout", name: "TimeoutError", message },
        metadata: { output: expect.stringContaining("partial-result") },
      } }],
    })
    expect(ProtocolStore.latestSessionOccurrenceEvent(session.id, "agent.execution.lifecycle", messageID)?.payload?.status)
      .toMatchObject({ type: "terminal", reason: "error", final_message_id: result.info.id })
  } })
}, 60_000)

test.each(["missing", "not-directory"] as const)("AA-01 warm %s project rejects work and preserves deletion rules", async reason => {
  await using root = await memoryDirectory()
  const directory = path.join(root.path, "workspace")
  await fs.mkdir(directory)
  const projectID = await Instance.provide({ directory, fn: () => Instance.project.id })
  await fs.rename(directory, path.join(root.path, "moved"))
  if (reason === "not-directory") await fs.writeFile(directory, "replaced")
  await expect(Instance.provide({ directory, fn: () => Instance.project.id })).rejects.toMatchObject({
    name: "ProjectDirectoryIntegrityError", data: { directory, reason },
  })
  if (reason === "not-directory") {
    expect(await fs.readFile(directory, "utf8")).toBe("replaced")
    return
  }
  const result = await Server.App().request("/project/current", {
    ...json({ surface: "overlay.work_ledger", reason: "Remove vanished project" }),
    method: "DELETE", headers: { "content-type": "application/json", "x-opencorvus-directory": directory },
  })
  expect({ status: result.status, body: await result.json() }).toMatchObject({
    status: 200, body: { ok: true, status: "committed", projectID, directory },
  })
}, 60_000)

test("AA-12 unreachable probe retains only the transport diagnosis", async () => {
  const detail = "ECONNRESET: The socket connection was closed unexpectedly"
  const error = new Error(detail + ". For more information, pass `verbose: true` in the second argument to fetch(). ")
  const fetchImpl = Object.assign(async () => { throw error }, { preconnect: fetch.preconnect })
  const result = await probeWebEmbedUrl({ url: "http://localhost:8123/", fetchImpl })
  expect(result).toMatchObject({ embeddable: false, blockReason: "unreachable", detail })
})

test("AB-07 malformed UTF-8 and binary files have distinct persisted byte diagnostics", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await fs.writeFile(path.join(project.path, "bad.txt"), Buffer.from([0xc3, 0x28]))
    await fs.writeFile(path.join(project.path, "raw.bin"), Buffer.from([0, 0]))
    const binary = { type: "binary" as const, content: "", sizeBytes: 2 }
    expect(File.Content.parse(await File.read("bad.txt"))).toEqual({ ...binary, decodeFailureEncoding: "UTF-8" })
    expect(await File.read("raw.bin")).toEqual(binary)
  } })
}, 30_000)

test.each(["--numstat", "--unified"] as const)("AB-13 a rename during %s keeps the surviving Git diff", async phase => {
  await using project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  for (const name of ["moving.txt", "stable.txt"]) await fs.writeFile(path.join(project.path, name), "stable\n")
  await Instance.provide({ directory: project.path, fn: async () => {
    const run = source.gitSourceEntryGit
    using race = spyOn(source, "gitSourceEntryGit").mockImplementation(async (args, options) => {
      if (args.includes("--no-index") && args.at(-1) === "moving.txt" && args.some(arg => arg.startsWith(phase))) {
        await fs.rename(path.join(project.path, "moving.txt"), path.join(project.path, "renamed.txt"))
      }
      return run(args, options)
    })
    const diff = await Vcs.diff("git")
    expect(diff.filter(row => row.file.endsWith(".txt"))).toMatchObject([
      { file: "stable.txt", status: "added", additions: 1, deletions: 0, patch: expect.stringContaining("+stable") },
    ])
    expect(await fs.readFile(path.join(project.path, "renamed.txt"), "utf8")).toBe("stable\n")
  } })
}, 60_000)

test("AA-03 the latest replies of the Mission and its child control the attention lane", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const mission = await ensureMissionSession({
      missionID: "wave112", defaultCwd: project.path, productPillar: "code", heldExpertSquadIDs: ["base"],
    })
    let now = Date.now()
    async function turn(sessionID: string, failed: boolean) {
      const parentID = Identifier.ascending("message")
      const agent = sessionID === mission.id ? "mission" : "coding"
      await Session.updateMessage({
        sessionID, role: "user", id: parentID, author: "user", agent, time: { created: ++now }, model,
      })
      await Session.updateMessage({
        sessionID, id: Identifier.ascending("message"), parentID, acceptedInputMessageIDs: [parentID],
        role: "assistant", agent, author: agent, ...model,
        time: { created: ++now, completed: ++now }, finish: failed ? "error" : "stop",
        error: failed ? { name: "UnknownError", data: { message: "Turn failed" } } : undefined,
        path: { cwd: project.path, root: project.path }, cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
    }
    await turn(mission.id, true)
    expect(missionRecord(mission)).toMatchObject({ boardLane: "attention", latestTurnFailed: true })
    await turn(mission.id, false)
    const taskID = Identifier.ascending("task")
    const rootSession = Session.prepareRootNext({ kind: "root", directory: project.path, title: "Child" })
    const projectID = Instance.project.id
    const packageRevision = {
      scope: "built_in" as const, projectID: null, namespace: "builtin", id: "base",
      version: "2026.08.06.1", packageDigest: "a".repeat(64),
    }
    persistEstablishedTask({
      taskID, rootSession, now, projectID, title: "Child", request: "Inspect", productPillar: "code",
      source: "mission", metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
      packageRevision,
      executionCapsuleBinding: await prepareDirectoryTaskBinding({
        taskID, projectID, rootDirectory: project.path, mode: "native",
        packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now,
      }),
    })
    const childOrchestrator = await Session.createNext({
      directory: project.path,
      parentID: rootSession.id,
      kind: "orchestrator",
      title: "Agent: Child",
    })
    async function childTurn(failed: boolean) {
      const inputID = Identifier.ascending("message")
      await Session.updateMessage({
        sessionID: childOrchestrator.id,
        role: "user",
        id: inputID,
        author: "orchestrator",
        agent: "orchestrator",
        time: { created: ++now },
        model,
      })
      await ProtocolStore.appendEvent({
        kind: "event",
        type: "agent.execution.lifecycle",
        aggregate: "task",
        aggregate_id: taskID,
        task_id: null,
        session_id: childOrchestrator.id,
        source: "wave112-test",
        emitted_at: ++now,
        order_key: executionLifecycleOrderKey(childOrchestrator.id, inputID),
        payload: {
          inputMessageID: inputID,
          status: {
            type: "terminal",
            reason: failed ? "error" : "completed",
            ...(failed ? { error: "Turn failed" } : {}),
          },
        },
      })
    }
    await childTurn(true)
    expect(missionRecord(mission)).toMatchObject({ boardLane: "running", tasks: [{ latestTurnFailed: true }] })
    await EngineService.cancelTask(taskID, {
      origin: { actor: "user", source: "task.cancel", requestID: taskID + ":stop", surface: "api", reason: "Settle creation ingress" },
    })
    expect(missionRecord(mission)).toMatchObject({
      boardLane: "attention", latestTurnFailed: false,
      tasks: [{ id: taskID, latestTurnFailed: true, activityStatus: "inactive" }],
    })
    await childTurn(false)
    expect(missionRecord(mission)).toMatchObject({ boardLane: "review", tasks: [{ id: taskID, latestTurnFailed: false }] })
  } })
}, 60_000)

test("Y-06 global note schema rejects unpaired surrogates and persists exact Unicode receipt", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const tool = await MemoryTool.init()
    const full = "😃".repeat(4000)
    expect(tool.parameters.parse({ action: "global_note", content: full })).toEqual({ action: "global_note", content: full })
    for (const [content, code] of [["\ud83d", "custom"], [full + "😃", "too_big"]]) {
      const validation = tool.parameters.safeParse({ action: "global_note", content })
      if (validation.success) throw new Error("Expected content validation error")
      expect(validation.error.issues[0]).toMatchObject({ code, path: ["content"] })
      expect(() => GlobalUserMemory.addNote({ content })).toThrow()
    }
    const note = GlobalUserMemory.addNote({ content: full })
    expect(note.content).toBe(full)
    expect(GlobalUserMemory.read().notes[0]).toEqual(note)
  } })
}, 30_000)

test("Z-01 unsupported Git write options produce a validation issue", async () => {
  const app = VcsRoutes(Log.Default)
  for (const [route, body] of [
    ["branch", { branch: "main" }], ["commit", { expectedBranch: "main", message: "save" }],
    ["push", { expectedBranch: "main" }], ["commit-message/stream", {}],
  ] as const) {
    const response = await app.request("/vcs/" + route, json({ ...body, amend: true }))
    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 400, body: { error: [{ code: "unrecognized_keys", path: [] }] },
    })
  }
})

async function cli(cwd: string, ...args: string[]) {
  const child = Bun.spawn([
    process.execPath, "run", "--no-env-file", "--tsconfig-override=" + path.resolve(import.meta.dir, "../tsconfig.json"),
    path.resolve(import.meta.dir, "../src/index.ts"), ...args,
  ], { cwd, env: currentTestChildEnvironment(), stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  return { exit, stdout: stdout.trim(), stderr }
}

test("Z-02/Z-06/Z-08 command-line JSON failures and the original session window", async () => {
  await using project = await memoryDirectory()
  const session = await Instance.provide({
    directory: project.path, fn: () => Session.create({ kind: "assistant", title: "Existing session" }),
  })
  await Database.awaitEffectIdle(10_000)
  Database.close()
  const error = async (...args: string[]) => {
    const result = await cli(project.path, ...args)
    expect(result.exit, result.stderr).toBe(1)
    const envelope = JSON.parse(result.stdout)
    expect(envelope).toMatchObject({ type: "error", timestamp: expect.any(Number) })
    return envelope.error
  }
  expect(await error("run", "example", "--model", "not-a-model", "--format", "json")).toMatchObject({
    name: "ProviderInvalidModelReferenceError", data: { value: "not-a-model" },
  })
  for (const value of ["0", "-1", "abc", "1.5", "201", "01"]) {
    expect(await error("session", "list", "--max-count", value, "--format=json")).toMatchObject({
      data: { message: expect.stringMatching(/--max-count.*1.*200/) },
    })
  }
  for (const limit of ["1", "200"]) {
    const list = await cli(project.path, "session", "list", "--max-count", limit, "--format=json")
    expect(list.exit, list.stderr).toBe(0)
    expect(JSON.parse(list.stdout).map((entry: { id: string }) => entry.id)).toEqual([session.id])
  }
  for (const args of [["--format=json"], ["--format", "json"]]) {
    expect(await error("export", "invalid", ...args)).toEqual({
      name: "Error", data: { message: local("Invalid canonical session identifier", "会话标识格式无效") },
    })
  }
}, 240_000)

test("Z-03 relative search and file status paths round trip through both Git index routes", async () => {
  await using project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  const file = "nested/wave112.txt"
  await fs.mkdir(path.join(project.path, "nested"))
  await fs.writeFile(path.join(project.path, file), "wave112needle\n")
  await Instance.provide({ directory: project.path, fn: async () => {
    const app = new Hono().onError(serverErrorResponse).route("/", VcsRoutes(Log.Default))
    const found = await File.search({ query: "wave112.txt", type: "file" })
    const [match] = await Ripgrep.searchHost({ cwd: project.path, pattern: "wave112needle" })
    expect(found).toEqual([file])
    expect(match.path.text).toBe(file)
    expect(await Array.fromAsync(Ripgrep.filesForHost({ cwd: project.path, glob: ["*.txt"] }))).toEqual([file])
    expect(await File.status()).toContainEqual({ path: file, status: "added", added: 1, removed: 0 })
    const staged = await app.request("/vcs/stage", json({ paths: found }))
    expect({ status: staged.status, body: await staged.json() }).toMatchObject({ status: 200, body: { staged: 1 } })
    const unstaged = await app.request("/vcs/unstage", json({ paths: [match.path.text] }))
    expect({ status: unstaged.status, body: await unstaged.json() }).toMatchObject({ status: 200, body: { staged: 0 } })
    expect((await Vcs.status()).find(row => row.path === file)).toMatchObject({ path: file, untracked: true })
  } })
}, 90_000)

test("Z-04/AB-03 conflict counts agree with the staged entries", async () => {
  const parsed = await parsePorcelainV2([
    "u UU N... 100644 100644 100644 100644 a b c both.txt",
    "u AA N... 000000 100644 100644 100644 a b c new.txt",
    "1 M. N... 100644 100644 100644 a b staged.txt",
    "? fresh.txt", "",
  ].join("\0"), async () => new Map())
  expect([parsed.staged, parsed.conflicts, parsed.untracked]).toEqual([1, 2, 1])
  expect(parsed.entries.map(row => [row.path, row.staged, row.conflicted])).toEqual([
    ["both.txt", false, true], ["new.txt", false, true], ["staged.txt", true, false], ["fresh.txt", false, false],
  ])
})

test("Z-05 capture and subsequent reads retain an unreachable target and published evidence", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Capture" }, prepareDirectoryTaskBinding)
    const url = "http://localhost:25/"
    const size = { width: 1920, height: 1200 }
    const target = await persistBrowserPreviewTarget({ taskID, url, viewports: [{ id: "desktop", labelKey: "desktop", ...size }] })
    const route = "/task/" + taskID + "/browser-preview"
    const app = BrowserPreviewRoutes()
    const initial = await (await app.request(route)).json()
    expect(initial).toMatchObject({ status: "failed", kind: "failed", diagnostics: [expect.stringContaining("25")] })
    const result = await capturePersistedBrowserPreviewTarget({
      taskID, targetID: target.id, viewportIDs: ["desktop"],
      verify: input => runBrowserPreviewVerification(input, async job => ({
        manifest: { jobID: job.jobID, taskID, targetID: target.id, manifestPath: path.join(job.outDir, "manifest.json"), operations: [] },
        captures: {
          desktop: {
            url, captured: false, passed: false, summary: "unreachable",
            requested_viewport: size, viewport: { ...size, capped: false },
            capture_error: { kind: "capture_failed", message: "unreachable" },
          },
        },
      })),
    })
    expect(result.evidenceIDs).toEqual({ desktop: expect.any(String) })
    expect(result).toMatchObject({ status: "failed", target: { ...initial, latestEvidenceIDs: result.evidenceIDs } })
    expect(await (await app.request(route)).json()).toEqual({ ...initial, latestEvidenceIDs: result.evidenceIDs })
  } })
}, 60_000)

test.each(["not_git", "nothing_to_commit"] as const)("Z-07 stream publishes the %s prerequisite", async reason => {
  const events: string[] = []
  const message = "Commit prerequisite: " + reason
  const result = await writeVcsCommitMessageStreamError({
    error: new Vcs.PrerequisiteError({ reason, message }),
    stream: { async writeSSE(event) { events.push(event.data) } },
    requestID: "wave112", logError() {},
  })
  expect(result).toEqual({ type: "error", code: reason, message })
  expect(events.map(line => JSON.parse(line))).toEqual([result])
})
