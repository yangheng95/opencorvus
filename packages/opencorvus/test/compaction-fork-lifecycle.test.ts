import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import { Session } from "@/session"
import { indexedUserParts } from "@/session/attachment-index"
import { CompactionRetainedUsers } from "@/session/compaction-retained-users"
import { ConversationHistory } from "@/memory/conversation-history"
import { AttachmentStore } from "@/storage/attachment-store"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { MessageTable, PartTable } from "@/session/session.sql"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { SessionDeletionCleanupTestHooks } from "@/session/deletion-cleanup"
import { authoritativeToolOutput, type CompletedToolPart } from "@/session/tool-output-authority"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

async function seed(
  options: { brokenBoundary?: boolean; historicalDescriptor?: boolean; citeEvidence?: boolean; uploadURL?: string; imageURL?: string } = {},
) {
  const session = await Session.create({ kind: "assistant", title: "Forked compaction evidence" })
  async function user(text: string, extra?: Message.User["extra"]) {
    const info = await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID: session.id,
      role: "user",
      author: "user",
      agent: "chat",
      model: { providerID: "local", modelID: "fork-contract" },
      ...(extra ? { extra } : {}),
      time: { created: Date.now() },
    })
    await Session.updatePart({
      id: Identifier.ascending("part"),
      messageID: info.id,
      sessionID: session.id,
      type: "text",
      text,
    })
    return info
  }
  async function assistant(parentID: string, text: string, summary = false) {
    const info = await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID: session.id,
      parentID,
      role: "assistant",
      author: summary ? "compaction" : "chat",
      agent: summary ? "compaction" : "chat",
      summary,
      providerID: "local",
      modelID: "fork-contract",
      path: { cwd: Instance.directory, root: Instance.worktree },
      cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: Date.now() },
    })
    if (info.role !== "assistant") throw new Error("Expected the stored checkpoint or reply to be an assistant message")
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID: session.id,
      messageID: info.id,
      type: "step-start",
    })
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID: session.id,
      messageID: info.id,
      type: "text",
      text,
    })
    return info
  }
  const initial = await user(
    "Original durable request",
    options.historicalDescriptor
      ? {
          workerTurnDescriptor: {
            id: Identifier.ascending("worker_turn_descriptor"),
            hash: "unresolved-historical-reference",
          },
        }
      : undefined,
  )
  const earlier = await assistant(initial.id, "Earlier execution and evidence")
  const full = "Exact original bytes; trace=FORK-EVIDENCE-317; 中文😀\n".repeat(1800)
  const outputPath = path.join(
    ProjectRuntimePaths.rootSessionToolOutputDir(Instance.directory, session.id),
    Identifier.ascending("tool"),
  )
  await fs.mkdir(path.dirname(outputPath), { recursive: true })
  await fs.writeFile(outputPath, full)
  const toolPartID = Identifier.ascending("part")
  await Session.updatePart({
    id: toolPartID,
    sessionID: session.id,
    messageID: earlier.id,
    type: "tool",
    tool: "read",
    callID: "call_original_evidence",
    state: {
      status: "completed",
      input: { path: "original-source" },
      title: "Original evidence",
      output: "Short stored preview",
      metadata: { truncated: true, outputPath, traceID: "FORK-EVIDENCE-317" },
      time: { start: 1, end: 2 },
    },
  })
  if (options.citeEvidence) {
    await Session.updatePart({
      id: Identifier.ascending("part"),
      messageID: earlier.id,
      sessionID: session.id,
      type: "tool",
      tool: "read",
      callID: "call_failed_source",
      state: {
        status: "error",
        input: { path: "missing-source" },
        failure: {
          message: "Original source unavailable",
          name: "EvidenceFailure",
          kind: "EvidenceFailure",
          originSite: "read",
          classification: "tool-execution",
        },
        metadata: { traceID: "FORK-FAILURE-618" },
        time: { start: 3, end: 4 },
      },
    })
  }
  await Session.updateMessage({ ...earlier, finish: "stop", time: { ...earlier.time, completed: Date.now() } })
  const uploads: string[] = []
  if (options.uploadURL) {
    const batch = await user("Use both source positions")
    for (const filename of ["first.csv", "repeat.csv"]) {
      const csv = await Session.updatePart({
        type: "file", presentation: "attachment-index", id: Identifier.ascending("part"),
        messageID: batch.id, sessionID: session.id, filename, mime: "text/csv", url: options.uploadURL,
      })
      uploads.push(`attachment:${csv.id}/file/0`)
      if (!options.imageURL) continue
      const image = await Session.updatePart({
        type: "file", id: Identifier.ascending("part"), messageID: batch.id, sessionID: session.id,
        filename: "design.png", mime: "image/png", url: options.imageURL,
      })
      uploads.push(`attachment:${image.id}/file/0`)
    }
    const reply = await assistant(batch.id, "Both positions recorded")
    await Session.updateMessage({ ...reply, finish: "stop", time: { ...reply.time, completed: Date.now() } })
    for (let i = 1; i <= CompactionRetainedUsers.MAX_MESSAGES + 1; i++) {
      const request = await user("Correction " + i)
      const answer = await assistant(request.id, "Recorded " + i)
      await Session.updateMessage({ ...answer, finish: "stop", time: { ...answer.time, completed: Date.now() } })
    }
  }
  const correction = await user("Current correction overrides the earlier value")
  const tail = await assistant(correction.id, "Latest verified evidence")
  await Session.updateMessage({ ...tail, finish: "stop", time: { ...tail.time, completed: Date.now() } })
  const summary = await assistant(
    correction.id,
    options.citeEvidence
      ? `Checkpoint retains exact evidence: ${toolPartID}, call_original_evidence, trace=FORK-EVIDENCE-317`
      : ["Checkpoint retains current correction and exact evidence", ...uploads].join("\n"),
    true,
  )
  const completed = await Session.updateMessage({
    ...summary,
    finish: "stop",
    time: { ...summary.time, completed: Date.now() },
  })
  await Session.publishCompactionCheckpoint({
    info: completed as Message.Assistant,
    part: {
      id: Identifier.ascending("part"),
      sessionID: session.id,
      messageID: completed.id,
      type: "compaction",
      auto: true,
      anchor_id: options.brokenBoundary ? Identifier.ascending("message") : initial.id,
      tail_start_id: tail.id,
    },
  })
  return { session, full, outputPath }
}

