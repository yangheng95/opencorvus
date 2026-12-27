import { afterEach, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import fs from "node:fs/promises"
import path from "node:path"
import { GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH } from "@opencorvus-ai/transport-protocol"
import { Config } from "@/config/config"
import { ensureGitProjectMetadata } from "@/engine/git"
import { Ripgrep } from "@/file/ripgrep"
import { Identifier } from "@/id/id"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import type { PermissionAuthority } from "@/permission/authority"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { Vcs } from "@/project/vcs"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { AutomationService } from "@/scheduler/automation-service"
import { serverErrorResponse } from "@/server/error-handler"
import { GlobalMemoryRoutes } from "@/server/routes/global-memory"
import { SessionRoutes } from "@/server/routes/session"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptOwnerTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { hostGit } from "@/util/git"
import { Workspace } from "@/workspace/workspace"
import { Worktree } from "@/worktree"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

test("AC-01 cold startup keeps the exact undecided invocation in either project and settles its siblings", async () => {
  await using root = await memoryDirectory()
  await using first = await memoryProject("first")
  await using second = await memoryProject("second")
  const source = path.join(root.path, "input.txt")
  await fs.writeFile(source, "A permission-bearing read.\n")
  async function run(mode: "standalone-cut" | "standalone-inspect", directory: string) {
    const child = Bun.spawn([
      process.execPath, "--config=" + path.join(import.meta.dir, "empty-bunfig.toml"),
      path.join(import.meta.dir, "fixture", "permission-message-owner-worker.ts"),
      mode, directory, source, path.join(root.path, path.basename(directory) + ".json"),
    ], {
      cwd: path.dirname(import.meta.dir),
      env: { ...process.env, OPENCORVUS_HOME: path.join(root.path, "runtime"), OPENCORVUS_PROJECT_DIR: directory },
      stdout: "pipe", stderr: "pipe",
    })
    const [output, error, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    expect(code, error).toBe(mode === "standalone-cut" ? 86 : 0)
    return JSON.parse(output)
  }
  const projects = [first.path, second.path]
  const cuts: { pending: PermissionAuthority.Request }[] = []
  for (const directory of projects) cuts.push(await run("standalone-cut", directory))
  for (const [i, directory] of projects.entries()) {
    const { pending } = cuts[i]
    expect(await run("standalone-inspect", directory)).toMatchObject({
      observation: "dead_or_reused", recoveredProjects: 1, terminalized: false,
      approved: { state: { status: "completed" } },
      undecided: { callID: pending.toolCallID, state: { status: "running" } },
      lost: { state: { status: "error", failure: { kind: "process-execution-interrupted" } } },
      pending: [pending.id], unfinished: [pending.messageID],
    })
  }
}, 180_000)

test("AC-02 / AD-03 a reused process identity admits snapshot and message edits, retaining active and waking owners", async () => {
  await using root = await memoryDirectory()
  await Instance.provide({ directory: root.path, fn: async () => {
    const info = await Session.create({ kind: "assistant", title: "External edits" })
    const sessionID = info.id
    const processOwner = currentRuntimeProcessOccurrence()
    const install = (fields: Partial<typeof SessionPromptOwnerTable.$inferInsert> = {}) => {
      Database.immediateTransaction(db => db.insert(SessionPromptOwnerTable).values({
        session_id: sessionID, project_id: info.projectID, directory: info.directory,
        generation: Identifier.ascending("call"), owner_pid: processOwner.pid,
        owner_process_instance_id: "retired-" + processOwner.processInstanceID,
        owner_occurrence_id: Identifier.ascending("call"), time_acquired: Date.now(), ...fields,
      }).run())
    }
    const messageID = Identifier.ascending("message")
    const part = { type: "text" as const, id: Identifier.ascending("part"), sessionID, messageID, text: "original" }
    install()
    expect(SessionPromptOwner.observeCurrent(sessionID)?.observation).toBe("dead_or_reused")
    await Session.importSnapshot({ info, messages: [{
      info: {
        id: messageID, sessionID, role: "user", author: "user", agent: "coding", time: { created: Date.now() },
        model: { providerID: "local", modelID: "review" },
      },
      parts: [part],
    }] })
    expect(await MessageStore.parts(messageID)).toMatchObject([part])
    install()
    expect(await Session.updatePart({ ...part, text: "direct" })).toMatchObject({ text: "direct" })
    install()
    expect(await Session.editPart({ ...part, text: "edited" })).toMatchObject({ text: "edited" })
    install()
    expect(await Session.removePart({ sessionID, messageID, partID: part.id })).toBe(part.id)
    install()
    Session.assertExternalMutationAllowed(sessionID)
    install()
    expect(await Session.removeMessage({ sessionID, messageID })).toBe(messageID)
    install({ active_input_message_id: messageID })
    expect(() => Session.assertExternalMutationAllowed(sessionID)).toThrow(Session.BusyError)
    expect(SessionPromptOwner.current(sessionID)).toMatchObject({ active_input_message_id: messageID })
    Database.immediateTransaction(db => db.update(SessionPromptOwnerTable)
      .set({ active_input_message_id: null, inbox_wake_seq: 3 })
      .where(eq(SessionPromptOwnerTable.session_id, sessionID)).run())
    expect(() => Session.assertExternalMutationAllowed(sessionID)).toThrow(Session.BusyError)
    expect(SessionPromptOwner.current(sessionID)).toMatchObject({ inbox_wake_seq: 3 })
  } })
}, 60_000)

test.each(["reserved", "streaming"] as const)("AD-04 a deleted %s Session target settles its manual fire on attempt one", async phase => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "root", title: "Daily target" })
    const automation = await AutomationService.create({
      name: "daily", target: { scope: "session", sessionId: session.id },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY", prompt: "Report progress",
    })
    const remove = async () => {
      await Session.setArchived({ sessionID: session.id, time: Date.now() })
      await EngineService.deleteSession(session.id, { projectID: session.projectID })
    }
    using reservation = phase === "reserved" ? AutomationService.TestHooks.installAfterRunReservation(remove) : undefined
    using wake = AutomationService.TestHooks.installWakeExecutor(async input => ({
      sessionID: input.sessionID!, messageID: input.messageID!,
      activation: Promise.resolve({ owner: new AbortController().signal }),
      completion: remove().then(() => { throw new Error("Target stream interrupted") }),
    }))
    const runs = await AutomationService.runNow(automation.id, "deleted-target")
    expect(runs).toMatchObject([{ outcome: "disposition", disposition: "target_deleted" }])
    expect(AutomationService.listFireHistory(automation.id).find(fire => fire.origin === "manual_api"))
      .toMatchObject({ attemptCount: 1, retryAt: null })
    expect(await AutomationService.runNow(automation.id, "deleted-target")).toEqual(runs)
  } })
}, 90_000)

