import { afterEach, expect, spyOn, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import { type SessionMessageResponse } from "@opencorvus-ai/sdk"
import { Bus } from "@/bus"
import { AcpEvents } from "@/acp/agent-events"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionShell } from "@/session/shell-exec"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionPromptOwnerTable } from "@/session/session.sql"
import { SessionRewind } from "@/session/rewind"
import { Database, eq, sql } from "@/storage/db"
import { AttachmentStore } from "@/storage/attachment-store"
import { inspectDatabaseHealth, repairDatabase } from "@/storage/db-doctor"
import { EngineService } from "@/task-api"
import { EngineTaskTable } from "@/engine/engine.sql"
import { EngineInteraction } from "@/engine/interaction"
import { Server } from "@/server/server"
import { findInteractionByExternal, listProjectTasks, taskDeletedInTransaction } from "@/engine/store"
import { ensureMissionSession } from "@/mission/session"
import { closeMissionExecutionOperation } from "@/mission/execution-closure"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { AutomationService } from "@/scheduler/automation-service"
import { latestAutomationDefinitionInTransaction, projectAutomationFrontierInTransaction } from "@/scheduler/automation-projection"
import { currentAutomationFireFrontierInTransaction } from "@/scheduler/automation-fire-frontier"
import { Memory } from "@/memory"
import { Question } from "@/question"
import { PermissionAuthority } from "@/permission/authority"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { LspClient } from "@/lsp/client"
import { fileMutations } from "@/tool/file-mutations"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { references, attachments } from "@/cli/execution/attachments"
import { withTarget } from "@/cli/execution/target"
import { probeWebEmbedUrl } from "@/server/web-embed-probe"
import { requireWorkArtifactValidationAuthority } from "@/work-artifact/validation-authority"
import { spaceKeys } from "@/artifact-space/projection"
import { createTestDatabase, editTestDatabase } from "./fixture/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

afterEach(resetMemoryDatabase)

function projectTest(name: string, run: (dir: string) => Promise<void>) {
  test(name, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: () => run(project.path) })
  }, 90_000)
}

const model = { providerID: "test", modelID: "wave99" }
function user(sessionID: string) {
  return Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, author: "user", agent: "work", role: "user",
    model, time: { created: Date.now() },
  })
}
function mission(directory: string) {
  return ensureMissionSession({ defaultCwd: directory, productPillar: "work", missionID: "shared-mission", heldExpertSquadIDs: ["base"] })
}
function stop(targetSessionID: string) {
  return createExecutionCancellationOrigin({ actor: "user", source: "session.abort", surface: "session",
    targetSessionID, reason: "Stop this occurrence" })
}

projectTest("BM-01 Mission deletion retains the same-named Mission and task in the other directory", async dir => {
  const other = path.join(dir, "second")
  await fs.mkdir(other)
  const a = await mission(dir)
  const b = await mission(other)
  const ids: string[] = []
  for (const owner of [a, b]) {
    const root = await Session.create({ kind: "root", title: owner.id })
    const id = Identifier.ascending("task")
    ids.push(id)
    Database.immediateTransaction(db => db.insert(EngineTaskTable).values({
      id, project_id: a.projectID, session_id: root.id, title: "child", request: "work", priority: "normal",
      source: "mission", product_pillar: "work", time_created: Date.now(),
      metadata: { actor: "mission", mission: { id: owner.missionID, session_id: owner.id } },
    }).run())
  }
  await EngineService.deleteSession(a.id, { projectID: a.projectID, deleteTasks: true })
  expect(Database.use(db => taskDeletedInTransaction(db, ids[0]!))).toBe(true)
  expect(listProjectTasks(a.projectID).map(row => row.id)).toEqual([ids[1]!])
  expect((await Session.get(b.id)).directory).toBe(other)
})

function claim(session: Session.Info, missionInput = false) {
  const sessionID = session.id
  const { authority } = SessionPromptOwner.acquire({ sessionID, directory: session.directory, projectID: session.projectID })
  const input = { sessionID, requestID: "recover-input", directory: session.directory,
    sourceKind: missionInput ? "mission" as const : "user" as const, author: "user",
    parts: [{ type: "text" as const, text: "Recover me" }] }
  const accepted = SessionInbox.enqueue(input)
  const held = SessionInbox.claim({ sessionID, ownerGeneration: authority.generation, target: "next_turn" })
  expect(held?.claim.items.map(item => item.id)).toEqual([accepted.item.id])
  Database.immediateTransaction(db => db.update(SessionPromptOwnerTable).set({ owner_pid: 2147483646 })
    .where(eq(SessionPromptOwnerTable.session_id, sessionID)).run())
  return { accepted, input, authority }
}

