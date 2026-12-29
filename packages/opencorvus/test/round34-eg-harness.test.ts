import { afterEach, expect, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { exportSession } from "@/cli/execution/export"
import { withTarget } from "@/cli/execution/target"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Message, Session } from "@/session"
import { writeMessageContent } from "@/session/message-bundle"
import { ToolPartOutcomeTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { timelinePartOrderKey } from "@/timeline/order"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

const start = 1_798_530_145_601

function snapshotInfo() {
  const info = Session.prepareRootNext({ kind: "assistant", directory: Instance.directory })
  return { ...info, time: { created: start - 1, updated: start + 100 } }
}

function assistant(sessionID: string, parentID = Identifier.ascending("message")): Message.Assistant {
  return {
    id: Identifier.ascending("message"), sessionID, role: "assistant", author: "assistant", parentID,
    agent: "assistant", modelID: "local", providerID: "eg", time: { created: start },
    path: { cwd: Instance.directory, root: Instance.directory }, cost: 0,
    tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
  }
}

function user(sessionID: string): Message.WithParts {
  const id = Identifier.ascending("message")
  return {
    info: {
      id, sessionID, role: "user", author: "user", time: { created: start - 1 },
      agent: "assistant", model: { providerID: "eg", modelID: "local" },
    },
    parts: [{ type: "text", id: Identifier.ascending("part"), sessionID, messageID: id, text: "Question" }],
  }
}

function projectTest(name: string, run: () => Promise<void>) {
  test(name, async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: run })
  }, 120_000)
}

projectTest("EG-01 validates the entire accepted input set in either order", async () => {
  for (const order of ["forward", "backward", "foreign", "batch"]) {
    const info = snapshotInfo()
    const parent = order === "foreign"
      ? user(Identifier.ascending("session"))
      : { info: assistant(info.id), parts: [] }
    const reply = assistant(info.id, parent.info.id)
    const messages: Message.WithParts[] = [{ info: reply, parts: [] }, parent]
    if (order === "backward") messages.reverse()
    if (order === "batch") {
      const tail = user(info.id)
      reply.parentID = tail.info.id
      reply.acceptedInputMessageIDs = [parent.info.id, tail.info.id]
      messages.push(tail)
    }
    await expect(Session.importSnapshot({ info, messages })).rejects.toMatchObject({
      name: "SessionSnapshotAttachmentError",
      data: { message: expect.stringContaining(reply.id), invalidUrls: [parent.info.id] },
    })
  }
})

projectTest("EG-01 restores forward user inputs with their text and permits a missing historical parent", async () => {
  const info = snapshotInfo()
  const input = user(info.id)
  const reply = assistant(info.id, input.info.id)
  reply.acceptedInputMessageIDs = [input.info.id]
  const partial = assistant(info.id)
  partial.time.created++
  await Session.importSnapshot({ info, messages: [{ info: reply, parts: [] }, input, { info: partial, parts: [] }] })
  expect(await Session.messages({ sessionID: info.id })).toMatchObject([
    input, { info: { id: reply.id, parentID: input.info.id } }, { info: { id: partial.id, parentID: partial.parentID } },
  ])
  const external = assistant(info.id, reply.id)
  await expect(Session.importSnapshot({ info, messages: [{ info: external, parts: [] }] })).rejects.toMatchObject({
    name: "HostProcessingFaultError",
    message: `Assistant Message ${external.id} accepted non-user Message ${reply.id}`,
  })
  await expect(Session.importSnapshot({ info, messages: [{ info: input.info, parts: [] }] }))
    .rejects.toMatchObject({ code: "immutable_message", message: expect.stringContaining("part membership") })
})

projectTest("EG-03 reports a pending draft before attachment restoration", async () => {
  const info = snapshotInfo()
  const reply = assistant(info.id)
  const owner = { sessionID: info.id, messageID: reply.id }
  const parts: Message.Part[] = [
    { ...owner, type: "interactive-artifact", id: "prt_doc", artifactID: "missing-document" },
    { ...owner, type: "tool", id: "prt_pending03", callID: "call", tool: "echo",
      state: { status: "pending", input: {}, raw: "{", time: { start } } },
  ]
  await expect(Session.importSnapshot({ info, messages: [{ info: reply, parts }] })).rejects.toMatchObject({
    name: "SessionSnapshotAttachmentError",
    data: { invalidUrls: ["prt_pending03"], message: expect.stringMatching(new RegExp(reply.id + ".*pending")) },
  })
})

