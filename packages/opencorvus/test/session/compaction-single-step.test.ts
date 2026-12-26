import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { tool } from "ai"
import fs from "node:fs/promises"
import path from "node:path"
import { RequestBudget } from "@/session/request-budget"
import sharp from "sharp"
import z from "zod"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { AttachmentStore } from "@/storage/attachment-store"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { SessionMemory } from "@/memory/session-memory"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { CompactionCoverage } from "@/session/compaction-coverage"
import { CompactionRetainedUsers } from "@/session/compaction-retained-users"
import { SessionControl } from "@/session/control"
import { SessionLoop } from "@/session/loop"
import { LLM } from "@/session/llm"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { createExecutionCancellationOrigin, ExecutionCancellationError } from "@/session/prompt/cancellation"
import { SystemPrompt } from "@/session/system"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { Database } from "@/storage/db"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const target = { providerID: "single-step-compaction-local", modelID: "compactor" }

async function registerAuditPolicy() {
  let revision = 0
  await (await Plugin.extensionHost()).register({
    id: "test:compaction-audit",
    kind: "js-plugin",
    register(ctx) {
      ctx.registerHook("experimental.chat.system.transform", (_event, _input, output) => {
        const prompt = output as { system: string[] }
        const [header, ...rest] = prompt.system
        prompt.system = [`${header}\nAudit policy revision ${++revision}.`, ...rest]
      })
    },
  })
}

async function persistUser(sessionID: string, text: string, tools?: Message.User["tools"]) {
  const info = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "chat",
    tools,
    model: target,
    time: { created: Date.now() },
  })
  if (info.role !== "user") throw new Error("Expected user message")
  const part = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: info.id,
    type: "text",
    text,
  })
  return { info, part }
}

async function persistAssistant(sessionID: string, parentID: string, directory: string, text: string) {
  const info = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    parentID,
    role: "assistant",
    author: "chat",
    agent: "chat",
    modelID: target.modelID,
    providerID: target.providerID,
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
    time: { created: Date.now() },
  })
  if (info.role !== "assistant") throw new Error("Expected assistant message")
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: info.id,
    type: "step-start",
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: info.id,
    type: "text",
    text,
  })
  await Session.updateMessage({ ...info, time: { ...info.time, completed: Date.now() } })
  return info
}

