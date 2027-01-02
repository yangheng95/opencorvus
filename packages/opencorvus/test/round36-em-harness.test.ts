import { afterEach, beforeAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { ProjectMemory } from "@/memory/project-memory"
import { SessionRolloutMemory, serializeTieredSessionRollout } from "@/memory/rollout-summary"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { buildContextComposition } from "@/session/context-composition"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { claimAndAdmitSessionInbox } from "@/session/inbox-admission"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { Message } from "@/session/message"
import { SessionPrompt } from "@/session/prompt"
import { MessageTable } from "@/session/session.sql"
import { metadataPath } from "@/storage/attachment-metadata"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database } from "@/storage/db"
import { withTimeout } from "@/util/await-with-timeout"
import { missionOwner } from "./fixture/continuous-goal-owner"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { copyFixtureGit } from "./fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation, request } from "./fixture/openapi"
import { holdPromptOwner } from "./fixture/session-prompt-owner"

const model = { providerID: "em-local", modelID: "session-prompt-owner-model" }
const enqueue = "session.inbox.enqueue"
let doc: Awaited<ReturnType<typeof Server.openapi>>

beforeAll(async () => {
  const response = await Server.App().request("/doc")
  expect(response.status).toBe(200)
  doc = await response.json()
}, 90_000)

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
}, 60_000)

