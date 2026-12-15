import { expect, test } from "bun:test"
import {
  CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  conversationAttachmentWriteChange,
  conversationToolFileChanges,
} from "@opencorvus-ai/transport-protocol"
import { Message } from "../src/session/message"
import {
  projectConversationTransportPart,
  projectConversationTransportEventPayload,
} from "../src/conversation/transport"

const sha = "4102141fdaf47468b751e09241c0b9288e091a769f6e9bb33055aee849c941fa"
const metadata = {
  filepath: "C:/owned-project/交付/工时汇总.xlsx",
  exists: false,
  source: {
    url: `/attachment/prj_source/${sha}.xlsx`,
    sha,
    size: 4853,
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    filename: "工时汇总.xlsx",
  },
  bytes: 4853,
}
const expected = {
  fileIndex: 0,
  filePath: metadata.filepath,
  status: "added",
  isText: false,
  additions: null,
  deletions: null,
}

test("a verified create-only attachment save projects its actual file observation with opaque-byte statistics", () => {
  expect(conversationAttachmentWriteChange(metadata)).toEqual(expected)
})

test("bounded script results preserve mixed native comparisons and report oversized change sets", () => {
  const text = { filePath: "note.txt", type: "add", before: "", after: "note", additions: 1, deletions: 0 }
  function bounded(files: unknown[]) {
    const part = Message.VisiblePart.parse({
      id: "prt_script", sessionID: "ses_script", messageID: "msg_script", type: "tool",
      orderKey: "script", tool: "run_script", callID: "call_script",
      state: {
        status: "completed", input: { allow_mutations: true }, output: "done".repeat(4096),
        title: "save", metadata: { files }, time: { start: 10, end: 20 },
      },
    })
    return (projectConversationTransportPart(part) as Message.ToolPart).state
  }
  const replacement = { ...metadata, filepath: "updated.xlsx", exists: true, previousSource: {
    ...metadata.source, url: `/attachment/prj_source/${"a".repeat(64)}.xlsx`, sha: "a".repeat(64), size: 321,
  } }
  expect(conversationAttachmentWriteChange(replacement)).toEqual({
    ...expected, filePath: replacement.filepath, status: "modified",
  })
  const mixed = bounded([text, metadata, replacement])
  expect(conversationToolFileChanges(mixed.metadata)).toEqual([
    { fileIndex: 0, filePath: text.filePath, status: "added", additions: 1, deletions: 0 },
    { ...expected, fileIndex: 1 },
    { ...expected, fileIndex: 2, filePath: replacement.filepath, status: "modified" },
  ])
  const excerpt = { firstLine: 86, beforeLines: 4510, afterLines: 4510, before: "A", after: "B" }
  const sizes = bounded([
    { filePath: "page.html", type: "update", excerpt, additions: 1, deletions: 1 },
    { filePath: "bulk.txt", type: "update", excerpt, additions: null, deletions: null },
    { filePath: "old.txt", type: "add", before: "", after: "", additions: 4511, deletions: 0 },
  ])
  expect(conversationToolFileChanges(sizes.metadata)).toEqual([
    { fileIndex: 0, filePath: "page.html", status: "modified", additions: 1, deletions: 1 },
    { fileIndex: 1, filePath: "bulk.txt", status: "modified", isText: true, additions: null, deletions: null },
    { fileIndex: 2, filePath: "old.txt", status: "added", isText: true, additions: null, deletions: null },
  ])
  const many = bounded(Array.from({ length: 100 }, (_, i) => ({ ...metadata, filepath: i + metadata.filepath })))
  expect(many.metadata).toMatchObject({ scriptFileChangeCount: 100 })
  expect(Buffer.byteLength(JSON.stringify(many))).toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
})

test("history, updated and moved transport projections retain the same created attachment observation", () => {
  const part = Message.VisiblePart.parse({
    id: "prt_saved_attachment",
    sessionID: "ses_saved_attachment",
    messageID: "msg_saved_attachment",
    type: "tool",
    orderKey: "saved-attachment",
    tool: "write",
    callID: "call_saved_attachment",
    state: {
      status: "completed",
      input: { filePath: metadata.filepath, attachmentUrl: metadata.source.url },
      output: "Wrote attachment file successfully.",
      title: "交付/工时汇总.xlsx",
      metadata: { ...metadata, diagnostic: "Actual large native Tool evidence. ".repeat(300) },
      time: { start: 10, end: 20 },
    },
  })
  const projections = [
    projectConversationTransportPart(part),
    (projectConversationTransportEventPayload(Message.Event.PartUpdated.type, { part }) as any).part,
    (projectConversationTransportEventPayload(Message.Event.Moved.type, { parts: [part] }) as any).parts[0],
  ] as Message.ToolPart[]
  for (const projected of projections) {
    expect(conversationToolFileChanges(projected.state.metadata)).toEqual([expected])
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
      CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
    )
  }
})

test("text write comparisons retain actual added and modified status through all bounded transport views", () => {
  for (const status of ["added", "modified"] as const) {
    const before = status === "added" ? "" : "Original text\n",
      after = "Actual text\n".repeat(500)
    const part = Message.VisiblePart.parse({
      id: "prt_text_write_" + status,
      sessionID: "ses_text_write",
      messageID: "msg_text_write_" + status,
      type: "tool",
      orderKey: "text-write-" + status,
      tool: "write",
      callID: "call_text_write_" + status,
      state: {
        status: "completed",
        input: { filePath: "C:/owned-project/实际正文.txt", content: after },
        output: "Wrote file successfully.",
        title: "实际正文.txt",
        metadata: {
          filepath: "C:/owned-project/实际正文.txt",
          exists: status === "modified",
          filediff: {
            file: "C:/owned-project/实际正文.txt",
            before,
            after,
            status,
            additions: 500,
            deletions: status === "added" ? 0 : 1,
          },
        },
        time: { start: 10, end: 20 },
      },
    })
    const projections = [
      projectConversationTransportPart(part),
      (projectConversationTransportEventPayload(Message.Event.PartUpdated.type, { part }) as any).part,
      (projectConversationTransportEventPayload(Message.Event.Moved.type, { parts: [part] }) as any).parts[0],
    ] as Message.ToolPart[]
    for (const projected of projections) {
      expect(conversationToolFileChanges(projected.state.metadata)).toEqual([
        {
          fileIndex: 0,
          filePath: "C:/owned-project/实际正文.txt",
          status,
          additions: 500,
          deletions: status === "added" ? 0 : 1,
        },
      ])
      expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
        CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
      )
    }
  }
})