test("AD-04 a scheduled retry settles the original reserved run when the Session was deleted between attempts", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "root", title: "Retry target" })
    const automation = await AutomationService.create({
      name: "scheduled retry", target: { scope: "session", sessionId: session.id },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY", prompt: "Report status",
    })
    let now = automation.nextRun!
    using clock = spyOn(Date, "now").mockImplementation(() => now)
    using wake = AutomationService.TestHooks.installWakeExecutor(async () => {
      throw new Error("Transport interruption")
    })
    await AutomationService.TestHooks.runDueWithSignal(new AbortController().signal)
    const fire = AutomationService.listFireHistory(automation.id).find(item => item.state === "retry_wait")!
    expect(fire).toMatchObject({ origin: "scheduled", attemptCount: 1, runs: [{ outcome: "retry_wait" }] })
    await Session.setArchived({ sessionID: session.id, time: now })
    await EngineService.deleteSession(session.id, { projectID: session.projectID })
    now = fire.retryAt!
    await AutomationService.TestHooks.runDueWithSignal(new AbortController().signal)
    expect(AutomationService.listFireHistory(automation.id)).toMatchObject([{
      fireId: fire.fireId, attemptCount: 2, retryAt: null,
      runs: [{ id: fire.runs[0]!.id, outcome: "disposition", disposition: "target_deleted" }],
    }])
    expect(AutomationService.list().find(row => row.id === automation.id)).toMatchObject({ nextRun: null })
  } })
}, 90_000)