test("EG-02/03 preserves presentation order and tool facts through export, replay and reopen", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const state: Message.ToolStateCompleted = {
    status: "completed", input: { text: "雪" }, output: "雪", title: "Echo", metadata: { round: 34 },
    time: { start: start + 20, end: start + 35 },
  }
  const snapshot = await Instance.provide({ directory, fn: async () => {
    const info = snapshotInfo()
    const question = user(info.id)
    const reply = assistant(info.id, question.info.id)
    reply.time.completed = start + 40
    reply.finish = "stop"
    const owner = { sessionID: info.id, messageID: reply.id }
    const parts: Message.Part[] = [
      { ...owner, type: "text", id: "prt_z", text: "Before" },
      { ...owner, type: "tool", id: "prt_a", callID: "call", tool: "echo", state },
      { ...owner, type: "interactive-artifact", id: "prt_m", artifactID: "doc-order" },
      { ...owner, type: "text", id: "prt_b", text: "After" },
    ]
    const input = {
      schemaVersion: 1, info, messages: [question, { info: reply, parts }],
      artifacts: [{
        ...owner, id: "doc-order", timeCreated: start, timeUpdated: start + 1,
        payload: { schemaVersion: "1", renderer: "document@1", title: "雪", markdown: "**Snow**" },
      }],
    } satisfies Parameters<typeof Session.importSnapshot>[0]
    await Session.importSnapshot(input)
    return input
  } })
  const sessionID = snapshot.info.id
  const exported = JSON.parse(await withTarget({ dir: directory },
    target => exportSession(target, sessionID, "json"), "identity"))
  const parts: Message.Part[] = exported.messages[1].parts
  expect(parts.map(part => part.id)).toEqual(["prt_z", "prt_a", "prt_m", "prt_b"])
  expect(parts.map(part => part.orderKey)).toEqual(parts.map(({ id }, i) =>
    timelinePartOrderKey({ id, timeCreated: start + [0, 1, 1, 2][i] })))
  expect(parts[1]).toMatchObject({ type: "tool", state })
  await Instance.provide({ directory, fn: async () => {
    await Session.importSnapshot(snapshot)
    await Session.importSnapshot(exported)
    await Database.awaitEffectIdle(10_000)
    Database.close()
    expect((await Session.messages({ sessionID }))[1].parts).toEqual(parts)
    expect(Database.use(db => db.select({ data: ToolPartOutcomeTable.data }).from(ToolPartOutcomeTable)
      .where(eq(ToolPartOutcomeTable.request_part_id, "prt_a")).all())).toMatchObject([
      { data: { outcome: "completed", time: { end: state.time.end } } },
    ])
  } })
  await resetMemoryDatabase()
  await Instance.provide({ directory, fn: async () => {
    await Session.importSnapshot(exported)
    expect((await Session.messages({ sessionID }))[1].parts).toEqual(parts)
  } })
}, 120_000)

projectTest("EG-02 fits mixed parts between keyed anchors and reports contradictory orders", async () => {
  const info = snapshotInfo()
  const reply = assistant(info.id)
  const owner = { sessionID: info.id, messageID: reply.id }
  const anchor = (id: string, timeCreated: number): Message.TextPart => ({
    ...owner, id, type: "text", text: id, orderKey: timelinePartOrderKey({ id, timeCreated }),
  })
  const parts: Message.Part[] = [
    { ...owner, type: "text", text: "Intro", id: "prt_z" },
    anchor("prt_a", start),
    { ...owner, type: "reasoning", id: "prt_b", text: "Analysis", time: { start: start + 30, end: start + 40 } },
    anchor("prt_c", start),
    { ...owner, type: "file", id: "prt_0", mime: "text/plain", url: "https://example.org/report.txt" },
  ]
  for (const contradictory of [
    [anchor("prt_z", start), anchor("prt_a", start - 1)],
    [anchor("prt_a", start), { ...parts[0] }, anchor("prt_b", start)],
  ]) {
    await expect(Session.importSnapshot({ info, messages: [{ info: reply, parts: contradictory }] }))
      .rejects.toMatchObject({ code: "immutable_part", message: expect.stringContaining(reply.id) })
  }
  await Session.importSnapshot({ info, messages: [{ info: reply, parts }] })
  const [saved] = await Session.messages({ sessionID: info.id })
  expect(saved.parts.map(part => part.orderKey)).toEqual(parts.map(({ id }, i) =>
    timelinePartOrderKey({ id, timeCreated: start + [-1, 0, 0, 0, 1][i] })))
})