projectTest("BI-02 Stop parks the exact dead generation, replay and explicit resume have distinct authority", async () => {
  const session = await Session.create({ kind: "assistant", title: "Stop" })
  const { input, accepted, authority } = claim(session)
  using observed = SessionPromptOwner.TestHooks.installOwnerObservation(() => "dead_or_reused")
  await SessionInboxRunner.abortSession({ session, origin: stop(session.id) })
  expect(SessionInboxRunner.enqueueAndWake(input)).toMatchObject({
    item: { id: accepted.item.id }, position: 0, view: { parked: true }, deduplicated: true,
  })
  expect(SessionPromptOwner.current(session.id)).toMatchObject({ inbox_closing: true, inbox_wake_seq: 0 })
  expect(SessionPromptOwner.pendingHandoff(session.id)).toBe(0)
  const resume = SessionInbox.requestResume(session.id)
  expect(SessionPromptOwner.pendingHandoff(session.id)).toBe(resume.view.revision)
  SessionPromptOwner.release(authority)
})

projectTest("BI-02 Mission abort retires the dead prompt wake alongside its claim", async dir => {
  const session = await mission(dir)
  const target = { sessionID: session.id, missionID: session.missionID }
  await openMissionThroughRealWake({ ...target, source: "mission.wake", requestID: "first" })
  const { input } = claim(session, true)
  await closeMissionExecutionOperation({ ...target, source: "mission.abort", requestID: "stop",
    provenance: { kind: "request", surface: "api", reason: "Stop Mission" } })
  expect(SessionInboxRunner.enqueueAndWake(input)).toMatchObject({ position: 0, view: { parked: true } })
  expect(SessionPromptOwner.pendingHandoff(session.id)).toBe(0)
})

projectTest("BI-03 duplicate intake restores a dead claim before projecting the position", async () => {
  const session = await Session.create({ kind: "assistant", title: "Recover" })
  const { input, authority, accepted } = claim(session)
  using observed = SessionPromptOwner.TestHooks.installOwnerObservation(() => "dead_or_reused")
  const replay = SessionInboxRunner.enqueueAndWake({ ...input, wakeup: false })
  expect(replay).toMatchObject({ position: 0, view: { nextTurn: [{ id: accepted.item.id }] } })
  expect(SessionPromptOwner.transferDeadOwnerWake(session.id)).toBe(accepted.view.revision)
  SessionPromptOwner.release(authority)
})

projectTest("BM-02 targeted preparation cancellation preserves a different executing occurrence", async () => {
  const session = await Session.create({ kind: "assistant", title: "Targeted" })
  const active = await user(session.id)
  const owner = SessionPromptState.start(session.id, session.directory)!
  try {
    SessionPromptState.beginExecutionOccurrence(session.id, active.id, owner)
    await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: owner })
    const prepared = Identifier.ascending("message")
    const withdrawn = new AbortController()
    using pending = SessionInboxRunner.preparing(session, reason => withdrawn.abort(reason), prepared)
    await SessionInboxRunner.abortSession({ session, expectedInputMessageID: prepared, origin: stop(session.id) })
    expect(withdrawn.signal.reason).toMatchObject({ source: "dispatch_preparation" })
    owner.throwIfAborted()
    await SessionStatus.set(session.id, { type: "terminal", reason: "completed" }, { promptGenerationOwner: owner })
    expect(SessionStatus.getExecution(session.id, active.id)).toEqual({ type: "terminal", reason: "completed" })
  } finally {
    await SessionPromptState.finish(session.id, owner, session.directory)
  }
})