const texts = (messages: Message.WithParts[]) =>
  messages.map((m) =>
    m.parts
      .filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("\n"),
  )

const checkpointTexts = [
  "Original durable request",
  "Current correction overrides the earlier value",
  "Checkpoint retains current correction and exact evidence",
  "Latest verified evidence",
]

test.each(["fork", "side-chat"] as const)(
  "reconstructs the original anchor and retained tail after %s",
  async (purpose) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { session } = await seed()
        expect(texts(await Message.filterCompacted(MessageStore.stream(session.id)))).toEqual(checkpointTexts)
        const copied = await Session.fork({ sessionID: session.id, purpose })
        Database.close()
        const projected = await Message.filterCompacted(MessageStore.stream(copied.id))
        expect(texts(projected)).toEqual(checkpointTexts)
        const marker = projected.flatMap((m) => m.parts).find((p) => p.type === "compaction")
        expect(marker).toMatchObject({ anchor_id: projected[0]!.info.id, tail_start_id: projected[3]!.info.id })
        expect(projected[2]!.info).toMatchObject({ parentID: projected[1]!.info.id })
      },
    })
  },
)

test("reports a typed integrity failure for a checkpoint pointing outside copied history", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { session } = await seed({ brokenBoundary: true })
      await expect(Session.fork({ sessionID: session.id })).rejects.toMatchObject({
        name: "HostProcessingFaultError",
        message: expect.stringContaining("outside the copied history"),
      })
    },
  })
})