describe("Single-step streaming Compaction and Host-deterministic user retention", () => {
  test("CompactionRetainedUsers.boundText preserves UTF-16 surrogate pairs with 60/40 head-tail split", () => {
    const raw = "HEAD🙂甲".repeat(30) + "MIDDLE_DROP".repeat(100) + "乙🚀TAIL".repeat(30)
    const bounded = CompactionRetainedUsers.boundText(raw, 220)
    expect(bounded.length).toBeLessThanOrEqual(220)
    expect(bounded.startsWith("HEAD🙂甲")).toBe(true)
    expect(bounded.endsWith("乙🚀TAIL")).toBe(true)
    expect(bounded).toContain(CompactionRetainedUsers.OMITTED_MARKER)
    // Verify zero unpaired UTF-16 surrogates.
    expect(bounded.isWellFormed()).toBe(true)
  })

  test("CompactionRetainedUsers.select prioritizes newest intermediate user messages within caps and returns chronological order", () => {
    const mkUser = (idx: number, text: string): Message.WithParts => ({
      info: {
        id: `msg_u_${String(idx).padStart(2, "0")}`,
        sessionID: "ses_1",
        role: "user",
        author: "user",
        agent: "chat",
        model: target,
        time: { created: idx * 10 },
      },
      parts: [
        {
          id: `prt_u_${String(idx).padStart(2, "0")}`,
          sessionID: "ses_1",
          messageID: `msg_u_${String(idx).padStart(2, "0")}`,
          type: "text",
          text,
        },
      ],
    })
    const chronological = [
      mkUser(1, "Anchor task"),
      mkUser(2, "Old note 1"),
      mkUser(3, "Correction A: switch region to eu-west"),
      mkUser(4, "Correction B: keep read-only permissions"),
      mkUser(5, "Latest trigger message"),
    ]
    const retained = CompactionRetainedUsers.select({
      chronological,
      anchorID: "msg_u_01",
      cutoffMessageID: "msg_u_05",
      alreadyIncludedIDs: new Set(["msg_u_01", "msg_u_05"]),
      maxMessages: 2,
    })
    expect(retained.map((m) => ({ id: m.info.id, text: (m.parts[0] as Message.TextPart).text }))).toEqual([
      { id: "msg_u_03", text: "Correction A: switch region to eu-west" },
      { id: "msg_u_04", text: "Correction B: keep read-only permissions" },
    ])
  })

  test("spare compaction space preserves long attachment batches in place after reserving older user text", () => {
    const info = { id: "msg_batch", sessionID: "ses_images", role: "user" as const, author: "user" as const,
      agent: "chat", model: target, time: { created: 20 } }
    const prior = { ...info, id: "msg_prior", time: { created: 10 } }
    const correction: Message.TextPart = { type: "text", id: "prt_correction", sessionID: info.sessionID,
      messageID: prior.id, text: "Use the original order." }
    const caption: Message.TextPart = { ...correction, id: "prt_caption", messageID: info.id, text: "Received." }
    const files = Array.from({ length: 10 }, (_, i): Message.FilePart => ({
      type: "file", id: `prt_file_${i}`, sessionID: info.sessionID, messageID: info.id,
      filename: "warehouse-shipping-record-".repeat(5) + ".png", mime: "image/png",
      url: `/attachment/prj_images/${String(i).repeat(64)}.png`, presentation: "attachment-index",
    }))
    const chronological = [
      { info: prior, parts: [correction] },
      { info, parts: [...files.slice(0, 8), caption, ...files.slice(8)] },
    ]
    const select = (maxTotalChars?: number) => CompactionRetainedUsers.select({
      chronological, cutoffMessageID: info.id, alreadyIncludedIDs: new Set(), maxTotalChars,
    })
    expect(select()).toEqual(chronological)
    const fileChars = `[Attached file index 1: ${files[0]!.filename} — image/png — read/write: attachment:prt_file_0/file/0 — link: ${files[0]!.url}]`.length
    const nine = correction.text.length + caption.text.length + 9 * fileChars
    expect(select(nine)).toEqual([chronological[0], { info, parts: [...files.slice(0, 8), caption, files[8]] }])
    expect(select(nine - 1)).toEqual([chronological[0], { info, parts: [...files.slice(0, 8), caption] }])
    const ten = nine + `[Attached file index 10: ${files[9]!.filename} — image/png — read/write: attachment:prt_file_9/file/0 — link: ${files[9]!.url}]`.length
    expect(select(ten - 1)).toEqual(select(nine))
    expect(select(ten)).toEqual(chronological)
  })

  test("retains complete attachment-only inputs and bounds mixed inputs by rendered index length", () => {
    const info = { id: "msg_files", sessionID: "ses_images", role: "user" as const, author: "user" as const,
      agent: "chat", model: target, time: { created: 10 } }
    const file: Message.FilePart = { type: "file", id: "prt_image", sessionID: info.sessionID, messageID: info.id,
      filename: "核对.png", mime: "image/png", url: "/attachment/prj_images/ticket.png", presentation: "attachment-index" }
    const text: Message.TextPart = { type: "text", id: "prt_text", sessionID: info.sessionID, messageID: info.id,
      text: "核对首尾🙂".repeat(200) }
    const select = (parts: Message.Part[]) => CompactionRetainedUsers.select({
      chronological: [{ info, parts }], cutoffMessageID: info.id, alreadyIncludedIDs: new Set(), maxMessageChars: 420,
    })[0]!
    expect(select([file])).toEqual({ info, parts: [file] })
    const index = "[Attached file index 1: 核对.png — image/png — /attachment/prj_images/ticket.png]"
    expect(select([file, text]).parts).toEqual([
      file, { ...text, text: CompactionRetainedUsers.boundText(text.text, 420 - index.length) },
    ])
  })

  test("long interleaved descriptions keep short corrections next to their own renamed images", () => {
    const info: Message.User = { id: "msg_notes", sessionID: "ses_images", role: "user", author: "user",
      agent: "coding", model: target, time: { created: 1 } }
    const base = { sessionID: info.sessionID, messageID: info.id }
    const url = `/attachment/prj_images/${"b".repeat(64)}.png`
    const parts: Message.Part[] = ["first", "revised", "renamed"].flatMap((key, i) => [
      { ...base, id: "prt_body_" + key, type: "text" as const, text: key + " detail ".repeat(400) + " end " + key },
      { ...base, id: "prt_file_" + key, type: "file" as const, filename: key + ".png", mime: "image/png", url },
      { ...base, id: "prt_label_" + key, type: "text" as const, text: "Use the preceding image for card " + i,
        kind: "user_content" as const, source: "user" as const, metadata: { position: i } },
    ])
    const [selected] = CompactionRetainedUsers.select({
      chronological: [{ info, parts }], cutoffMessageID: info.id, alreadyIncludedIDs: new Set(),
    })
    expect(selected!.parts.map(part => part.id)).toEqual(parts.map(part => part.id))
    const sizes: number[] = []
    for (const [index, key] of ["first", "revised", "renamed"].entries()) {
      const [body, file, caption] = selected!.parts.slice(index * 3, index * 3 + 3)
      if (body?.type !== "text" || file?.type !== "text") throw new Error("Expected a bounded description and image reference")
      expect(body.text.startsWith(key)).toBe(true)
      expect(body.text.endsWith(" end " + key)).toBe(true)
      expect(body.text).toContain(CompactionRetainedUsers.OMITTED_MARKER)
      sizes.push(body.text.length)
      expect(file.text).toContain(`attachment:prt_file_${key}/file/0`)
      expect(caption).toEqual(parts[index * 3 + 2])
    }
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1)
    expect(selected!.parts.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0))
      .toBe(CompactionRetainedUsers.MAX_MESSAGE_CHARS)
  })

  test.each([true, false])("an attachment-only turn uses spare budget after an older correction (manual=%s)", manual => {
    const info: Message.User = { id: "msg_only", sessionID: "ses_images", role: "user", author: "user",
      agent: "coding", model: target, time: { created: 2 } }
    const file: Message.FilePart = { id: "prt_only", sessionID: info.sessionID, messageID: info.id, type: "file",
      filename: "revision-".repeat(24) + ".png", mime: "image/png", url: `/attachment/prj_images/${"a".repeat(64)}.png`,
      ...(manual ? { presentation: "attachment-index" as const } : {}) }
    const correction: Message.WithParts = {
      info: { ...info, id: "msg_correction", time: { created: 1 } },
      parts: [{ id: "prt_correction", sessionID: info.sessionID, messageID: "msg_correction", type: "text", text: "Keep the prior units." }],
    }
    const select = (maxTotalChars: number) => CompactionRetainedUsers.select({
      chronological: [correction, { info, parts: [file] }], cutoffMessageID: info.id,
      alreadyIncludedIDs: new Set(), maxMessageChars: 160, maxTotalChars,
    })
    expect(select(220)).toEqual([correction])
    const accepted = select(800)
    expect(accepted.map(message => message.info.id)).toEqual(["msg_correction", info.id])
    expect(accepted[1]!.parts).toMatchObject([{ id: file.id, type: manual ? "file" : "text" }])
    expect(accepted[0]).toEqual(correction)
  })

  test("compaction segments preserve upload positions and distinct access to shared originals", () => {
    const url = `/attachment/prj_images/${"a".repeat(64)}.png`
    const rows = ["first", "second"].map((key, i): Message.WithParts => {
      const info = { id: "msg_" + key, sessionID: "ses_images", role: "user" as const, author: "user" as const,
        agent: "chat", model: target, time: { created: i + 1 } }
      const base = { sessionID: info.sessionID, messageID: info.id }
      const image: Message.FilePart = { ...base, id: "prt_" + key, type: "file", presentation: "attachment-index",
        filename: "A&B.png", mime: "image/png", url }
      return { info, parts: [
        image,
        { ...base, id: "prt_note_" + key, type: "text", text: "Compare these originals" },
        { ...image, id: image.id + "_again", filename: i === 0 ? "A&B.png" : "B.png" },
      ] }
    })
    const options = { system: [], promptText: "Continue", maxTokens: 10_000 }
    const render = (messages: Message.WithParts[]) => SessionCompaction.TestHooks.createCompactionTranscript(messages)
      .render({ ...options, expandFields: false })
    const chunks = SessionCompaction.TestHooks.createCompactionTranscript(rows).partition({
      ...options, maxTokens: render([rows[0]!]).totalTokens,
    })
    expect(chunks.map(chunk => chunk.length)).toEqual([1, 1])
    const indexes = chunks.map(chunk => {
      const body = SessionCompaction.TestHooks.renderTranscript(chunk, options).messages[0]!.content
      return JSON.stringify(body).match(/\[Attached file index [^\]]+\]/g)
    })
    expect(indexes).toEqual([
      [
        `[Attached file index 1: A&amp;B.png — image/png — read/write: attachment:prt_first/file/0 — link: ${url}]`,
        `[Attached file index 2: A&amp;B.png — image/png — read/write: attachment:prt_first_again/file/0 — link: ${url}]`,
      ],
      [
        `[Attached file index 1: A&amp;B.png — image/png — read/write: attachment:prt_second/file/0 — link: ${url}]`,
        `[Attached file index 2: B.png — image/png — read/write: attachment:prt_second_again/file/0 — link: ${url}]`,
      ],
    ])
  })

  test("compaction file records distinguish typed image revisions and keep manual numbering separate", () => {
    const first = `/attachment/prj_images/${"a".repeat(64)}.png`
    const revision = `/attachment/prj_images/${"b".repeat(64)}.png`
    const rows = [[first], [revision, first]].map((urls, turn): Message.WithParts => {
      const info = { id: "msg_" + turn, sessionID: "ses_images", role: "user" as const, author: "user" as const,
        agent: "coding", model: target, time: { created: turn + 1 } }
      const file = { type: "file" as const, messageID: info.id, sessionID: info.sessionID, mime: "image/png", filename: "design.png" }
      return { info, parts: [
        ...urls.map((url, index) => ({ ...file, url, id: `prt_image_${turn}_${index}` })),
        { ...file, id: `prt_upload_${turn}`, url: first, presentation: "attachment-index" },
      ] }
    })
    const options = { system: [], promptText: "Continue", maxTokens: 10_000 }
    const one = SessionCompaction.TestHooks.createCompactionTranscript(rows.slice(0, 1)).render(options)
    const chunks = SessionCompaction.TestHooks.createCompactionTranscript(rows)
      .partition({ ...options, maxTokens: one.totalTokens })
    expect(chunks.map(chunk => chunk.length)).toEqual([1, 1])
    const records = chunks.flatMap((chunk, turn) => {
      const body = SessionCompaction.TestHooks.renderTranscript(chunk, options).messages[0]!.content
      const text = (body[0] as { text: string }).text
      expect(text).toContain(`[Attached file index 1: design.png — image/png — read/write: attachment:prt_upload_${turn}/file/0 — link: ${first}]`)
      return Array.from(text.matchAll(/<file mime="image\/png" filename="design.png">([^<]+)<\/file>/g), match => JSON.parse(match[1]!))
    })
    expect(records).toEqual([
      { source: "attachment", url: first, locator: "attachment:prt_image_0_0/file/0" },
      { source: "attachment", url: revision, locator: "attachment:prt_image_1_0/file/0" },
      { source: "attachment", url: first, locator: "attachment:prt_image_1_1/file/0" },
    ])
    const second = rows[1]!
    const select = (budget: number) => CompactionRetainedUsers.select({
      chronological: [second], cutoffMessageID: second.info.id, alreadyIncludedIDs: new Set(), maxTotalChars: budget,
    })[0]!.parts
    const notes = [0, 1].map(i =>
      `[model-image-input] Image "design.png"; read/write: attachment:prt_image_1_${i}/file/0 (original reference only)`)
    const both = notes.join("").length
    expect(select(both - 1)).toMatchObject([{ id: "prt_image_1_0", type: "text", text: notes[0] }])
    expect(select(both)).toMatchObject(notes.map((text, i) => ({ id: `prt_image_1_${i}`, type: "text", text })))
    expect(select(2000).map(p => p.id)).toEqual(second.parts.map(p => p.id))
  })

  test("document and media references keep their positions across transcript and retained-user budgets", () => {
    const info: Message.User = { id: "msg_files", sessionID: "ses_files", role: "user", author: "user",
      agent: "coding", model: target, time: { created: 1 } }
    const parts = ["application/pdf", "audio/wav", "video/mp4", "application/zip"].map((mime, i): Message.FilePart => ({
      id: `prt_file_${i}`, messageID: info.id, sessionID: info.sessionID, type: "file", mime,
      url: `/attachment/prj_files/${String(i).repeat(64)}.${mime.split("/")[1]}`, filename: `input-${i}`,
    }))
    const chronological = [{ info, parts }]
    const body = SessionCompaction.TestHooks.createCompactionTranscript(chronological)
      .render({ system: [], promptText: "Continue", maxTokens: 10_000 }).messages[0]!.content
    const text = (body[0] as { text: string }).text
    const records = Array.from(text.matchAll(/<file [^>]+>([^<]+)<\/file>/g), match => JSON.parse(match[1]!))
    expect(records).toEqual(parts.map(p => ({ source: "attachment", url: p.url, locator: `attachment:${p.id}/file/0` })))
    const notes = parts.map(p => `[Attached ${p.mime}] "${p.filename}"; read/write: attachment:${p.id}/file/0 (original reference only)`)
    const select = (budget: number) => CompactionRetainedUsers.select({
      chronological, cutoffMessageID: info.id, alreadyIncludedIDs: new Set(), maxTotalChars: budget,
    })[0]!.parts
    expect(select(notes.join("").length)).toMatchObject(notes.map((text, i) => ({ id: parts[i]!.id, type: "text", text })))
    expect(select(notes[0]!.length + notes[1]!.length - 1)).toMatchObject([{ id: parts[0]!.id, type: "text", text: notes[0] }])
  })

  test("transcript keeps quoted JSON in text and references only exact file versions", () => {
    const info: Message.Assistant = {
      id: "msg_reply", sessionID: "ses_text", role: "assistant", author: "chat", agent: "chat",
      parentID: "msg_user", ...target, time: { created: 1, completed: 4 }, path: { cwd: ".", root: "." },
      cost: 0, tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const before = 'const title = "北区";\n'.repeat(12)
    const after = 'const title = "南区";\n'.repeat(12)
    const comparison = { file: "name.js", comparisonKind: "text", before, after }
    const render = (input: Record<string, string>, filediff = comparison) => {
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript([{ info, parts: [{
        id: "prt_call", messageID: info.id, sessionID: info.sessionID, type: "tool",
        tool: "content" in input ? "write" : "edit", callID: 'c&"1',
        state: { status: "completed", input, output: 'saved "name.js" <ok> & ]]>', title: "save",
          metadata: { filediff }, time: { start: 2, end: 3 } },
      }] }])
      const body = transcript.render({ system: [], promptText: "continue", maxTokens: 5000 }).messages[0]!.content
      const text = (body[0] as { text: string }).text
      expect(text.match(/<tool [^>]*>/)?.[0]).toBe(
        '<tool part_id="prt_call" call_id="c&amp;&quot;1" name="' + ("content" in input ? "write" : "edit") + '" status="completed">',
      )
      expect(text.split("<output>")[1]!.split("</output>")[0]).toBe('saved "name.js" &lt;ok&gt; &amp; ]]&gt;')
      expect(JSON.parse(text.split("<input>")[1]!.split("</input>")[0]!)).toEqual(input)
      return JSON.parse(text.split("<metadata>")[1]!.split("</metadata>")[0]!).state.filediff
    }
    const reference = (location: string) => ({ kind: "compaction_repeated_tool_field", location })
    expect(render({ content: after })).toEqual({ ...comparison, after: reference("input.content") })
    expect(render({ oldString: before, newString: after })).toEqual({
      ...comparison, before: reference("input.oldString"), after: reference("input.newString"),
    })
    expect(render({ content: after.trimEnd() })).toEqual(comparison)
    expect(render({ oldString: "北区", newString: "南区" })).toEqual(comparison)
    const short = { ...comparison, after: "ok" }
    expect(render({ content: "ok" }, short)).toEqual(short)
    expect(comparison).toEqual({ file: "name.js", comparisonKind: "text", before, after })
  })

  test("compaction represents exact duplicate tool fields once and preserves divergent receipts", () => {
    const command = "inspect --source " + "输入".repeat(100)
    const output = "原始结果".repeat(70)
    const files = [{ diff: "one".repeat(84) }, { diff: "二".repeat(106) }]
    const diff = files.map(file => file.diff + "\n").join("")
    const metadata = { command, output, files, diff }
    const info: Message.Assistant = {
      id: "msg_reply", sessionID: "ses_attachments", role: "assistant", author: "chat", agent: "chat",
      parentID: "msg_user", ...target, time: { created: 1, completed: 4 }, path: { cwd: ".", root: "." },
      cost: 0, tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const render = (state: typeof metadata, pruned?: string) => {
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript([{ info, parts: [{
        id: "prt_call", messageID: info.id, sessionID: info.sessionID, type: "tool", tool: "run_script", callID: "call",
        state: { status: "completed", input: { command }, output, title: "inspect", metadata: state, time: { start: 2, end: 3 } },
      }] }], pruned === undefined ? new Map() : new Map([["prt_call", pruned]]))
      const body = transcript.render({ system: [], promptText: "continue", maxTokens: 5000 }).messages[0]!.content
      const text = (body[0] as { text: string }).text
      const element = (name: string) => text.split("<" + name + ">")[1]!.split("</" + name + ">")[0]!.replaceAll("&quot;", '"')
      return { command: JSON.parse(element("input")).command, output: element("output"), state: JSON.parse(element("metadata")).state }
    }
    const reference = (location: string) => ({ kind: "compaction_repeated_tool_field", location })
    expect(render(metadata)).toEqual({ command, output, state: {
      files, command: reference("input.command"), output: reference("output"),
      diff: reference("metadata.state.files[*].diff + LF per file"),
    } })
    const changed = { command: command + "!", output: output + "!", files, diff: diff.slice(0, -1) }
    expect(render(changed).state).toEqual(changed)
    expect(render(metadata, "kept page").state.output).toBe(output)
    expect(metadata).toEqual({ command, output, files, diff })
  })

  test("a report reference always resolves to the complete result at the minimum transcript budget", () => {
    const info: Message.Assistant = {
      id: "msg_report", sessionID: "ses_report", role: "assistant", author: "chat", agent: "coding",
      parentID: "msg_user", ...target, time: { created: 1, completed: 4 }, path: { cwd: ".", root: "." },
      cost: 0, tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const report = { label: "色板".repeat(100), regions: [{ x: 5, y: 3, width: 48, height: 17 }] }
    const render = (metadata: Record<string, unknown>, output = JSON.stringify(metadata), pruned?: string) => {
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript([{ info, parts: [{
        id: "prt_report", messageID: info.id, sessionID: info.sessionID, type: "tool", tool: "measure", callID: "r",
        state: { status: "completed", input: {}, output, title: "measure", metadata, time: { start: 2, end: 3 } },
      }] }], pruned === undefined ? undefined : new Map([["prt_report", pruned]]))
      const request = transcript.render({ system: [], promptText: "continue", maxTokens: 5000, expandFields: false })
      const text = (request.messages[0]!.content[0] as { text: string }).text
      return {
        state: JSON.parse(text.split("<metadata>")[1]!.split("</metadata>")[0]!).state,
        output: JSON.parse(text.split("<output>")[1]!.split("</output>")[0]!),
      }
    }
    expect(render(report)).toEqual({
      state: report, output: { kind: "compaction_repeated_tool_field", location: "metadata.state", indent: 0 },
    })
    const different = { ...report, regions: [{ ...report.regions[0], x: 6 }] }
    expect(render(report, JSON.stringify(different))).toEqual({ state: report, output: different })
    expect(render(report, JSON.stringify(report, null, 4)).output).toEqual(report)
    expect(render({ width: 16 }).output).toEqual({ width: 16 })
    expect(render(report, undefined, "read page 2").output).toEqual({ kind: "tool_context_pruned", text: "read page 2" })
    expect(render({ ...report, truncated: true, outputPath: "full.json" }).output)
      .toMatchObject({ kind: "truncated_tool_output", outputPath: "full.json" })
    const large = { label: "字".repeat(4000) }
    expect(render(large)).toMatchObject({
      state: { label: { kind: "compaction_large_text", chars: large.label.length } },
      output: { kind: "compaction_large_text", chars: JSON.stringify(large).length },
    })
  })

  test.each(["transcript", "prefix", "memory", "memory-disabled", "background", "background-disabled", "fork", "fork-text", "fork-quoted", "fork-large", "fork-restricted", "switch", "permission"] as const)("accepted high-usage compaction preserves corrections and verifies the selected media once (%s)", async mode => {
    type WireRequest = {
      messages: Array<{ role: string; content: string }>
      tools: Array<{ function: { name: string } }>
      tool_choice?: string
    }
    const requests: WireRequest[] = []
    const withPrefix = mode !== "transcript"
    const background = mode === "background" || mode === "background-disabled"
    const reusePrefix = mode === "prefix" || mode === "fork" || mode === "memory" || mode === "background"
    const fork = mode === "fork" || mode.startsWith("fork-")
    const summaryText = "Verified single-step summary: region switched to eu-west; continue read-only checks."
    // Quotes alone no longer expand the transcript. Dense tags still can
    // cost more than replaying a small inherited system and tool table.
    const firstReply = mode === "fork-quoted"
      ? '<service name="audit" status="ready"/>\n'.repeat(900)
      : fork && mode !== "fork-text"
        ? '<service name="audit" status="ready"><run/><stop/></service>\n'.repeat(900)
        : "Detailed staging log. ".repeat(1_500)
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as WireRequest
        requests.push(body)
        const event = (delta: unknown, finish: string | null) =>
          `data: ${JSON.stringify({
            id: `single-step-${requests.length}`,
            object: "chat.completion.chunk",
            created: 1,
            model: target.modelID,
            choices: [{ index: 0, delta, finish_reason: finish }],
            // Above the automatic compaction threshold, inside the model context.
            ...(finish ? { usage: { prompt_tokens: 232_000, completion_tokens: 25, total_tokens: 232_025 } } : {}),
          })}\n\n`
        return new Response(
          event({ role: "assistant", content: withPrefix && requests.length === 1 ? firstReply : summaryText }, null) +
            event({}, "stop") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })
    try {
      await using project = await memoryProject("single-step-compaction")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            small_model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            compaction: { tail_turns: 0, max_context_tokens: 256_000 },
            provider: {
              [target.providerID]: {
                name: "Single-Step Local",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Compactor",
                    tool_call: true,
                    modalities: { input: ["text", "image"], output: ["text"] },
                    limit: { context: 256_000, output: 16_000 },
                  },
                },
              },
            },
          })

          await registerAuditPolicy()
          let session = await Session.create({ kind: "assistant", title: "Single-step streaming compaction" })
          const model = await Provider.getModel(target.providerID, target.modelID)
          const anchor = await persistUser(session.id, "Initial requirement: audit eu-central staging cluster.")
          if (withPrefix) {
            if (background) {
              const directory = path.join(project.path, ".opencorvus")
              await fs.mkdir(directory, { recursive: true })
              await fs.writeFile(path.join(directory, "MEMORY.md"), "Review all staging ticket references.")
            }
            const context = (memoryToolAvailable: boolean) => SessionLoop.TestHooks.projectMemoryContext({
              sessionID: session.id, projectID: session.projectID, memoryToolAvailable,
            })
            const injected = background ? await context(false) : undefined
            const memory = mode === "memory" || mode === "memory-disabled" ? {
              key: SystemPrompt.projectMemoryWindow({
                sessionID: session.id, projectID: session.projectID, config: await Config.get(),
              })!.key,
              text: "## Global USER_MEMORY.MD\n\nList follow-up tasks first.",
            } : undefined
            const stream = await LLM.stream({
              sessionID: session.id,
              user: anchor.info,
              agentID: "chat",
              agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat")),
              model,
              system: [mode === "fork-large" ? "Keep audit evidence. ".repeat(2500) : "Keep audit evidence.",
                ...(injected ? [injected.text] : memory ? [memory.text] : [])],
              projectMemorySource: injected?.source ?? memory,
              messages: await Message.toModelMessages([{ info: anchor.info, parts: [anchor.part] }], model),
              tools: {
                read: tool({ description: "Read audit evidence.", inputSchema: z.object({ filePath: z.string() }) }),
              },
              abort: AbortSignal.timeout(20_000),
            })
            expect(await stream.text).toBe(firstReply)
            SystemPrompt.clearSession(session.id)
            expect(SystemPrompt.activePrefix(session.id)?.system0).toBe(requests[0].messages[0].content)
            expect(requests[0].tools.map(item => item.function.name)).toEqual(["read"])
            expect(Object.keys(SystemPrompt.activePrefix(session.id)!.tools)).toEqual(["read"])
            if (memory) expect(SystemPrompt.activePrefix(session.id)?.projectMemoryRange?.length).toBe(memory.text.length)
            if (background) {
              expect(requests[0].messages[0].content).toContain("Review all staging ticket references.")
              expect(SystemPrompt.activePrefix(session.id)?.projectMemoryRange?.length).toBeGreaterThan(0)
              expect((await context(true)).text).toContain("rollout_read")
              if (mode === "background-disabled") {
                await Config.updateProjectPatch({ experimental: { memory: { auto_inject: false } } })
              }
            }
            if (mode === "memory-disabled") {
              await Config.updateProjectPatch({ experimental: { memory: { global_enabled: false } } })
            }
          }
          const reply = await persistAssistant(session.id, anchor.info.id, project.path, firstReply)
          let anchorID = anchor.info.id
          if (fork) {
            session = await Session.fork({ sessionID: session.id, throughMessageID: reply.id })
            anchorID = (await Session.messages({ sessionID: session.id }))[0]!.info.id
            expect(SystemPrompt.activePrefix(session.id)?.system0).toBe(requests[0].messages[0].content)
          }
          const correctionText = "User correction: switch target to eu-west and keep permissions strictly read-only."
          const correction = await persistUser(session.id, correctionText)
          const uploads: Message.Part[] = []
          const urls: string[] = []
          for (const background of ["#248aca", "#a21076"]) {
            const bytes = await sharp({ create: { width: 12, height: 8, channels: 3, background } }).png().toBuffer()
            const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "receipt.png")
            urls.push(ref.url)
            uploads.push(await Session.updatePart({
              id: Identifier.ascending("part"), sessionID: session.id, messageID: correction.info.id,
              type: "file", filename: "receipt.png", mime: ref.mime, url: ref.url, presentation: "attachment-index",
            }))
          }
          await persistAssistant(session.id, correction.info.id, project.path, "Expanded audit rows. ".repeat(1_500))
          const latest = await persistUser(session.id, "Proceed with the remaining audit checks.",
            mode === "switch" ? { read: false } : undefined)
          if (mode === "switch") {
            expect((await Session.messages({ sessionID: session.id })).at(-1)?.info).toMatchObject({ tools: { read: false } })
          }
          if (mode === "permission" || mode === "fork-restricted") {
            const permission = [{ permission: "read", pattern: "*", action: "deny" as const }]
            await Session.setPermission({ sessionID: session.id, permission })
            expect((await Session.get(session.id)).permission).toEqual(permission)
          }
          const evidence = await Session.updatePart({
            id: Identifier.ascending("part"), messageID: latest.info.id, sessionID: session.id,
            type: "file", filename: "evidence.png", mime: "image/png", url: urls[0]!,
          })

          const control = await SessionCompaction.create({
            sessionID: session.id,
            source: latest.info,
            auto: true,
            model: target,
          })
          using reads = spyOn(AttachmentStore, "readVerifiedReference")
          const outcome = await SessionLoop.TestHooks.executeCompactionControl({
            control,
            sessionID: session.id,
            run: async () =>
              SessionCompaction.process({
                sessionID: session.id,
                parentID: latest.info.id,
                abort: AbortSignal.timeout(20_000),
                auto: true,
                model: target,
                prefixContext: SystemPrompt.activePrefix(session.id),
              }),
          })

          expect(outcome).toBe("continue")
          expect(requests).toHaveLength(withPrefix ? 2 : 1)
          const summary = requests.at(-1)
          if (!summary) throw new Error("Expected the compaction summary request")
          expect(summary).toMatchObject({ stream: true, model: target.modelID })
          const uploadIndexes = urls.map((url, index) =>
            `[Attached file index ${index + 1}: receipt.png — image/png — read/write: attachment:${uploads[index]!.id}/file/0 — link: ${url}]`)
          expect(JSON.stringify(summary.messages).match(/\[Attached file index [^\]]+\]/g)?.slice()).toEqual(uploadIndexes)
          const revision = withPrefix && !reusePrefix ? 2 : 1
          expect({
            revisions: summary.messages[0].content.match(/Audit policy revision \d+\./g),
            tools: summary.tools?.map(item => item.function.name) ?? [],
          }).toEqual({
            revisions: [`Audit policy revision ${revision}.`],
            tools: reusePrefix ? ["read"] : [],
          })
          if (reusePrefix) {
            expect(summary.tools).toEqual(requests[0].tools)
            expect(summary.tool_choice).toBe("none")
            const messages = summary.messages
            expect(messages.slice(0, 2)).toMatchObject([
              requests[0].messages[0],
              { role: "user", content: "Initial requirement: audit eu-central staging cluster." },
            ])
            expect(messages.at(-2)?.content).toMatchObject([
              { type: "text", text: "Proceed with the remaining audit checks." },
              { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } },
              { type: "text", text: `[model-image-input] Image "evidence.png"; read/write: attachment:${evidence.id}/file/0` },
            ])
          } else {
            expect(JSON.stringify(summary.messages)).toContain("<compaction-projection>")
          }
          expect(reads.mock.calls.map(([input]) => input.url)).toEqual([urls[0]!])
          expect(SessionControl.get(control.id)?.status).toBe("consumed")

          const summaryID = SessionControl.get(control.id)!.payload.result_summary_message_id as string
          expect(await MessageStore.parts(summaryID)).toEqual(expect.arrayContaining([
            expect.objectContaining({ type: "step-finish", reason: "stop", tokens: expect.objectContaining({ total: 232_025 }) }),
            expect.objectContaining({ type: "compaction", auto: true }),
          ]))
          expect(await SessionMemory.read(session.id)).toMatchObject({
            sourceMessageID: summaryID,
            content: summaryText,
          })

          const projected = await Message.filterCompacted(MessageStore.stream(session.id))
          expect(projected.map((m) => ({ id: m.info.id, role: m.info.role }))).toEqual([
            { id: anchorID, role: "user" },
            { id: correction.info.id, role: "user" },
            { id: latest.info.id, role: "user" },
            { id: summaryID, role: "assistant" },
          ])
          expect(projected[1]!.parts).toEqual([
            expect.objectContaining({
              id: correction.part.id,
              type: "text",
              text: correctionText,
            }),
            ...uploads,
          ])
          const [replayed] = await Message.toModelMessages([projected[1]!], model)
          expect(replayed?.content).toEqual([
            { type: "text", text: correctionText },
            ...uploadIndexes.map(text => ({ type: "text" as const, text })),
          ])
          const media = projected[2]!.parts.filter(part => part.type === "file")
          expect(media.map(part => part.url)).toEqual([urls[0]!])
          const textOnly = await Message.toModelProjection(
            [projected[1]!, { info: latest.info, parts: media }],
            { ...model, capabilities: { ...model.capabilities, input: { ...model.capabilities.input, image: false } } },
          )
          expect(textOnly).toMatchObject({
            lastUserID: latest.info.id,
            messages: [replayed, { role: "user", content: [{
              type: "text",
              text: `[model-image-input] Image "evidence.png"; read/write: attachment:${evidence.id}/file/0 (original reference only; this model does not support image input)`,
            }] }],
          })
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 90_000)

  function foldResponse(index: number, text: string, finishReason = "stop") {
    const event = (delta: unknown, finish: string | null) =>
      `data: ${JSON.stringify({
        id: `fold-${index}`,
        object: "chat.completion.chunk",
        created: 1,
        model: target.modelID,
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`
    return new Response(
      event({ role: "assistant", content: text }, null) + event({}, finishReason) + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    )
  }

  test("a compact mixed-script transcript fits four exact turns per streamed segment", async () => {
    await using project = await memoryDirectory()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, target, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Review invoices" })
        const history: Message.WithParts[] = []
        for (let i = 0; i < 16; i++) {
          const user = await persistUser(session.id, `发票编号 ${String(i).padStart(2, "0")} 🙂\n"Audit" <root> & C:\\review`)
          history.push(await MessageStore.get({ sessionID: session.id, messageID: user.info.id }))
        }
        const system = ["Keep each invoice number."]
        const chunkFoldPrompt = "Summarize invoices."
        const promptText = chunkFoldPrompt + "\n(Chronological segment 1 of 3)"
        const size = (rows: Message.WithParts[]) => SessionCompaction.TestHooks.createCompactionTranscript(rows)
          .render({ system, promptText, maxTokens: 0, expandFields: false }).totalTokens
        const maxTokens = size(history.slice(0, 4))
        expect(size(history.slice(0, 5))).toBeGreaterThan(maxTokens)
        using coverage = spyOn(CompactionCoverage, "coveredDiagnostics")
        const transcript = SessionCompaction.TestHooks.createCompactionTranscript(history)
        const chunks = transcript.partition({ system, promptText: chunkFoldPrompt, maxTokens })
        const agent = await HelperAgentRegistry.get("compaction", { config: await Config.get() })
        await SessionCompaction.TestHooks.foldCompactionChunksBounded({
          assistantMessageID: Identifier.ascending("message"),
          chunks: chunks.slice(0, -1), system, chunkFoldPrompt,
          maxTokens, user: history[0]!.info as Message.User,
          agentID: agent.name, agent: sessionRuntimeFromNativeAgent(agent), abort: AbortSignal.timeout(30_000),
          sessionID: session.id, model: await Provider.getModel(target.providerID, target.modelID),
        })
        const received = provider.promptRequests().map(request => {
          const { messages } = request.body as { messages: { role: string; content: string }[] }
          const packet = RequestBudget.estimate({
            system: [messages[0]!.content],
            messages: messages.slice(1).map(({ content }) => ({ role: "user", content: [{ type: "text", text: content }] })),
          })
          expect(packet.totalTokensEst).toBe(maxTokens)
          return messages.slice(1, -1).map(message => message.content.match(/发票编号 (\d+)/)?.[1]).join(" ")
        })
        expect({ sizes: chunks.map(chunk => chunk.length), received: received.sort() }).toEqual({
          sizes: [4, 4, 4, 4], received: ["00 01 02 03", "04 05 06 07", "08 09 10 11"],
        })
        expect(chunks.flat().map(row => row.id)).toEqual(history.map(row => row.info.id))
        expect(coverage.mock.calls.map(([rows]) => rows.length)).toEqual([16])
        const singletons = transcript.partition({ system, promptText: chunkFoldPrompt, maxTokens: 1 })
        expect(singletons.map(group => group.map(row => row.id))).toEqual(history.map(row => [row.info.id]))
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test.each(["hierarchy", "ordered", "merge", "tight merge", "short correction", "partial merge", "empty", "cancelled"] as const)("streamed segments retain order and original omissions (%s)", async mode => {
    const ready = Promise.withResolvers<void>()
    const later = Promise.withResolvers<void>()
    const owner = new AbortController()
    const cancellation = new Error("Stop the three active segment requests")
    const disconnected: number[] = []
    const drained = Promise.withResolvers<void>()
    if (mode === "cancelled") {
      owner.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
    }
    const order: number[] = []
    let active = 0
    let peak = 0
    const head = "a".repeat(4198) + "  "
    const tail = "  " + "b".repeat(1798)
    const omitted = "材料🙂".repeat(2500)
    const correction = "a".repeat(4137) + "net=7" + "b".repeat(1778)
    const merging = mode === "hierarchy" || mode === "merge" || mode === "tight merge" || mode === "partial merge" || mode === "short correction"
    const fill = mode === "tight merge" ? 15_000 : 7_000
    const maxTokens = mode === "hierarchy" ? 900 : mode === "tight merge" ? 2_400 : mode === "short correction" ? 6_040 : 8_000
    const mergeInputs: Array<{ role: string; content: string }[]> = []
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        const body = await request.json() as { stream: boolean; messages: (typeof mergeInputs)[number] }
        const payload = JSON.stringify(body.messages)
        expect(body.stream).toBe(true)
        if (payload.includes("Consolidate these ordered chronological segment digests")) {
          mergeInputs.push(body.messages)
          return foldResponse(5, "Combined ordered checkpoint", mode === "partial merge" ? "length" : "stop")
        }
        const index = Number(payload.match(/Payload (\d)/)?.[1])
        peak = Math.max(peak, ++active)
        if (active === 3) {
          if (mode === "cancelled") owner.abort(cancellation)
          ready.resolve()
        }
        await ready.promise
        if (mode === "empty" && index !== 2) {
          if (!request.signal.aborted) {
            await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }))
          }
          disconnected.push(index)
          if (disconnected.length === 2) drained.resolve()
          return new Response(null)
        }
        if (index === 1) await later.promise
        order.push(index)
        if (index !== 1) later.resolve()
        active--
        if (mode === "empty" && index === 2) return foldResponse(index, "  ")
        if (mode === "short correction" && index === 1) return foldResponse(index, correction)
        if (merging) return foldResponse(index, `Digest ${index} ` + "x".repeat(fill) + ` End ${index}`)
        return foldResponse(index, index === 1 ? head + omitted + tail : `Digest ${index}`)
      },
    })
    try {
      await using project = await memoryDirectory()
      await configurePermissionProject(project.path, target, `http://127.0.0.1:${server.port}/v1`)
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Concurrent summary" })
        const history: Message.WithParts[] = []
        for (let i = 1; i <= 4; i++) {
          const user = await persistUser(session.id, "Payload " + i)
          history.push(await MessageStore.get({ sessionID: session.id, messageID: user.info.id }))
        }
        const chunks = SessionCompaction.TestHooks.createCompactionTranscript(history)
          .partition({ system: [], promptText: "Summarize segment", maxTokens: 1 })
        const agent = await HelperAgentRegistry.get("compaction", { config: await Config.get() })
        const assistantMessageID = Identifier.ascending("message")
        const pending = SessionCompaction.TestHooks.foldCompactionChunksBounded({
          assistantMessageID,
          chunks: mode === "hierarchy" ? Array.from({ length: 164 }, (_, i) => chunks[i % 4]!) : chunks,
          system: ["Summarize evidence."], chunkFoldPrompt: "Summarize segment",
          maxTokens, user: history[0]!.info as Message.User,
          agentID: agent.name, agent: sessionRuntimeFromNativeAgent(agent),
          abort: mode === "cancelled" ? owner.signal : AbortSignal.timeout(30_000),
          sessionID: session.id, model: await Provider.getModel(target.providerID, target.modelID),
        })
        if (mode === "cancelled") {
          await expect(pending).rejects.toMatchObject({ name: "LLMActivityAbortedError", cause: cancellation })
          expect(peak).toBe(3)
          return
        }
        if (mode === "empty") {
          await expect(pending).rejects.toMatchObject({
            name: "CompactionContinuationMissingError",
            data: { sessionID: session.id, assistantMessageID, message: "Compaction chunk fold stream completed without summary text" },
          })
          await drained.promise
          expect(disconnected.toSorted()).toEqual([1, 3])
          return
        }
        if (mode === "partial merge") {
          await expect(pending).rejects.toMatchObject({
            name: "CompactionSummaryInvalidError", data: { reason: "incomplete", finish: "length" },
          })
          return
        }
        const renderDigest = await pending
        const folded = renderDigest?.()
        expect(peak).toBe(3)
        if (mode === "hierarchy") {
          expect(order).toHaveLength(164)
          expect(folded).toBe("Combined ordered checkpoint")
          expect(mergeInputs.length).toBeGreaterThan(1)
          for (const [system, message] of mergeInputs) {
            const budget = RequestBudget.estimate({
              system: [system!.content], messages: [{ role: "user", content: [{ type: "text", text: message!.content }] }],
            })
            expect(budget.totalTokensEst).toBeLessThanOrEqual(maxTokens)
          }
          const orderLabels = mergeInputs.flatMap(messages =>
            [...messages[1]!.content.matchAll(/\[Segment (\d+)\/164\]/g)].map(match => Number(match[1])))
          expect(orderLabels).toEqual(Array.from({ length: 164 }, (_, i) => i + 1))
          return
        }
        expect(order.toSorted()).toEqual([1, 2, 3, 4])
        expect(order.indexOf(1)).toBeGreaterThan(0)
        if (merging) {
          expect(folded).toBe("Combined ordered checkpoint")
          expect(mergeInputs).toHaveLength(1)
          const messages = mergeInputs[0]!
          expect(messages.map(m => m.role)).toEqual(["system", "user"])
          const payload = messages[1]!.content
          expect(payload.match(/\[Segment \d\/4\]/g)?.slice()).toEqual([1, 2, 3, 4].map(i => `[Segment ${i}/4]`))
          const budget = RequestBudget.estimate({
            system: [messages[0]!.content],
            messages: [{ role: "user", content: [{ type: "text", text: payload }] }],
          })
          expect(budget.totalTokensEst).toBeLessThanOrEqual(maxTokens)
          if (mode === "short correction") {
            const first = payload.split("[Segment 1/4]\n")[1]!.split("\n\n[Segment 2/4]")[0]!
            expect(first.slice(4137, 4142)).toBe("net=7")
            expect(first).toBe(correction)
          }
          const sections = [...payload.matchAll(/Digest (\d) (x+)\n\[omitted (\d+) chars from compaction transcript\]\n(x+) End (\d)/g)]
          expect(sections.map(([, start, head, skipped, tail, end]) => [start, head!.length + Number(skipped) + tail!.length, end]))
            .toEqual((mode === "short correction" ? ["2", "3", "4"] : ["1", "2", "3", "4"]).map(id => [id, fill, id]))
          return
        }
        expect(renderDigest?.(6)).toContain("[Segment 2/4]\nDigest 2\n\n[Segment 3/4]\nDigest 3\n\n[Segment 4/4]\nDigest 4")
        expect(folded?.match(/\[omitted \d+ chars from compaction transcript\]/g)).toEqual([
          `[omitted ${omitted.length} chars from compaction transcript]`,
        ])
        expect(folded).toBe([
          `[Segment 1/4]\n${head}\n[omitted ${omitted.length} chars from compaction transcript]\n${tail}`,
          "[Segment 2/4]\nDigest 2", "[Segment 3/4]\nDigest 3", "[Segment 4/4]\nDigest 4",
        ].join("\n\n"))
      } })
    } finally {
      ready.resolve()
      later.resolve()
      await server.stop(true)
    }
  }, 60_000)

  test.each(["plain", "files", "hook evidence", "long anchor", "corrections", "full tail", "long segments", "repeat", "length", "content_filter", "empty", "cancelled"] as const)("oversized history folds deterministically via streaming map-reduce chunks (%s)", async mode => {
    type WireMessage = { role: "user" | "assistant"; content: string }
    const requests: { messages: [{ role: "system"; content: string }, ...WireMessage[]]; stream: boolean }[] = []
    let segmentFailure: "length" | "content_filter" | "empty" | ExecutionCancellationError | undefined
    const owner = new AbortController()
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = await request.json() as (typeof requests)[number]
        requests.push(body)
        expect(body.stream).toBe(true)
        const serialized = JSON.stringify(body.messages)
        if (serialized.includes("Consolidate these ordered chronological segment digests")) {
          return foldResponse(requests.length, "Unified evidence for CHUNK_ALPHA through CHUNK_OMEGA.")
        }
        const isFinalPass = serialized.includes("<compaction-projection>")
        // Parallel request arrival order does not identify a chronological segment.
        const segment = serialized.match(/Chronological segment (\d+) of \d+/)
        const text = isFinalPass
          ? "Final folded checkpoint: preserved CHUNK_ALPHA and CHUNK_OMEGA milestones."
          : `Folded chunk digest #${segment![1]}: ${mode === "long segments" ? "x".repeat(4_000) : "retained CHUNK_ALPHA facts."} End ${segment![1]}`
        if (segmentFailure instanceof ExecutionCancellationError) {
          if (!isFinalPass) owner.abort(segmentFailure)
          return foldResponse(requests.length, text)
        }
        if (!isFinalPass && segmentFailure === "empty") return foldResponse(requests.length, "  ")
        return foldResponse(requests.length, text, isFinalPass ? "stop" : segmentFailure ?? "stop")
      },
    })
    try {
      await using project = await memoryProject("chunk-fold-compaction")
      const rules = Array.from({ length: mode === "files" ? 100 : 0 }, (_, i) => `instruction-${String(i).padStart(3, "0")}.md`)
      await Promise.all(rules.map(file => fs.writeFile(path.join(project.path, file), "Follow project rules.")))
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            small_model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            instructions: ["instruction-*.md"],
            // Tight compaction window forces deterministic multi-chunk streaming folding.
            compaction: { tail_turns: 0, max_context_tokens: 2_400 },
            provider: {
              [target.providerID]: {
                name: "Chunk Fold Local",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Tight Compactor",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 8_000, output: 1_000 },
                  },
                },
              },
            },
          })

          await registerAuditPolicy()
          const session = await Session.create({ kind: "assistant", title: "Chunk fold compaction" })
          const evidence = ["First audit note", "Retain the signed totals."]
          let hookCalls = 0
          if (mode === "hook evidence" || mode === "plain") {
            if (mode === "hook evidence") {
              evidence.splice(1, 0, ...Array.from({ length: 1_200 }, (_, i) => `第 ${i} 页已核对🙂`))
            }
            await (await Plugin.extensionHost()).register({
              id: "test:fold-evidence",
              kind: "js-plugin",
              register(ctx) {
                ctx.registerHook("experimental.session.compacting", (_event, _input, output) => {
                  hookCalls++
                  const { context } = output as { context: string[] }
                  context.push(...evidence)
                })
              },
            })
          }
          const original = "先核对<来源>" + "逐条修正🙂".repeat(1300) + "再确认交付"
          const anchor = await persistUser(session.id, ["long anchor", "corrections", "full tail"].includes(mode) ? original : "Long session root task.")
          async function addHistory(parentID: string) {
            for (let i = 1; i <= 14; i++) {
              const label = i === 1 ? "CHUNK_ALPHA" : i === 14 ? "CHUNK_OMEGA" : `CHUNK_${i}`
              await persistAssistant(session.id, parentID, project.path, `${label}: verified step ${i} output payload `.repeat(45))
            }
          }
          await addHistory(anchor.info.id)
          const corrections = mode === "corrections" ? 5 : mode === "full tail" ? 10 : 0
          for (let i = 0; i < corrections; i++) {
            const correction = await persistUser(session.id, `更正第 ${i} 项为 ${i + 7} 天。`)
            await persistAssistant(session.id, correction.info.id, project.path, `记录第 ${i} 项。`)
          }
          const latest = await persistUser(session.id, mode === "repeat" ? original : "Continue from folded checkpoint.")

          let lastControlID = ""
          async function fold() {
            const control = await SessionCompaction.create({
              sessionID: session.id, source: latest.info, auto: true, model: target,
            })
            lastControlID = control.id
            const outcome = await SessionLoop.TestHooks.executeCompactionControl({
              control,
              sessionID: session.id,
              run: () => SessionCompaction.process({
                sessionID: session.id, parentID: latest.info.id, auto: true, model: target,
                abort: segmentFailure instanceof ExecutionCancellationError ? owner.signal : AbortSignal.timeout(30_000),
              }),
            })
            expect(outcome).toBe("continue")
            const settled = SessionControl.get(control.id)!
            expect(settled.status).toBe("consumed")
            const summaryID = settled.payload.result_summary_message_id as string
            expect(await SessionMemory.read(session.id)).toMatchObject({
              sourceMessageID: summaryID,
              content: "Final folded checkpoint: preserved CHUNK_ALPHA and CHUNK_OMEGA milestones.",
            })
            return summaryID
          }
          const covered = (await Session.messages({ sessionID: session.id })).slice(1)
          const originalSummary = await fold()
          const chronological = requests.map(({ messages }) => ({
            index: Number(messages.at(-1)!.content.match(/Chronological segment (\d+) of/)?.[1] ?? requests.length),
            rows: messages.slice(1, -1).map(message => message.content).filter(text => text.startsWith("<message ")),
          })).sort((a, b) => a.index - b.index).flatMap(chunk => chunk.rows)
          expect(chronological.map(row => row.match(/<message id="([^"]+)"/)?.[1])).toEqual(covered.map(row => row.info.id))
          if (corrections) {
            expect(requests).toHaveLength(corrections === 5 ? 3 : 4)
            for (const [index, { parts }] of covered.entries()) {
              const text = parts.find(part => part.type === "text")!.text
              if (index >= 14) expect(chronological[index]).toContain(text)
            }
          }
          // At least 1 streaming chunk-fold call + 1 final checkpoint call.
          expect(requests.length).toBeGreaterThanOrEqual(2)
          expect(requests.map((request) => request.messages[0].content.match(/Audit policy revision \d+\./g)))
            .toEqual(requests.map(() => ["Audit policy revision 1."]))
          const finalRequestSerialized = JSON.stringify(requests.at(-1)?.messages)
          const checkpoint = requests.at(-1)!.messages[1]!.content
          expect(checkpoint).toStartWith("<prior-compaction-chunk-summary>\n")
          expect(checkpoint).toEndWith("\n</prior-compaction-chunk-summary>")
          const merge = requests.find(request => request.messages[1]?.content.includes("Consolidate these ordered chronological segment digests"))
          const prior = merge?.messages[1]!.content ?? checkpoint
          const ordinal = requests.filter(request => request.messages.at(-1)!.content.includes("Chronological segment ")).map((_, i) => i + 1)
          expect({
            labels: prior.match(/\[Segment \d+\/\d+\]/g)?.slice(),
            starts: prior.match(/Folded chunk digest #\d+/g)?.slice(),
            ends: prior.match(/End \d+/g)?.slice(),
          }).toEqual({
            labels: ordinal.map(i => `[Segment ${i}/${ordinal.length}]`),
            starts: ordinal.map(i => `Folded chunk digest #${i}`),
            ends: ordinal.map(i => `End ${i}`),
          })
          if (mode === "long segments") {
            expect(checkpoint).toContain("Unified evidence for CHUNK_ALPHA through CHUNK_OMEGA.")
            const excerpts = [...prior.matchAll(/: (x+)\n\[omitted (\d+) chars from compaction transcript\]\n(x+) End/g)]
            expect(excerpts.map(([, head, count, tail]) => head!.length + Number(count) + tail!.length))
              .toEqual(ordinal.map(() => 4_000))
          }
          expect(finalRequestSerialized).toContain("<compaction-projection>")
          expect(finalRequestSerialized).toContain("</compaction-projection>")
          if (mode === "hook evidence" || mode === "plain") {
            expect(hookCalls).toBe(1)
            const prompt = requests.at(-1)!.messages.at(-1)!.content
            const original = evidence.join("\n\n")
            if (mode === "plain") expect(prompt).toEndWith(original)
            else {
              const excerpt = prompt.slice(prompt.indexOf(evidence[0]!))
              expect(excerpt).toStartWith(evidence[0]!)
              expect(excerpt).toEndWith(evidence.at(-1)!)
              const [head, omitted, tail] = excerpt.split(/\n\[omitted (\d+) chars from compaction transcript\]\n/)
              expect(head!.length + Number(omitted) + tail!.length).toBe(original.length)
              expect([head, tail]).toEqual([original.slice(0, head!.length), original.slice(-tail!.length)])
            }
          }
          if (rules.length) {
            expect(finalRequestSerialized).toContain(rules[0]!)
            expect(finalRequestSerialized).toContain(rules.at(-1)!)
            expect(finalRequestSerialized).toContain("instruction file references omitted")
          }
          if (mode === "length" || mode === "content_filter" || mode === "empty" || mode === "cancelled") {
            await addHistory(latest.info.id)
            segmentFailure = mode === "cancelled" ? new ExecutionCancellationError({
              source: "session_prompt", sessionID: session.id, message: "Stop the active compaction",
              origin: createExecutionCancellationOrigin({
                actor: "user", source: "session.abort", surface: "fold", targetSessionID: session.id,
                reason: "Stop the active compaction", messageID: latest.info.id,
              }),
            }) : mode
            const rejection = await fold().catch((error: unknown) => error)
            Database.close()
            expect(SessionControl.get(lastControlID)?.status).toBe("failed")
            const history = await Session.messages({ sessionID: session.id })
            const failed = history.findLast(({ info }) => info.role === "assistant" && info.agent === "compaction")!.info
            expect(failed).toMatchObject({ finish: "error", summary: false })
            if (segmentFailure instanceof ExecutionCancellationError) {
              expect(failed).toMatchObject({ error: {
                name: "MessageAbortedError", data: { message: segmentFailure.message, cancellation: segmentFailure.origin },
              } })
              expect(rejection).toBe(segmentFailure)
            } else {
              const identity = { sessionID: session.id, assistantMessageID: failed.id }
              const error = mode === "empty"
                ? { name: "CompactionContinuationMissingError", data: identity }
                : { name: "CompactionSummaryInvalidError", data: { ...identity, reason: "incomplete", finish: mode === "length" ? "length" : "content-filter" } }
              expect(failed).toMatchObject({ error })
              expect(rejection).toMatchObject(error)
            }
            expect((await SessionMemory.read(session.id))?.sourceMessageID).toBe(originalSummary)
            segmentFailure = undefined
            const retry = await fold()
            expect(await MessageStore.parts(retry)).toContainEqual(expect.objectContaining({ type: "compaction", anchor_id: anchor.info.id }))
          }
          if (mode === "repeat") {
            await persistAssistant(session.id, latest.info.id, project.path, "Additional verified evidence ".repeat(400))
            const repeated = await fold()
            const parts = await MessageStore.parts(repeated)
            expect(parts.find(part => part.type === "compaction")).toMatchObject({ anchor_id: anchor.info.id })
          }
          if (mode === "long anchor" || mode === "repeat") {
            const prompt = requests.at(-1)!.messages.at(-1)!.content
            const source = mode === "long anchor" ? anchor : latest
            const stored = await MessageStore.get({ sessionID: session.id, messageID: source.info.id })
            expect(stored.parts.find(part => part.type === "text")).toMatchObject({ text: original })
            expect(prompt).toContain(source.info.id)
            const excerpt = mode === "long anchor"
              ? prompt.split("<dispatch-anchor-excerpt>\n")[1]!.split("\n</dispatch-anchor-excerpt>")[0]!
                .replace("&lt;来源&gt;", "<来源>")
              : JSON.parse(prompt.split("<covered-request>")[1]!.split("</covered-request>")[0]!).excerpt as string
            expect(excerpt).toStartWith("先核对<来源>")
            expect(excerpt).toEndWith("再确认交付")
            const [head, omitted, tail] = excerpt.split(/\n\[omitted (\d+) chars from compaction transcript\]\n/)
            expect(head!.length + Number(omitted) + tail!.length).toBe(original.length)
            expect([head, tail]).toEqual([original.slice(0, head!.length), original.slice(-tail!.length)])
          }
          for (const { messages: [system, ...body] } of requests) {
            const packet = RequestBudget.estimate({
              system: [system.content],
              messages: body.map(({ role, content }) => ({ role, content: [{ type: "text", text: content }] })),
            })
            expect(packet.totalTokensEst).toBeLessThanOrEqual(2040)
          }
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 90_000)
})

test("an irreducible checkpoint reports measured system and message cost", () => {
  const system = ["Required context ".repeat(500)]
  try {
    SessionCompaction.TestHooks.clampMessagesToTokenBudget([{ role: "user", content: "Checkpoint" }], system, 10)
    throw new Error("Expected an explicit compaction budget error")
  } catch (error) {
    expect(error).toMatchObject({
      name: "CompactionBudgetError", maxTokens: 10,
      measured: { systemTokensEst: RequestBudget.estimateSystemPayload(system).tokensEst, totalTokensEst: expect.any(Number) },
    })
  }
})