async function postInbox(session: Session.Info, body: object, headers: Record<string, string> = {}) {
  const response = await Server.App().request(`/session/${session.id}/inbox`, {
    method: "POST",
    headers: { "x-opencorvus-directory": session.directory, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

function file({ url, mime }: AttachmentStore.Reference) {
  return { type: "file" as const, url, mime }
}

function blob(reference: AttachmentStore.Reference) {
  const { projectID, name } = AttachmentStore.nameFromUrl(reference.url)!
  return AttachmentStore.resolveAbsolute(projectID, name)!
}

test("EM-01 both inbox lanes verify stored originals for assistant and Mission before accepting the request", async () => {
  await using local = await memoryDirectory()
  await using other = await memoryDirectory()
  await copyFixtureGit(local.path, "unborn")
  await copyFixtureGit(other.path, "unborn")
  const foreign = await Instance.provide({ directory: other.path, fn: async () => {
    const projectID = Instance.project.id
    return { projectID, ref: await AttachmentStore.write(projectID, Buffer.from("private"), "text/plain", "other.txt") }
  } })
  const { chat, mission, original, missing } = await Instance.provide({ directory: local.path, fn: async () => {
    const projectID = Instance.project.id
    return {
      chat: await Session.create({ kind: "assistant" }),
      mission: (await missionOwner()).session,
      original: await AttachmentStore.write(projectID, Buffer.from("sample"), "text/plain", "sample.txt"),
      missing: AttachmentStore.describe(projectID, Buffer.from("missing"), "text/plain", "missing.txt").reference,
    }
  } })
  const invalid = [
    { part: file(foreign.ref), status: 403, name: "AttachmentProjectBoundaryError",
      data: { actualProjectID: foreign.projectID, expectedProjectID: chat.projectID, url: foreign.ref.url } },
    { part: file(missing), status: 404, name: "NotFoundError", data: { message: `Attachment not found: ${missing.url}` } },
    { part: { ...file(original), mime: "text/csv" }, status: 409, name: "AttachmentMediaTypeConflictError",
      data: { url: original.url, requestedMime: "text/csv", publishedMime: original.mime } },
  ]
  for (const session of [chat, mission]) {
    for (const lane of ["next_turn", "next_step"]) {
      const input = { lane, wakeup: false }
      const headers = { "Idempotency-Key": lane }
      for (const { part, status, name, data } of invalid) {
        const result = await postInbox(session, { ...input, parts: [file(original), part] }, headers)
        expect(result).toMatchObject({ status, body: { name, data } })
        conforms(doc, enqueue, result)
      }
      const valid = await postInbox(session, { ...input, parts: [file(original)] }, headers)
      expect(valid).toMatchObject({ status: 200, body: {
        accepted: true, deduplicated: false, position: 0, item: { lane, requestID: lane, parts: [file(original)] },
        view: { revision: lane === "next_turn" ? 1 : 2 },
      } })
    }
  }
  await fs.unlink(blob(original))
  for (const session of [chat, mission]) {
    const replay = await postInbox(session, { lane: "next_turn", wakeup: false, parts: [file(original)] },
      { "Idempotency-Key": "next_turn" })
    expect(replay).toMatchObject({ status: 200, body: {
      deduplicated: true, item: { id: SessionInbox.requestOccurrence(session.id, "next_turn")!.itemID },
    } })
  }
}, 90_000)

test("EM-05 the published header identities replay one receipt across database reopen and enforce body agreement", async () => {
  const names = ["x-opencorvus-request-id", "Idempotency-Key", "X-Request-Id"]
  expect(operation(doc, enqueue).value.parameters).toEqual(expect.arrayContaining(names.map(name =>
    expect.objectContaining({ name, in: "header", required: false, schema: expect.objectContaining({ maxLength: 200 }) }))))
  await using project = await memoryDirectory()
  const chat = await Instance.provide({ directory: project.path, fn: () => Session.create({ kind: "assistant" }) })
  const input = { wakeup: false, parts: [{ type: "text", text: "Check the report." }] }
  const requestID = "report"
  const accepted = await postInbox(chat, input, { "Idempotency-Key": requestID })
  expect(accepted).toMatchObject({ status: 200, body: { accepted: true, deduplicated: false, item: { requestID } } })
  conforms(doc, enqueue, accepted)
  await Database.awaitEffectIdle(30_000)
  Database.close()
  for (const name of names) {
    const replay = await postInbox(chat, { ...input, requestID }, { [name]: requestID })
    expect(replay).toEqual({ status: 200, body: { ...accepted.body, deduplicated: true } })
  }
  const mismatch = await postInbox(chat, { ...input, requestID }, { "Idempotency-Key": "other" })
  expect(mismatch).toMatchObject({ status: 400, body: {
    data: { message: "Conflicting Idempotency-Key header and requestID body values" },
  } })
  conforms(doc, enqueue, mismatch)
  const drift = await postInbox(chat, { ...input, lane: "next_step" }, { "X-Request-Id": requestID })
  expect(drift).toMatchObject({ status: 409, body: {
    name: "SessionInboxRequestConflictError", data: { sessionID: chat.id, requestID },
  } })
  conforms(doc, enqueue, drift)
}, 60_000)

test("EM-01/02 queued prompts settle their own changed attachment, a blocked follower, cancellation and retry", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const provider = startControlledStreamingProvider()
  let sessionID = ""
  try {
    await writeControlledProject(directory, model, provider.apiURL)
    const session = await Instance.provide({ directory, fn: () =>
      Session.create({ kind: "assistant", title: "Queued attachment review" }) })
    sessionID = session.id
    const route = `/session/${sessionID}/message`
    const original = await AttachmentStore.write(session.projectID, Buffer.from("report"), "text/plain", "report.txt")
    const path = metadataPath(blob(original))
    const parked = await postInbox(session, {
      wakeup: false, model, requestID: "opening", parts: [{ type: "text", text: "Read the introduction." }],
    })
    expect(parked).toMatchObject({ status: 200, body: { position: 0, view: { parked: true } } })
    const messageID = Identifier.ascending("message")
    const next = { messageID, model, parts: [file(original)] }
    const invalid = await withTimeout(request(directory, "POST", route, {
      ...next, parts: [{ ...file(original), mime: "text/csv" }],
    }), 15_000, "queued attachment preflight")
    expect(invalid).toMatchObject({ status: 409, body: {
      name: "AttachmentMediaTypeConflictError", data: { url: original.url, requestedMime: "text/csv", publishedMime: original.mime },
    } })
    const pending = request(directory, "POST", route, next)
    const waitFor = async (ready: () => boolean | Promise<boolean>) => {
      const timeout = AbortSignal.timeout(45_000)
      while (!(await ready())) {
        timeout.throwIfAborted()
        await Bun.sleep(15)
      }
    }
    await waitFor(() => provider.promptRequests().length === 1)
    const itemID = SessionInbox.requestOccurrence(sessionID, messageID)!.itemID
    const follower = { messageID: Identifier.ascending("message"), model, parts: [{ type: "text", text: "Review next." }] }
    const waiting = request(directory, "POST", route, follower)
    await waitFor(() => !!SessionInbox.requestOccurrence(sessionID, follower.messageID))
    const followerID = SessionInbox.requestOccurrence(sessionID, follower.messageID)!.itemID
    // The first streamed reply holds the turn until both later submissions are durable.
    await fs.writeFile(path, JSON.stringify({ ...original, mime: "text/csv" }))
    provider.promptRequests()[0]!.release()
    const [failed, blocked] = await withTimeout(Promise.all([pending, waiting]), 15_000, "returned claim settlement")
    expect(failed).toEqual({ status: 409, body: { name: "AttachmentMediaTypeConflictError", data: {
      url: original.url, requestedMime: original.mime, publishedMime: "text/csv",
      message: `Attachment ${original.url} is already published as text/csv; requested text/plain.`,
    } } })
    expect(blocked).toMatchObject({ status: 409, body: { name: "PublicSessionExecutionBusyError", data: {
      sessionID, messageID: follower.messageID, message: expect.stringContaining(itemID),
    } } })
    await SessionInboxRunner.waitForDrainForTest(sessionID)
    expect(SessionInbox.view(sessionID).nextTurn.map(item => item.id)).toEqual([itemID, followerID])
    await Database.awaitEffectIdle(30_000)
    Database.close()
    expect(await withTimeout(request(directory, "POST", route, next), 10_000, "durable failure")).toEqual(failed)
    expect(await request(directory, "DELETE", `/session/${sessionID}/inbox/${followerID}`))
      .toMatchObject({ status: 200, body: { accepted: true, view: { nextTurn: [{ id: itemID }] } } })
    expect(await request(directory, "POST", route, follower)).toMatchObject({ status: 409, body: {
      name: "PublicSessionPromptIdentityConflictError", data: { sessionID, messageID: follower.messageID },
    } })
    await fs.writeFile(path, JSON.stringify(original))
    expect(await request(directory, "POST", `/session/${sessionID}/inbox/resume`, {}))
      .toMatchObject({ status: 200, body: { resumed: true } })
    await waitFor(() => provider.promptRequests().length === 2)
    expect(SessionInbox.requestOccurrence(sessionID, messageID)).toMatchObject({ itemID, disposition: "admitted" })
    provider.promptRequests()[1]!.release()
    await waitFor(async () => (await Session.messages({ sessionID })).some(({ info }) =>
      info.role === "assistant" && info.parentID === messageID && info.finish === "stop"))
    const replay = await request(directory, "POST", route, next)
    expect(replay).toMatchObject({ status: 200, body: { info: { parentID: messageID, finish: "stop" } } })
    expect((await Session.messages({ sessionID })).map(row => row.info)).toMatchObject([
      { role: "user", extra: { sessionInboxItemID: parked.body.item.id } }, { role: "assistant", finish: "stop" },
      { role: "user", id: messageID, extra: { sessionInboxItemID: itemID } }, { role: "assistant", id: replay.body.info.id },
    ])
  } finally {
    for (const entry of provider.requests) entry.release()
    if (sessionID) {
      await SessionPrompt.release(sessionID, directory)
      if (SessionInbox.hasPending(sessionID)) {
        const { revision } = SessionInbox.view(sessionID)
        await request(directory, "DELETE", `/session/${sessionID}/inbox?expectedRevision=${revision}`)
      }
    }
    await provider.server.stop(true)
  }
}, 120_000)

test("EM-02 a returned steering batch identifies the missing original and a new claim takes precedence", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  await writeControlledProject(directory, model, "http://127.0.0.1:9/v1")
  await Instance.provide({ directory, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Batch steering" })
    const sessionID = session.id
    const port = SessionHarnessDriver.open(sessionID)
    const bytes = Buffer.from("notes")
    const original = await AttachmentStore.write(session.projectID, bytes, "text/plain", "notes.txt")
    const first = await port.submit({ type: "steer", requestID: "first", text: "Check the notes.", model })
    const second = await port.submit({ type: "steer", requestID: "second", parts: [file(original)], model })
    await fs.unlink(blob(original))
    const missing = { name: "NotFoundError", data: { message: `Attachment not found: ${original.url}` } }
    await expect(port.submit({
      type: "user_turn", wait: false, submissionID: "new", parts: [file(original)], model,
    })).rejects.toMatchObject(missing)
    using owner = holdPromptOwner(sessionID)
    const admit = (target: SessionInbox.Lane) => claimAndAdmitSessionInbox({
      session, target, ownerGeneration: owner.generation, abort: new AbortController().signal,
    })
    await expect(admit("next_step")).rejects.toMatchObject(missing)
    expect(SessionInbox.state(sessionID).nextTurn.map(item => item.id)).toEqual([first.detail!.itemID, second.detail!.itemID])
    for (const requestID of ["first", "second"]) {
      expect(SessionInbox.requestOccurrence(sessionID, requestID)).toMatchObject({
        disposition: "pending", admissionFailure: { itemID: second.detail!.itemID, ...missing },
      })
    }
    await AttachmentStore.write(session.projectID, bytes, original.mime, original.filename)
    for (const requestID of ["first", "second"]) {
      const retry = admit("next_turn")
      expect(SessionInbox.requestOccurrence(sessionID, requestID)).toMatchObject({ disposition: "claimed" })
      expect(await retry).toBe(true)
      expect(SessionInbox.requestOccurrence(sessionID, requestID)).toMatchObject({ disposition: "admitted" })
    }
  } })
}, 60_000)

test("EM-04 memory backfills past rejected compactions and ranks the original delivery across the scan boundary", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(directory, model, provider.apiURL)
    await Instance.provide({ directory, fn: async () => {
      using drain = Bus.TestHooks.suppressAutomaticDurableDrain()
      const { id: sessionID, projectID } = await Session.create({ kind: "assistant", title: "Review" })
      const created = Date.now() - 10_000
      const user = (text: string, time: number): Message.User => ({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
        time: { created: time }, model, extra: ProjectMemory.userInputExtra({ surface: "session.prompt", literalText: text }),
      })
      const start = user("Review the report.", created)
      const save = (info: Message.Info, text: string) => Session.persistMessage({
        info, parts: [{ id: Identifier.ascending("part"), sessionID, messageID: info.id, type: "text", text }],
      })
      const step = (extra: Partial<Message.Assistant>): Message.Assistant => ({
        id: Identifier.ascending("message"), sessionID, role: "assistant", author: "assistant", agent: "chat",
        ...model, parentID: start.id, path: { cwd: directory, root: directory }, cost: 1,
        tokens: { input: 10, output: 5, total: 15, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + 1, completed: created + 2 }, finish: "stop", ...extra,
      })
      const delivery = step({ finish: "length" })
      const rejected = step({ author: "compaction" })
      const aborted = step({ agent: "compaction", finish: "error" })
      await save(start, "Review the report.")
      await save(delivery, "Verified the report.")
      await save(rejected, "Oversized draft")
      await save(aborted, "Partial draft")
      const followUp = user("Continue.", created + 3)
      await save(followUp, "Continue.")
      const pending = ProjectMemory.pending(projectID).find(item => item.occurrenceID === followUp.id)!
      expect(pending.context.map(item => item.messageID)).toEqual([start.id, delivery.id])
      const messages = await Session.messages({ sessionID })
      expect(messages.map(row => row.info.id)).toEqual([start.id, delivery.id, rejected.id, aborted.id, followUp.id])
      expect(buildContextComposition({ activeMessages: messages, allMessagesCompactionCount: 0, outputText: (_, text) => text }))
        .toMatchObject({ assistantDetail: { activeSteps: 1 } })
      const checkpoint = step({ author: "compaction", summary: true })
      const packed = serializeTieredSessionRollout({
        sessionID, directory, sessionKind: "assistant", sessionTitle: "Review", tokenBudget: 4096,
        messages: [...messages, { info: checkpoint, parts: [] }],
      })
      expect(packed).toMatchObject({ status: "ready", userTurnCount: 2, completedAssistantCount: 1 })
      expect(packed.rendered.slice(packed.rendered.indexOf("[human user]"))).toBe(
        "[human user]\nReview the report.\n\n[assistant final]\nVerified the report.\n\n[human user]\nContinue.",
      )
      Database.immediateTransaction(db => {
        for (let i = 0; i < 321; i++) {
          const time = created + 4 + i
          const { id, sessionID, ...data } = step({ agent: "compaction", time: { created: time, completed: time } })
          db.insert(MessageTable).values({ id, session_id: sessionID, data, time_created: time, time_updated: time }).run()
        }
      })
      expect(await SessionRolloutMemory.extractEligibleForProject({ projectID, sessionID, minIdleMs: 0 }))
        .toMatchObject({ claimed: 1, noop: 1 })
      const wire = provider.requests.find(entry => entry.kind === "memory")!.body
      expect(wire).toMatchObject({ stream: true, messages: expect.arrayContaining([
        expect.objectContaining({ role: "user", content: expect.stringContaining(packed.rendered) }),
      ]) })
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)