test.each(["fork", "side-chat"] as const)(
  "preserves copied message provenance and authoritative tool outputs across successive %s copies",
  async (purpose) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { session, full } = await seed({ citeEvidence: true })
        const original = await Session.messages({ sessionID: session.id })
        const sourceTool = original.flatMap((m) => m.parts).find((p) => p.type === "tool")!
        const sourceText = original[0]!.parts.find((p) => p.type === "text")!
        const sourceSummary = texts(original).at(-1)
        const first = await Session.fork({ sessionID: session.id, purpose })
        const firstTool = (await Session.messages({ sessionID: first.id }))
          .flatMap((m) => m.parts)
          .find((p) => p.type === "tool")!
        const second = await Session.fork({ sessionID: first.id })
        Database.close()
        const copied = await Session.messages({ sessionID: second.id })
        expect(texts(copied).at(-1)).toBe(sourceSummary)
        const target = copied.flatMap((m) => m.parts).find((p) => p.type === "tool") as CompletedToolPart
        expect(await authoritativeToolOutput(target)).toEqual({
          source: "truncation-file",
          output: full,
        })
        const targetMessage = copied.find((m) => m.info.id === target.messageID)!
        const toolSources = targetMessage.info.copySources?.find(
          (entry) => "partID" in entry && entry.partID === target.id,
        )?.sources
        expect(toolSources).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ sessionID: sourceTool.sessionID, messageID: sourceTool.messageID, partID: sourceTool.id }),
            expect.objectContaining({ sessionID: firstTool.sessionID, messageID: firstTool.messageID, partID: firstTool.id }),
          ]),
        )
        expect(target.state.input).toEqual({ path: "original-source" })
        expect(target.state.metadata).toMatchObject({ traceID: "FORK-EVIDENCE-317" })
        const copiedFailed = copied.flatMap((m) => m.parts).find((p) => p.type === "tool" && p.state.status === "error")
        expect(copiedFailed?.type === "tool" && copiedFailed.state.status === "error" ? copiedFailed.state.failure : undefined).toEqual({
          message: "Original source unavailable",
          name: "EvidenceFailure",
          kind: "EvidenceFailure",
          originSite: "read",
          classification: "tool-execution",
        })
        const copiedText = copied[0]!.parts.find((p) => p.type === "text")!
        expect(copiedText).toMatchObject({ text: "Original durable request" })
        expect(
          copied[0]!.info.copySources?.find(entry => "partID" in entry && entry.partID === copiedText.id)?.sources,
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ sessionID: sourceText.sessionID, messageID: sourceText.messageID, partID: sourceText.id }),
          ]),
        )
      },
    })
  },
)

test("older upload prefixes use only surplus after recent corrections and the current memory notice", () => {
  function input(i: number, text: string): Message.WithParts {
    const id = "msg_note_" + i
    const sessionID = "ses_replay"
    return {
      info: { id, sessionID, role: "user", author: "user", agent: "chat", time: { created: i },
        model: { providerID: "local", modelID: "fork-contract" } },
      parts: [
        { id: "prt_text_" + i, sessionID, messageID: id, type: "text", text },
        { id: "prt_update_" + i, sessionID, messageID: id, type: "text", kind: "context", source: "system",
          text: "Review the latest record.", metadata: { runtime_context: { version: 1, kind: "project_memory", snapshot: "v" + i } } },
      ],
    }
  }
  const old = input(1, "Earlier request")
  const early = input(2, "Review the latest record.")
  const recent = input(3, "Use the corrected totals.")
  const files = ["first.png", "very-long-".repeat(20) + ".png", "tiny.png"].map((filename, i): Message.FilePart => ({
    id: "prt_upload_" + i, sessionID: old.info.sessionID, messageID: old.info.id, type: "file",
    mime: "image/png", presentation: "attachment-index", url: `/attachment/prj_test/${"a".repeat(64)}.png`, filename,
  }))
  old.parts.push(...files)
  const select = (maxTotalChars: number) => CompactionRetainedUsers.select({
    chronological: [old, early, recent], cutoffMessageID: recent.info.id,
    alreadyIncludedIDs: new Set(), maxMessages: 2, maxTotalChars,
  })
  const current = [{ info: early.info, parts: [early.parts[0]!] }, recent]
  const reserved = "Review the latest record.".length * 2 + "Use the corrected totals.".length
  const [first, , last] = [...indexedUserParts(files)].map(item => item.index!.length)
  expect(select(reserved + first! - 1)).toEqual(current)
  expect(select(reserved + first! + last!)).toEqual([{ info: old.info, parts: [files[0]!] }, ...current])
  expect(select(12_000)).toEqual([{ info: old.info, parts: files }, ...current])
  const long = input(4, "Keep the original instructions. ".repeat(150))
  const text = long.parts[0] as Message.TextPart
  const memory = long.parts[1] as Message.TextPart
  const calendar: Message.TextPart = {
    ...memory, id: "prt_calendar", text: "New local date",
    metadata: { runtime_context: { version: 1, kind: "calendar", snapshot: "2026-12-16" } },
  }
  long.parts = [calendar, text, memory]
  const compact = CompactionRetainedUsers.select({
    chronological: [long], cutoffMessageID: long.info.id, alreadyIncludedIDs: new Set(), maxMessageChars: 360,
  })
  expect(compact).toEqual([{ info: long.info, parts: [
    calendar,
    { ...text, text: CompactionRetainedUsers.boundText(text.text, 360 - memory.text.length - calendar.text.length) },
    memory,
  ] }])
})

