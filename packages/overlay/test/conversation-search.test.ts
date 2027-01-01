import { expect, test } from "bun:test"
import { readConversationSnapshot } from "../src/services/conversation-snapshot"
import { createConversationSearch } from "../src/services/conversation-search"
import { ConversationHistoryPageReader } from "../src/services/conversation-history-page-reader"
import { conversationSourceIdentity, conversationSourceLocation, conversationSourceExcerptKey } from "../src/utils/conversation-source"

const time = Date.UTC(2026, 9, 28, 6)
const session = { id: "ses_search", title: "搜索", time: { created: time, updated: time } }
const message = (id: string, body: string, author = "user", role: "user" | "assistant" = "user") => ({
  info: { id, sessionID: session.id, role, author, time: { created: time } },
  parts: [{ type: "text", text: body }],
})

test("the shared source location retains the exact path, range and parent identity", () => {
  const source = { type: "source-file" as const, sourceId: "original_source", sessionID: session.id, messageID: "m_original",
    path: "C:\\项目\\说明 文档.py", range: { startLine: 4, endLine: 8 } }
  expect(conversationSourceLocation(source)).toBe("C:\\项目\\说明 文档.py:4-8")
  expect(conversationSourceIdentity(source)).toBe(JSON.stringify(["source-file", session.id, "m_original", "original_source"]))
  expect(conversationSourceExcerptKey(source)).toBe(`source-excerpt:${conversationSourceIdentity(source)}`)
  expect(conversationSourceLocation({ ...source, range: { startLine: 44, endLine: 44, startColumn: 26 } })).toBe("C:\\项目\\说明 文档.py:44:26")
})

test("invalid source identity, address and line range return precise snapshot field errors", () => {
  const base = { type: "source-file", sourceId: "source_original", path: "src/report.ts", title: "report.ts" }
  for (const [source, field] of [
    [{ ...base, sourceId: "" }, "sourceId"],
    [{ ...base, path: 42 }, "path"],
    [{ ...base, snippet: 42 }, "snippet"],
    [{ ...base, range: { startLine: 4, endLine: 3 } }, "range.endLine"],
    [{ ...base, range: { startLine: 4, endLine: 8, startColumn: 2 } }, "range.startColumn"],
  ] as const) {
    const original = { ...message("m_invalid_source", "原记录"), parts: [source] }
    let result: unknown
    try { readConversationSnapshot({ session, messages: [original] }, session.id) } catch (error) { result = error }
    expect(result).toMatchObject({ name: "ConversationExportError", code: "INVALID_CONVERSATION_EXPORT", field: `messages[0].parts[0].${field}` })
  }
})

test("scroll and explicit navigation receive the same source-owned page promise", async () => {
  const reader = new ConversationHistoryPageReader()
  const first = reader.read("session:a:authority:1", async () => true)
  const navigation = reader.read("session:a:authority:1", async () => true)
  expect(navigation).toBe(first)
  expect(await Promise.all([first, navigation])).toEqual([true, true])
})

test("completion of an earlier source preserves the current source page owner", async () => {
  const reader = new ConversationHistoryPageReader()
  let finishA!: (value: boolean) => void, finishB!: (value: boolean) => void
  const a = reader.read("session:a:authority:1", () => new Promise(resolve => { finishA = resolve }))
  const b = reader.read("session:b:authority:2", () => new Promise(resolve => { finishB = resolve }))
  await Promise.resolve()
  finishA(true)
  expect(await a).toBe(true)
  const joinedB = reader.read("session:b:authority:2", async () => true)
  expect(joinedB).toBe(b)
  finishB(true)
  expect(await joinedB).toBe(true)
  expect(await reader.read("session:b:authority:2", async () => true)).toBe(true)
})

test("a failed page retains its original error and the same scope can read a new page", async () => {
  const reader = new ConversationHistoryPageReader(), failure = new TypeError("history page unavailable")
  let caught: unknown
  try { await reader.read("session:a:authority:1", async () => { throw failure }) } catch (error) { caught = error }
  expect(caught).toBe(failure)
  expect(await reader.read("session:a:authority:1", async () => true)).toBe(true)
})

test("a named attachment and a later saved source land on their own original parts", () => {
  const filename = "改期会签_[MX-204].txt"
  const upload = message("m_upload", "Review the first file")
  const reply = message("m_read", "Approved", "work", "assistant")
  const search = createConversationSearch(readConversationSnapshot({
    session,
    messages: [
      { ...upload, parts: [
        ...upload.parts,
        { id: "file_1", type: "file", filename: "预订 #R91.csv", url: "/attachment/project/a.csv", mime: "text/csv" },
        { id: "file_2", type: "file", filename, url: "/attachment/project/b.txt", mime: "text/plain" },
      ] },
      { ...reply, parts: [
        ...reply.parts,
        { type: "source-file", title: filename, path: "/project/b.txt", sourceId: "source_2" },
      ] },
    ],
  }, session.id))
  expect(search("[mx-204]").map(({ id, filePartID, sourceId, preview }) => ({
    id, target: filePartID ?? sourceId, match: preview.match,
  }))).toEqual([
    { id: "m_upload", target: "file_2", match: "[MX-204]" },
    { id: "m_read", target: "source_2", match: "[MX-204]" },
  ])
  expect(search("#R91")[0]).toMatchObject({
    id: "m_upload", filePartID: "file_1", preview: { before: "预订 ", match: "#R91", after: ".csv" },
  })
})

test("createConversationSearch returns exact visible human and assistant hits when goal-controller turns exist", () => {
  const snapshot = readConversationSnapshot(
    {
      session,
      messages: [
        message("m_human", "Continue milestone delivery", "user", "user"),
        message("m_goal", "The goal controller requested automatic milestone continuation", "goal-controller", "user"),
        message("m_asst", "Delivered milestone summary", "build", "assistant"),
      ],
    },
    session.id,
  )
  const search = createConversationSearch(snapshot)
  expect(search("milestone").map((hit) => ({ id: hit.id, role: hit.role, author: hit.author }))).toEqual([
    { id: "m_human", role: "user", author: "user" },
    { id: "m_asst", role: "assistant", author: "build" },
  ])
})