projectTest("BM-02 the harness interrupts only the admitted input and keeps queued work", async () => {
  const session = await Session.create({ kind: "assistant", title: "Scoped Stop" })
  const active = await user(session.id)
  const owner = SessionPromptState.start(session.id, session.directory)!
  try {
    SessionPromptState.beginExecutionOccurrence(session.id, active.id, owner)
    await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: owner })
    const port = SessionHarnessDriver.open(session.id)
    const queue = SessionInbox.enqueue({ sessionID: session.id, parts: [{ type: "text", text: "later" }] }, { wakeup: false })
    const missed = await port.submit({ type: "interrupt", expectedInputMessageID: Identifier.ascending("message") })
    expect(missed.detail).toMatchObject({ interrupted: false, aborted: false })
    owner.addEventListener("abort", () => void SessionPromptState.finish(session.id, owner, session.directory), { once: true })
    const hit = await port.submit({ type: "interrupt", expectedInputMessageID: active.id, clearInbox: true })
    expect(hit.detail).toMatchObject({ interrupted: true, aborted: true })
    expect(SessionStatus.getExecution(session.id, active.id)).toMatchObject({ type: "terminal", reason: "aborted" })
    expect(SessionInbox.view(session.id).nextTurn.map(entry => entry.id)).toEqual([queue.item.id])
  } finally {
    await SessionPromptState.finish(session.id, owner, session.directory)
  }
})

test("BM-03 revoked convergence gives a later activation its own cancellation reason", async () => {
  const controller = new AbortController()
  const reserve = () => RuntimeExecutionSettlement.reserve("task_control_activation", "task-control:task:activation")
  const earlier = reserve()
  const wait = RuntimeExecutionSettlement.cancelAndWaitTaskActivations({
    taskID: "task", reason: "old", signal: controller.signal, inactivityTimeoutMilliseconds: 5000,
  })
  controller.abort(new Error("lost"))
  await expect(wait).rejects.toThrow("lost")
  const later = reserve()
  earlier.settle()
  await Bun.sleep(5)
  later.cancel("new")
  later.settle()
  expect([earlier.signal.reason, later.signal.reason]).toEqual(["old", "new"])
})

projectTest("BI-07 a deleted sole target retires the scheduled frontier", async () => {
  const session = await Session.create({ kind: "root", title: "Target" })
  const start = new Date(Date.now() + 10000).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")
  const job = await AutomationService.create({ name: "Retire", target: { scope: "session", sessionId: session.id },
    recurrence: `DTSTART:${start}\nRRULE:FREQ=DAILY`, prompt: "Report" })
  expect(Database.readSnapshot(db => currentAutomationFireFrontierInTransaction(db, job.id)))
    .toMatchObject({ definition_id: job.id, available_at: job.nextRun })
  await EngineService.deleteSession(session.id, { projectID: session.projectID })
  using now = spyOn(Date, "now").mockReturnValue(job.nextRun! + 10)
  await AutomationService.runDueNow()
  expect(AutomationService.listRuns(job.id)).toMatchObject([{ outcome: "disposition", disposition: "target_deleted" }])
  Database.readSnapshot(db => {
    const row = latestAutomationDefinitionInTransaction(db, job.id)!
    const projected = projectAutomationFrontierInTransaction(db, row)
    expect({
      frontier: currentAutomationFireFrontierInTransaction(db, job.id),
      nextRun: projected.next_run,
      scheduledDueAt: projected.scheduled_due_at,
    }).toStrictEqual({ frontier: undefined, nextRun: null, scheduledDueAt: null })
  })
})

test("BM-04 mentions and explicit attachments use the selected target", async () => {
  await using project = await memoryProject()
  const dir = path.join(project.path, "other")
  await fs.mkdir(dir)
  await fs.writeFile(path.join(project.path, "item.txt"), "A")
  await fs.writeFile(path.join(dir, "item.txt"), "B")
  await withTarget({ dir: project.path }, async initial => {
    const target = initial.at(dir)
    const files = [...await references(target, "@item.txt"), ...await attachments(target, ["item.txt"], [], AbortSignal.timeout(3000))]
    expect(await Promise.all(files.map(file => fs.readFile(new URL(file.url), "utf8")))).toEqual(["B", "B"])
  })
}, 60_000)