test("a reopened copy replays early uploads from its own parts after source retirement", async () => {
  await using project = await memoryProject("retained-upload-copy")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const bytes = Buffer.from("id,amount\nA,72\n")
      const original = await AttachmentStore.write(projectID, bytes, "text/csv", "first.csv")
      const pixels = await sharp({ create: { width: 64, height: 24, channels: 3, background: "#2b6235" } }).png().toBuffer()
      const image = await AttachmentStore.write(projectID, pixels, "image/png", "design.png")
      const { session } = await seed({ uploadURL: original.url, imageURL: image.url })
      const source = (await Session.messages({ sessionID: session.id })).flatMap(m => m.parts).filter(p => p.type === "file")
      const side = await Session.fork({ sessionID: session.id, purpose: "side-chat" })
      const copy = await Session.fork({ sessionID: side.id })
      expect(await EngineService.deleteSession(session.id, { projectID })).toMatchObject({
        ok: true, status: "tombstoned", sessionHistoryRetained: true,
      })
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const history = await Session.messages({ sessionID: copy.id })
      const all = history.flatMap(m => m.parts).filter(p => p.type === "file")
      const files = all.filter(p => p.presentation === "attachment-index")
      expect(files.map(p => p.filename)).toEqual(["first.csv", "repeat.csv"])
      const replay = await Message.filterCompacted(MessageStore.stream(copy.id))
      const listed = (messages: Message.WithParts[]) =>
        texts(messages.filter(m => m.info.role === "assistant" && m.info.summary))[0]!.split("\n").slice(1)
      expect(listed(history)).toEqual(source.map(file => `attachment:${file.id}/file/0`))
      expect(listed(replay)).toEqual(all.map(file => `attachment:${file.id}/file/0`))
      expect(listed(replay).map(locator => ConversationHistory.resolveAttachmentLocator(locator, projectID).filename))
        .toEqual(["first.csv", "design.png", "repeat.csv", "design.png"])
      const retained = replay.find(message => message.info.id === files[0]!.messageID)!.parts
      expect(retained.map(p => p.id)).toEqual(all.map(p => p.id))
      const notes = retained.filter(p => p.type === "text")
      expect(notes.map(p => p.text)).toEqual([all[1]!, all[3]!].map(file =>
        `[model-image-input] Image "design.png"; read/write: attachment:${file.id}/file/0 (original reference only)`))
      for (const note of notes) {
        expect(note).toMatchObject({ kind: "context", source: "system" })
        const locator = `attachment:${note.id}/file/0`
        expect(ConversationHistory.resolveAttachmentLocator(locator, projectID))
          .toEqual({ locator, url: image.url, filename: "design.png" })
        expect((await AttachmentStore.readVerifiedReference({ projectID, url: image.url })).bytes).toEqual(pixels)
      }
      const uploads = replay.flatMap(m => [...indexedUserParts(m.parts)].filter(item => item.index))
      expect(uploads.map(item => item.part)).toEqual(files)
      for (const [i, { index }] of uploads.entries()) {
        const file = files[i]!
        const locator = `attachment:${file.id}/file/0`
        expect(index).toBe(`[Attached file index ${i + 1}: ${file.filename} — text/csv — read/write: ${locator} — link: ${original.url}]`)
        const occurrence = ConversationHistory.resolveAttachmentLocator(locator, projectID)
        expect(occurrence).toEqual({ locator, url: original.url, filename: file.filename })
        expect((await AttachmentStore.readVerifiedReference({ projectID, url: occurrence.url })).bytes).toEqual(bytes)
      }
    },
  })
}, 120_000)

