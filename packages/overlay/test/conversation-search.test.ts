import { expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { readConversationSnapshot } from "../src/services/conversation-snapshot"
import { createConversationSearch } from "../src/services/conversation-search"
import { ConversationHistoryPageReader } from "../src/services/conversation-history-page-reader"
import { conversationSourceIdentity, conversationSourceLocation, conversationSourceExcerptKey } from "../src/utils/conversation-source"
import { getLocale, setLocale, setLocaleData } from "../src/utils/i18n"
import { assistantMessageAuthorLabel, userMessageAuthorLabel } from "../src/utils/message"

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

test("assistantMessageAuthorLabel localizes built-in agent roles and preserves custom squad agent identities", async () => {
  const previousLocale = getLocale()
  setLocaleData("en-US", enUS)
  setLocaleData("zh-CN", zhCN)
  try {
    await setLocale("en-US")
    expect(userMessageAuthorLabel("user")).toBe("User")
    expect(assistantMessageAuthorLabel("chat")).toBe("Assistant")
    expect(assistantMessageAuthorLabel("work")).toBe("Assistant")
    expect(assistantMessageAuthorLabel("assistant")).toBe("Assistant")
    expect(assistantMessageAuthorLabel(undefined)).toBe("Assistant")
    expect(assistantMessageAuthorLabel("coding")).toBe("Build")
    expect(assistantMessageAuthorLabel("explore")).toBe("Explore")
    expect(assistantMessageAuthorLabel("orchestrator")).toBe("Orchestrator")
    expect(assistantMessageAuthorLabel("compaction")).toBe("System")
    expect(assistantMessageAuthorLabel("literature-landscape-reviewer")).toBe("literature-landscape-reviewer")

    await setLocale("zh-CN")
    expect(userMessageAuthorLabel("user")).toBe("用户")
    expect(assistantMessageAuthorLabel("chat")).toBe("助手")
    expect(assistantMessageAuthorLabel("work")).toBe("助手")
    expect(assistantMessageAuthorLabel("coding")).toBe("构建")
    expect(assistantMessageAuthorLabel("explore")).toBe("探索")
    expect(assistantMessageAuthorLabel("orchestrator")).toBe("编排器")
    expect(assistantMessageAuthorLabel("compaction")).toBe("系统")
    expect(assistantMessageAuthorLabel("literature-landscape-reviewer")).toBe("literature-landscape-reviewer")
  } finally {
    await setLocale(previousLocale)
  }
})