projectTest("BM-05/06 and BP-03 validate the bundle and recover metadata without replacing shared bytes", async () => {
  const info = await Session.create({ kind: "assistant", title: "Snapshot" })
  const bytes = Buffer.from("Portable evidence")
  const { reference, name } = AttachmentStore.describe(info.projectID, bytes, "text/plain", "original.txt")
  const file = AttachmentStore.resolveAbsolute(info.projectID, name)!
  const input = await user(info.id)
  const part = { id: Identifier.ascending("part"), type: "file" as const, sessionID: info.id, messageID: input.id,
    url: reference.url, filename: reference.filename, mime: reference.mime }
  const bundle = { ...reference, base64: bytes.toString("base64") }
  const snapshot = { info, messages: [{ info: input, parts: [part] }], attachments: [bundle] }
  await expect(Session.importSnapshot({ ...snapshot, attachments: [{ ...bundle, mime: "image/png" }] }))
    .rejects.toMatchObject({ name: "SessionSnapshotAttachmentError" })
  await expect(Session.importSnapshot({ ...snapshot, info: { ...info, slug: "different" } })).rejects.toThrow("persisted identity")
  await expect(fs.readFile(file)).rejects.toMatchObject({ code: "ENOENT" })
  await AttachmentStore.write(info.projectID, bytes, reference.mime, reference.filename)
  const original = await fs.stat(file, { bigint: true })
  await fs.writeFile(file + ".metadata.json", "{")
  {
    using fault = spyOn(fs, "open").mockRejectedValueOnce(new Error("Staging failed"))
    await expect(AttachmentStore.write(info.projectID, bytes, reference.mime, reference.filename)).rejects.toThrow("Staging failed")
    expect(await fs.readFile(file)).toEqual(bytes)
  }
  await AttachmentStore.write(info.projectID, bytes, reference.mime, reference.filename)
  expect((await fs.stat(file, { bigint: true })).ino).toBe(original.ino)
  expect((await AttachmentStore.readVerifiedReference({ projectID: info.projectID, url: reference.url })).bytes).toEqual(bytes)
})

projectTest("BM-07 shell asks before admitting a supervised child", async () => {
  await Config.updateProjectPatch({ permission_mode: "ask", permission_rules: { ask: ["Bash"] } })
  const session = await Session.create({ kind: "assistant", title: "Ask" })
  const off = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) =>
    PermissionAuthority.reply({ requestID: properties.id, decision: "allow_once", actorID: "operator", autoReply: false }).then(() => undefined))
  try {
    const result = await SessionShell.shell({ sessionID: session.id, model, agent: "chat", command: "echo approved" })
    expect(result.parts[0]).toMatchObject({ state: { status: "completed", metadata: { exit: 0 } } })
    expect((await PermissionAuthority.history()).find(row => row.event_type === "allowed_once")).toMatchObject({ actor_id: "operator" })
  } finally { off() }
})

projectTest("BM-08/09 publication mode and a single eviction boundary survive preview", async dir => {
  const session = await Session.create({ kind: "assistant", title: "Checkpoint" })
  const first = await user(session.id)
  const second = await user(session.id)
  const sessionID = session.id
  const messageID = second.id
  const changes = fileMutations(fs, { sessionID, messageID, abort: AbortSignal.timeout(5000) })
  const file = path.join(dir, "original.txt")
  const bytes = Buffer.from("saved")
  await changes.create(file, bytes)
  const mode = (await fs.stat(file)).mode
  if (process.platform !== "win32") await fs.chmod(file, 0o600)
  expect(changes.publicationMode(file)).toBe(mode)
  for (let i = 0; i < 101; i++) await FileCheckpoints.record({
    sessionID, messageID, tool: "write", files: [{ existedBefore: false, filePath: path.join(dir, i + ".txt"), afterBytes: bytes, afterMode: mode }],
  })
  expect(await SessionRewind.preview(sessionID, first.id)).toMatchObject({ completeness: "partial", evictedCount: 1, checkpointCount: 100 })
  expect(await FileCheckpoints.eviction(sessionID)).toMatchObject({ lastEvictedMessageID: messageID })
})