test("preserves a deep copied evidence chain across 32 generations", async () => {
  await using project = await memoryProject("copy-depth")
  const content = "Exact preserved requirement 中文😀; ".repeat(4000)
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let session = await Session.create({ kind: "assistant", title: "Evidence ancestry pressure" })
      const info = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "local", modelID: "copy-contract" },
        time: { created: Date.now() },
      })
      const part = await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: info.id,
        type: "text",
        text: content,
      })
      const started = performance.now()
      for (let i = 0; i < 32; i++) session = await Session.fork({ sessionID: session.id })
      Database.close()
      const messages = await Session.messages({ sessionID: session.id })
      expect(messages[0]!.info.copySources?.[0]?.sources.length).toBe(32)
      expect(messages[0]!.info.copySources?.[0]?.sources[0]).toMatchObject({
        sessionID: info.sessionID,
        messageID: info.id,
        partID: part.id,
      })
      const copiedText = messages[0]!.parts.find((p) => p.type === "text")
      expect(copiedText?.type === "text" ? copiedText.text : undefined).toBe(content)
      console.log(
        JSON.stringify({
          scenario: "copy-evidence-depth",
          copies: 32,
          chars: content.length,
          elapsedMs: Math.round(performance.now() - started),
        }),
      )
    },
  })
})

test("keeps historical execution references read-only in an independent side context", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { session } = await seed({ historicalDescriptor: true })
      // A descriptor claim on an ordinary execution anchor requires real owned
      // authority. The same opaque historical reference in a side copy grants none.
      await expect(Message.filterCompacted(MessageStore.stream(session.id))).rejects.toMatchObject({
        name: "CompactionTaskAuthorityError",
      })
      const side = await Session.fork({ sessionID: session.id, purpose: "side-chat" })
      const projected = await Message.filterCompacted(MessageStore.stream(side.id))
      expect(texts(projected)).toEqual(checkpointTexts)
      expect(projected[0]!.info).toMatchObject({
        extra: { workerTurnDescriptor: { hash: "unresolved-historical-reference" } },
      })
    },
  })
})

test("copies the completed reply's exact accepted steering batch", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Accepted steering closure" })
      const base = Date.now()
      const first = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "local", modelID: "closure" },
        time: { created: base },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: first.id,
        type: "text",
        text: "Initial input",
      })
      const replyID = Identifier.ascending("message")
      const replyCreated = first.time.created + 10
      const { orderKey: _orderKey, ...firstInput } = first
      const steering = await Session.updateMessage({
        ...firstInput,
        id: Identifier.ascending("message"),
        time: { created: replyCreated + 10 },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: steering.id,
        type: "text",
        text: "Current authoritative correction",
      })
      // Historical pre-7f29373a8 rows can carry an assistant created before a
      // steering input that its completed batch accepted; live `updateMessage`
      // now forbids mutating `acceptedInputMessageIDs` after creation.
      const reply: Message.Assistant = {
        id: replyID,
        sessionID: session.id,
        parentID: steering.id,
        acceptedInputMessageIDs: [first.id, steering.id],
        role: "assistant",
        author: "chat",
        agent: "chat",
        modelID: "closure",
        providerID: "local",
        finish: "stop",
        time: { created: replyCreated, completed: steering.time.created + 10 },
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }
      Database.immediateTransaction((db) => {
        const { id, sessionID, time, finish: _finish, ...incompleteData } = reply
        const { id: _completedID, sessionID: _completedSessionID, ...completedData } = reply
        db.insert(MessageTable)
          .values({ id, session_id: sessionID, time_created: replyCreated, data: { ...incompleteData, time: { created: time.created } } })
          .run()
        db.insert(PartTable)
          .values({
            id: Identifier.ascending("part"),
            message_id: id,
            time_created: replyCreated,
            data: { type: "text", text: "Completed using both inputs" },
          })
          .run()
        db.update(MessageTable).set({ data: completedData }).where(eq(MessageTable.id, id)).run()
      })
      const side = await Session.fork({ sessionID: session.id, purpose: "side-chat" })
      Database.close()
      const messages = await Session.messages({ sessionID: side.id })
      expect(texts(messages)).toEqual([
        "Initial input",
        "Completed using both inputs",
        "Current authoritative correction",
      ])
      const inputs = messages.filter((m) => m.info.role === "user").map((m) => m.info.id)
      expect(messages.map((m) => m.info.time.created)).toEqual([first, reply, steering].map((m) => m.time.created))
      expect(messages.find((m) => m.info.role === "assistant")?.info).toMatchObject({
        parentID: inputs.at(-1),
        acceptedInputMessageIDs: inputs,
      })
      await expect(Session.fork({ sessionID: session.id, messageID: steering.id })).rejects.toMatchObject({
        name: "HostProcessingFaultError",
      })
    },
  })
})