test("AE-07 ambient host search limits source matches and explicit roots and globs select runtime content", async () => {
  await using root = await memoryDirectory()
  const cwd = root.path
  const internal = ".opencorvus/.r/project/attachments"
  await fs.mkdir(path.join(cwd, internal), { recursive: true })
  for (const file of ["source.txt", internal + "/copy.txt", ".opencorvus-meta.json"]) {
    await fs.writeFile(path.join(cwd, file), "find-the-source\n")
  }
  const query = { cwd, pattern: "find-the-source", limit: 1 }
  const search = async (options: { path?: string; glob?: string[] }) =>
    (await Ripgrep.searchHost({ ...query, ...options })).map(match => path.basename(match.path.text))
  expect(await search({})).toEqual(["source.txt"])
  expect(await search({ glob: ["*.txt"] })).toEqual(["source.txt"])
  expect(await search({ path: internal })).toEqual(["copy.txt"])
  expect(await search({ glob: [internal + "/*.txt"] })).toEqual(["copy.txt"])
  const files: string[] = []
  for await (const file of Ripgrep.hostCandidates(query)) files.push(path.basename(file))
  expect(files).toEqual(["source.txt"])
}, 60_000)

test("AD-01 workspace confirmation follows live contents and project preflight protects every child", async () => {
  await using project = await memoryProject("tracked")
  const { clean, dirty, projectID } = await Instance.provide({ directory: project.path, fn: async () => {
    await ensureGitProjectMetadata(project.path)
    const projectID = Instance.project.id
    const create = () => Workspace.create({ id: Identifier.ascending("workspace"), projectID })
    const first = await create()
    const directory = first.config.directory
    await fs.writeFile(path.join(directory, "draft.txt"), "draft")
    const review = async (forceDirtyDigest?: string) => {
      try {
        await Workspace.remove({ id: first.id, projectID, forceDirtyDigest })
      } catch (error) {
        if (Worktree.WorktreeDirtyError.isInstance(error)) return error.data
        throw error
      }
      throw new Error("Dirty worktree requires a fresh review")
    }
    const refused = await runOutsideInstanceContext(() => Server.App().request("/experimental/workspace/" + first.id, {
      method: "DELETE", headers: { "x-opencorvus-directory": project.path },
    }))
    expect(refused.status).toBe(409)
    const prior = Worktree.WorktreeDirtyError.Schema.parse(await refused.json()).data
    expect(Project.samePath(prior.directory, directory)).toBe(true)
    expect(prior.dirtyPaths).toEqual(["draft.txt"])
    await fs.writeFile(path.join(directory, "draft.txt"), "updated")
    const current = await review(prior.dirtyDigest)
    expect(await fs.readFile(path.join(directory, "draft.txt"), "utf8")).toBe("updated")
    expect(await Workspace.remove({ id: first.id, projectID, forceDirtyDigest: current.dirtyDigest })).toEqual(first)
    const clean = await create()
    const dirty = await Worktree.create({ name: "review-changes" })
    await fs.writeFile(path.join(dirty.directory, ".opencorvus-test-project-identity"), "changed")
    await fs.writeFile(path.join(dirty.directory, "draft.txt"), "keep")
    return { clean, dirty, projectID }
  } })
  const remove = (target: string, forceDirtyWorktrees?: Record<string, string>) =>
    Server.App().request("/project/" + target, {
      method: "DELETE",
      headers: { "content-type": "application/json", "x-opencorvus-directory": project.path },
      body: JSON.stringify({ surface: "api", reason: "Review project child deletion", forceDirtyWorktrees }),
    })
  const blocked = await remove("current")
  const body = Worktree.WorktreeDirtyError.Schema.parse(await blocked.json())
  expect(blocked.status).toBe(409)
  expect(Project.samePath(body.data.directory, dirty.directory)).toBe(true)
  expect(body.data.dirtyPaths).toEqual([".opencorvus-test-project-identity", "draft.txt"])
  expect(Workspace.list(Project.get(projectID)!)).toEqual([clean])
  expect(await fs.readFile(path.join(clean.config.directory, ".opencorvus-test-project-identity"), "utf8")).toBe("tracked")
  expect(await fs.readFile(path.join(dirty.directory, "draft.txt"), "utf8")).toBe("keep")
  const confirmed = await remove(projectID, { [dirty.directory + path.sep + "."]: body.data.dirtyDigest })
  expect(await confirmed.json()).toMatchObject({ ok: true, status: "committed", projectID })
}, 240_000)