projectTest("BM-10 operator reply at deadline publishes the canonical expiry", async () => {
  const session = await Session.create({ kind: "root", title: "Question" })
  Database.immediateTransaction(db => db.insert(EngineTaskTable).values({
    id: Identifier.ascending("task"), project_id: session.projectID, session_id: session.id, title: "Decision",
    request: "Choose", priority: "normal", source: "test", product_pillar: "work", time_created: Date.now(), metadata: {},
  }).run())
  EngineInteraction.subscribe()
  const requestID = Identifier.ascending("question")
  const clock = Date.now
  const deadline = clock() + 10000
  const waiting = Question.ask({ sessionID: session.id, requestID, questions: [{ header: "Decision", question: "Choose", options: [] }],
    expiry: { origin: "deadline", timeExpires: deadline, timeoutMs: 10000 } }).catch(error => error)
  const timeout = AbortSignal.timeout(5000)
  while (!(await Question.list()).some(item => item.id === requestID)) {
    timeout.throwIfAborted()
    await Bun.sleep(5)
  }
  // Join the original Asked delivery, including its lease receipt. The
  // interaction row by itself only establishes that the subscriber ran.
  const facts = Question.publicationFacts({ projectID: session.projectID, sessionID: session.id, requestID })
  await Bus.publishOwnedExact(Question.Event.Asked, facts.request, facts.askedOccurrenceID).retry()
  const interaction = findInteractionByExternal(requestID)!
  const advance = deadline - clock()
  using now = spyOn(Date, "now").mockImplementation(() => clock() + advance)
  await Promise.all([
    expect(Question.reply({ requestID, answers: [["yes"]] })).rejects.toMatchObject({ data: { reason: "expired" } }),
    expect(EngineService.rejectInteraction(interaction.id, { autoReply: false })).rejects.toMatchObject({ data: { reason: "expired" } }),
  ])
  expect(findInteractionByExternal(requestID)).toMatchObject({
    status: "expired", response: { origin: "deadline", time_expires: deadline },
  })
  await expect(Question.reject(requestID)).rejects.toMatchObject({ data: { reason: "expired" } })
  expect(await waiting).toMatchObject({ name: "QuestionExpiredError", timeExpires: deadline })
  expect(Question.publicationFacts({ projectID: session.projectID, sessionID: session.id, requestID }).terminal?.type).toBe("question.expired")
})

projectTest("BM-11 Markdown preserves blank lines, paragraph boundaries and trailing separators", async () => {
  const projectId = Instance.project.id
  const content = "\n\n## First\n" + "中文 passage ".repeat(500) + "\n\n\n\n## Second\r\nverifiable\r\n\r\n"
  const file = Memory.writeFile({ projectId, title: "Portable", source: "user", kind: "fact", content })
  expect(Memory.readFileInProject({ projectId, fileId: file.id })?.content).toBe(content)
  for (const resultUnit of ["chunk", "file"] as const)
    expect(Memory.search({ projectId, query: "verifiable", minScore: 0.01, limit: 1, resultUnit })[0]?.content).toContain("verifiable")
})

projectTest("BM-12 eligible results survive a low-scoring exact technical match at limit one", async () => {
  const projectId = Instance.project.id
  const exact = Memory.writeFile({ projectId, title: "Low", source: "user", kind: "episode",
    importance: 0, confidence: 0, content: "alpha.beta" })
  const folded = Memory.writeFile({ projectId, title: "High", source: "user", kind: "profile",
    importance: 100, confidence: 100, content: "alpha beta" })
  for (const resultUnit of ["chunk", "file"] as const) {
    const query = { projectId, query: "alpha.beta", resultUnit, limit: 1 }
    expect(Memory.search({ ...query, minScore: 0 })[0]?.fileId).toBe(exact.id)
    expect(Memory.search({ ...query, minScore: 0.15 })[0]?.fileId).toBe(folded.id)
  }
})

test("BP-01 pending archive prevents opening a fresh database family", async () => {
  await resetMemoryDatabase()
  const receipt = path.join(path.dirname(Database.Path()), "recovery-backups", "pending.json")
  await fs.mkdir(path.dirname(receipt), { recursive: true })
  await fs.writeFile(receipt, "{}", { flag: "wx" })
  try {
    try { Database.Client(); throw new Error("Expected archive admission error") }
    catch (error) { expect(error).toMatchObject({ data: { code: "DATABASE_ARCHIVE_PENDING" } }) }
  } finally { await fs.unlink(receipt) }
})

test("BP-02 repair preserves authoritative corruption diagnostics", async () => {
  await createTestDatabase()
  editTestDatabase(db => db.exec(`PRAGMA foreign_keys=OFF;
    INSERT INTO rsi_budget_reservation(call_id,op_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
    VALUES('orphan','missing','step',1,'2026-12-25',1,'{}','held',1,1)`))
  expect(inspectDatabaseHealth().status).toBe("integrity_error")
  expect(() => repairDatabase({ rebuildFts: true })).toThrow("Foreign-key integrity failed")
})