projectTest("EG-02 copied and stored timestamps anchor later unkeyed additions to an open reply", async () => {
  const info = snapshotInfo()
  await Session.importSnapshot({ info, messages: [] })
  const reply = assistant(info.id)
  const first: Message.TextPart = {
    sessionID: info.id, messageID: reply.id, type: "text", id: "prt_z", text: "First",
  }
  const second = { ...first, id: "prt_a", text: "Second" }
  const write = (part: Message.TextPart) => Database.immediateTransaction(db => {
    writeMessageContent(db, { info: reply, parts: [part] }, {
      snapshot: true, publish: false, copiedPartTimes: new Map([[part.id, start + 10]]),
    })
  })
  expect(() => write({ ...first, orderKey: timelinePartOrderKey({ id: first.id, timeCreated: start }) }))
    .toThrow(Session.ImmutableContentError)
  write(first)
  await Session.importSnapshot({ info, messages: [{ info: reply, parts: [first, second] }] })
  expect((await Session.messages({ sessionID: info.id }))[0].parts).toEqual([
    { ...first, orderKey: timelinePartOrderKey({ id: first.id, timeCreated: start + 10 }) },
    { ...second, orderKey: timelinePartOrderKey({ id: second.id, timeCreated: start + 11 }) },
  ])
})

projectTest("EG-08 checks completion intervals and exports exact settlement after reopen", async () => {
  const info = snapshotInfo()
  const zero = assistant(info.id)
  zero.time.completed = start - 501
  await expect(Session.importSnapshot({ info, messages: [{ info: zero, parts: [] }] })).rejects.toMatchObject({
    name: "SessionSnapshotAttachmentError",
    data: { invalidUrls: [zero.id], message: expect.stringContaining("time.completed") },
  })
  zero.time.completed = start
  const later = assistant(info.id)
  later.time = { created: start + 1, completed: start + 37 }
  const open = assistant(info.id)
  open.time.created = start + 38
  const messages = [zero, later, open].map(info => ({ info, parts: [] }))
  await Session.importSnapshot({ info, messages })
  await Database.awaitEffectIdle(10_000)
  Database.close()
  const response = await Server.App().request("/export/session/" + info.id, {
    headers: { "x-opencorvus-directory": Instance.directory },
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ session: { lastSettledAt: start + 37 }, messages })
})

projectTest("EG-05 validates media types on upload and serves exact bytes or a typed invalid-record response", async () => {
  const previous = process.env.OPENCORVUS_PUBLIC_URL
  process.env.OPENCORVUS_PUBLIC_URL = "https://attachments.example.org"
  try {
    const filename = "雪.txt"
    const bytes = Buffer.from("Round 34 雪")
    const upload = (mime: string) => Server.App().request("/channel/attachment", {
      method: "POST", headers: { "content-type": "application/json", "x-opencorvus-directory": Instance.directory },
      body: JSON.stringify({ filename, mime, data: bytes.toString("base64") }),
    })
    for (const mime of ["text/雪", "text", "text/", "text/plain\n", "text/plain\r\nX: 1", "text/plain\0",
      'text/plain; a="雪"', "text/plain; a=", "text/plain; a =b", 'text/plain; a="open', "text/plain; a=b; A=c"]) {
      const response = await upload(mime)
      expect(response.status, mime).toBe(400)
      expect(await response.json()).toMatchObject({ error: [{ path: ["mime"], message: expect.stringContaining("media type") }] })
    }
    for (const mime of ["text/plain", "text/plain; charset=utf-8", 'Text/Plain; a="x; y\\"z"; b=abc']) {
      const response = await upload(mime)
      expect(response.status).toBe(200)
      const receipt = await response.json() as { id: string; url: string }
      expect(receipt).toMatchObject({ mime, filename })
      const download = await Server.App().fetch(new Request(receipt.url))
      expect(download.status).toBe(200)
      expect(download.headers.get("content-type")).toBe(mime)
      expect(download.headers.get("content-disposition")).toContain(encodeURIComponent(filename))
      expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes)
      const file = path.join(Global.Path.data, "channel-attachments", receipt.id, "metadata.json")
      const record = JSON.parse(await readFile(file, "utf8"))
      await writeFile(file, JSON.stringify({ ...record, mime: "text/雪" }))
      const invalid = await Server.App().fetch(new Request(receipt.url))
      expect(invalid.status).toBe(404)
      expect(await invalid.json()).toMatchObject({ name: "NotFoundError" })
    }
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_PUBLIC_URL
    else process.env.OPENCORVUS_PUBLIC_URL = previous
  }
})