test("retains independent side-chat source evidence when deleting its standalone source", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { session, full } = await seed()
      const side = await Session.fork({ sessionID: session.id, purpose: "side-chat" })
      const deletion = await EngineService.deleteSession(session.id, { projectID: session.projectID })
      const messages = await Session.messages({ sessionID: side.id })
      const part = messages
        .flatMap((m) => m.parts)
        .find((p) => p.type === "tool") as CompletedToolPart
      const evidence = await authoritativeToolOutput(part).catch((error) => ({
        error: error.code,
      }))
      expect({ deletion, evidence }).toMatchObject({
        deletion: { ok: true, status: "tombstoned", sessionHistoryRetained: true },
        evidence: { source: "truncation-file", output: full },
      })
    },
  })
})

test("rolls back physical deletion when an independent copy commits before its fence", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { session, full } = await seed()
      let side: Session.Info | undefined
      using hook = SessionDeletionCleanupTestHooks.installBeforeManifestCreate(async (id) => {
        if (id === session.id && !side) side = await Session.fork({ sessionID: session.id, purpose: "side-chat" })
      })
      await expect(EngineService.deleteSession(session.id, { projectID: session.projectID })).rejects.toMatchObject({
        name: "SessionDeletionRuntimeNotSettledError",
      })
      expect(await EngineService.deleteSession(session.id, { projectID: session.projectID })).toMatchObject({
        status: "tombstoned",
        sessionHistoryRetained: true,
      })
      if (!side) throw new Error("Concurrent side conversation was not created")
      const part = (await Session.messages({ sessionID: side.id }))
        .flatMap((m) => m.parts)
        .find((p) => p.type === "tool") as CompletedToolPart
      expect(await authoritativeToolOutput(part)).toEqual({
        source: "truncation-file",
        output: full,
      })
    },
  })
})

test("physically deletes a standalone source when only another Project declares a reference", async () => {
  await using sourceProject = await memoryProject("fork-source-project")
  await using otherProject = await memoryProject("fork-other-project")
  const { session } = await Instance.provide({ directory: sourceProject.path, fn: seed })
  await Instance.provide({
    directory: otherProject.path,
    fn: async () => {
      await Session.createNext({
        kind: "assistant",
        directory: Instance.directory,
        title: "Foreign metadata is outside source ownership",
        metadata: {
          sideChat: { sourceSessionID: session.id, inheritedMessageIDs: [] },
        },
      })
    },
  })
  await Instance.provide({
    directory: sourceProject.path,
    fn: async () => {
      expect(await EngineService.deleteSession(session.id, { projectID: session.projectID })).toMatchObject({
        ok: true,
        status: "physically_deleted",
        sessionHistoryRetained: false,
      })
    },
  })
})