test("BM-13 and BP-07/08 doctor repairs stale duplicate content across signed SQLite identities", async () => {
  await createTestDatabase()
  editTestDatabase(db => db.exec(`
    INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
      VALUES ('p','/project',1,1,'[]','5e570747-cdb9-4b3a-8c07-c5ac6089bf42');
    INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
      VALUES ('s','p','chat','/project','Signed','1','assistant',1,1);
    INSERT INTO message(id,session_id,time_created,time_updated,data)
      VALUES ('u','s',2,2,'{"role":"user","author":"user","time":{"created":2}}');
    INSERT INTO part(rowid,id,message_id,time_created,time_updated,data)
      SELECT value, CAST(value AS TEXT),'u',2,2,'{"type":"text","text":"signedterm"}'
      FROM json_each('[-9223372036854775808,-5,0,9223372036854775807]');
    INSERT INTO memory_file(id,project_id,title,source,kind,time_created,time_updated) VALUES ('f','p','Title','user','fact',1,1);
    INSERT INTO memory_chunk(id,file_id,project_id,content,token_count,time_created,time_updated)
      VALUES ('c','f','p','originaltext',1,1,1);
    INSERT INTO memory_fts(content,chunk_id,project_id,title) VALUES ('old','c','p','Title'),('older','c','p','Stale');
    INSERT INTO conversation_user_fts(rowid,content,part_id,message_id) VALUES(0,'stale','0','u'),(3,'duplicate','0','u');
  `))
  const drift = inspectDatabaseHealth()
  expect(drift.reconcilableDrift).toContain("memory_fts duplicate identity")
  expect(drift.reconcilableDrift).toContain("memory_fts stale indexed content")
  expect(repairDatabase().receipt.rebuiltDerivedIndexes).toEqual(["memory_fts", "conversation_user_fts"])
  expect(Database.allFinalized("SELECT chunk_id FROM memory_fts WHERE memory_fts MATCH 'originaltext'")).toEqual([{ chunk_id: "c" }])
  expect(Database.allFinalized("SELECT count(*) AS n FROM conversation_user_fts WHERE conversation_user_fts MATCH 'signedterm'")).toEqual([{ n: 4 }])
  expect(Database.use(db => [...spaceKeys(db, sql`SELECT rowid key,id FROM part`)])).toEqual(["-9223372036854775808", "-5", "0", "9223372036854775807"])
})

test("BM-14: LspClient receives unversioned textDocument/publishDiagnostics on didOpen and didChange", async () => {
  await using project = await memoryProject()
  const peer = String.raw`
let buffer = Buffer.alloc(0)
function send(msg) {
  const body = JSON.stringify(msg)
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body)
}
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const start = buffer.indexOf("\r\n\r\n")
    if (start < 0) return
    const end = start + 4 + Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, start).toString())[1])
    if (buffer.length < end) return
    const { id, method, params } = JSON.parse(buffer.subarray(start + 4, end).toString())
    buffer = buffer.subarray(end)
    if (method === "exit") process.exit(0)
    if (id !== undefined) { send({ jsonrpc: "2.0", id, result: {} }); continue }
    if (method === "textDocument/didOpen" || method === "textDocument/didChange") {
      const uri = params.textDocument.uri
      const text = method === "textDocument/didOpen" ? params.textDocument.text : params.contentChanges[0].text
      const diagnostics = text.includes("ERR")
        ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 1, code: 2322, source: "ts", message: "Unversioned diagnostic" }]
        : []
      send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics } })
    }
  }
})
`
  const client = new LspClient({ id: "unversioned-ts", command: [process.execPath, "-e", peer], cwd: project.path })
  try {
    const file = path.join(project.path, "probe.ts")
    await client.ready()
    const first = await client.documentDiagnostics(file, "const ERR = 1\n", false, 3_000)
    expect(first.status).toBe("unversioned")
    expect(first.diagnostics).toMatchObject([{ code: 2322, message: "Unversioned diagnostic" }])

    const second = await client.documentDiagnostics(file, "const OK = 1\n", false, 3_000)
    expect(second).toMatchObject({ status: "unversioned", version: undefined, diagnostics: [] })
  } finally {
    await client.dispose()
  }
}, 30_000)