test("AF-01 unmerged Git entries require explicit confirmation of the reviewed revision and physical entry", async () => {
  await using root = await memoryProject()
  const directory = root.path
  await Instance.provideProjectIdentity({ directory, fn: async () => {
    const file = "conflict.txt"
    async function git(args: string[], text: string) {
      async function* input() { yield Buffer.from(text) }
      const result = await hostGit(args, { cwd: directory, timeoutProfile: "default", input: input() })
      expect(result.exitCode, result.stderr.toString()).toBe(0)
      return result.text().trim()
    }
    const records: string[] = []
    for (const [index, content] of ["base", "ours", "theirs"].entries()) {
      const oid = await git(["hash-object", "-w", "--stdin"], content + "\n")
      records.push(`100644 ${oid} ${index + 1}\t${file}\n`)
    }
    await git(["update-index", "--index-info"], records.join(""))
    await fs.writeFile(path.join(directory, file), "<<<<<<< ours\nours\n=======\ntheirs\n>>>>>>> theirs\n")
    const paths = [file]
    const refused = await runOutsideInstanceContext(() => Server.App().request("/vcs/stage", {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-directory": directory },
      body: JSON.stringify({ paths }),
    }))
    expect(refused.status).toBe(412)
    await expect(Vcs.stage({ paths })).rejects.toMatchObject({
      name: "VcsPrerequisiteError", data: { reason: "local_changes_conflict", blockingPaths: paths },
    })
    async function review() {
      const entry = (await Vcs.status()).find(item => item.path === file)!
      expect(entry.conflicted).toBe(true)
      return { path: file, expectedRevision: entry.revision, expectedEntryIdentity: entry.entryIdentity }
    }
    const stale = await review()
    await fs.writeFile(path.join(directory, file), "merged\n")
    await expect(Vcs.stage({ paths, resolveConflicts: true, expectedEntries: [stale] })).rejects.toMatchObject({
      name: "VcsReviewConflictError", data: { reason: "file_changed", target: file, expected: stale.expectedRevision },
    })
    const current = await review()
    expect(await Vcs.stage({ paths, resolveConflicts: true, expectedEntries: [current] }))
      .toMatchObject({ conflicts: 0, staged: 1 })
    expect(await git(["show", ":" + file], "")).toBe("merged")
  } })
}, 120_000)

test("AE-04 command template and quotation are durable and reach the streamed model request in order", async () => {
  await using project = await memoryProject()
  const model = { providerID: "local-command", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const template = "Discuss this selection."
      const quote = "> A line selected by the user."
      await Config.updateProjectPatch({ command: { discuss: { template, agent: "chat" } } })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review quote" })
      const messageID = Identifier.ascending("message")
      const app = new Hono().route("/session", SessionRoutes())
      app.onError(serverErrorResponse)
      const response = await app.request("/session/" + sessionID + "/command", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          command: "discuss", arguments: "", messageID, model: model.providerID + "/" + model.modelID,
          parts: [{ type: "text", text: quote }],
        }),
      })
      expect(response.status, await response.text()).toBe(200)
      const parts = [{ type: "text", text: template }, { type: "text", text: quote }]
      expect((await MessageStore.get({ sessionID, messageID })).parts).toMatchObject(parts)
      expect(provider.promptRequests()[0]!.body).toMatchObject({
        stream: true, model: model.modelID,
        messages: expect.arrayContaining([expect.objectContaining({ role: "user", content: parts })]),
      })
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)

test("AF-06 the shared 4000-character note limit governs storage and the HTTP validation response", async () => {
  expect(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH).toBe(4000)
  const content = "x".repeat(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH)
  expect(GlobalUserMemory.globalNoteContent.parse(content)).toBe(content)
  const app = GlobalMemoryRoutes()
  app.onError(serverErrorResponse)
  const response = await app.request("/user-memory/notes", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: content + "!" }),
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ error: [{ code: "too_big", path: ["content"] }] })
}, 30_000)