test("BM-15 decoded resource chunks preserve Message author and wake provenance", async () => {
  class Replay extends AcpEvents {
    replay(message: SessionMessageResponse) { return this.processMessage(message, process.cwd()) }
  }
  const updates: unknown[] = []
  const replay = Object.create(Replay.prototype) as Replay
  Object.assign(replay, { connection: { async sessionUpdate(value: unknown) { updates.push(value) } } })
  await replay.replay({
    info: { id: "msg_content", sessionID: "ses_content", role: "user", author: "operator", extra: { wake_reason: "manual" } },
    parts: [{ type: "file", filename: "data.txt", mime: "text/plain", url: "data:text/plain;base64,SGk=" }],
  } as unknown as SessionMessageResponse)
  expect(updates).toMatchObject([{ update: { content: { type: "resource", resource: { text: "Hi" } },
    _meta: { opencorvus: { author: "operator", wakeReason: "manual" } } } }])
})

projectTest("BM-16 public search preserves the named runtime query error", async dir => {
  const response = await Server.App().request("/find?pattern=%5B", { headers: { "x-opencorvus-directory": dir } })
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ name: "RipgrepInvalidQueryError", data: { kind: "regex" } })
})

test("BM-17 a blocked first lookup is interruptible", async () => {
  const controller = new AbortController()
  const work = probeWebEmbedUrl({ url: "https://example.org", signal: controller.signal, lookup: async () => new Promise(() => {}) })
  controller.abort(new Error("lookup stopped"))
  await expect(work).rejects.toThrow("lookup stopped")
})

test("BM-17 redirect resolution inherits the original cancellation signal", async () => {
  const controller = new AbortController()
  const resolving = Promise.withResolvers<void>()
  const pending = probeWebEmbedUrl({
    url: "https://example.org", signal: controller.signal,
    fetchImpl: Object.assign(async () => Response.redirect("https://example.net", 302), { preconnect: fetch.preconnect }),
    lookup: async hostname => {
      if (hostname === "example.org") return [{ address: "8.8.8.8" }]
      resolving.resolve()
      return new Promise(() => {})
    },
  })
  await resolving.promise
  controller.abort(new Error("redirect stopped"))
  await expect(pending).rejects.toThrow("redirect stopped")
})

projectTest("BM-18 authoritative truncation failure preserves the storage error", async dir => {
  const { id: sessionID } = await Session.create({ kind: "assistant", title: "Evidence" })
  const input = await user(sessionID)
  const messageID = Identifier.ascending("message")
  const created = Date.now()
  await Session.updateMessage({ id: messageID, sessionID, role: "assistant", author: "work", parentID: input.id,
    agent: "work", ...model, cost: 0, path: { cwd: dir, root: dir },
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created } })
  const outputPath = path.join(dir, "missing-output.json")
  await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID, type: "tool", callID: "validate",
    tool: "work_artifact_validate", state: { status: "completed", input: {}, title: "Validate", output: "truncated",
      time: { start: created, end: created + 1 }, metadata: { truncated: true, outputPath } } })
  await expect(requireWorkArtifactValidationAuthority({ sessionID, receiptUrl: "receipt", receiptSha: "a".repeat(64) }))
    .rejects.toMatchObject({ code: "ENOENT", path: outputPath })
})

projectTest("BP-12/13 model headers own cache identity and model options precede the connectivity budget", async () => {
  const config = Config.Info.parse({ enabled_providers: ["kilo"], provider: { kilo: {
    name: "Cache", npm: "@ai-sdk/openai-compatible", api: "https://example.invalid/v1", options: { apiKey: "fixture" },
    models: { left: { options: { temperature: 0.25 } } },
  } } })
  const base = await Provider.getModel("kilo", "left", { config })
  const bind = (value: string) => Provider.getLanguage({ ...base, headers: { "x-project": value } }, { config })
  const a = await bind("a")
  const b = await bind("b")
  expect(new Set([a, b, await bind("a")]).size).toBe(2)
  const options = ProviderTransform.modelOptions({ model: base, sessionID: "check" })
  expect(ProviderTransform.sdkOutputBudget(base, 64, options)).toMatchObject({ maxOutputTokens: 64, options: { temperature: 0.25 } })
})
