import { expect, test } from "bun:test"
import { lexer, type Tokens } from "marked"
import { conversationAttachmentUrls, conversationExport, ConversationExportError, type ConversationExportLabels } from "../src/services/conversation-export"
import { attachmentDownloadUrl } from "@opencorvus-ai/transport-protocol"

const labels: ConversationExportLabels = {
  sessionID: "Session ID", messageID: "Message ID", created: "Created", updated: "Updated",
  lastSettledAt: "Last completed reply",
  sessionData: "Original session data", messageData: "Original message data", empty: "This conversation has no messages.",
  stopped: "Stopped", failed: "Response incomplete", toolFailure: "Tool failed", toolSkipped: "Repeated call skipped", structuredResponse: "Structured response",
}
const now = Date.UTC(2026, 9, 28, 4)
const options = { sessionID: "ses_export", attachmentDestination: { kind: "server" as const, url: "https://review.example.test/corvus" }, locale: "en-US", timeZone: "UTC", labels }

test.each(["Image/PNG; profile=brand-original", " \tIMAGE/PNG ; profile=brand-original "])(
  "an original image declaration projects a readable image: %s", mime => {
    const file = { type: "file", url: "/attachment/project/original.asset", filename: "品牌封面 #1.asset", mime }
    const snapshot = { session: original.session, messages: [{ ...original.messages[0], parts: [file] }] }
    const markdown = conversationExport(snapshot, { ...options, format: "markdown" })
    const images = lexer(markdown.text).flatMap(token => token.type === "paragraph" ? token.tokens : [])
      .filter((token): token is Tokens.Image => token.type === "image").map(token => token.href)
    expect(images).toEqual([`https://review.example.test/corvus${attachmentDownloadUrl(file)}`])
    expect(JSON.parse(conversationExport(snapshot, { ...options, format: "json" }).text)).toEqual(snapshot)
  },
)

test.each([
  [null, "messages[0].parts[0].state.attachments"],
  [[null], "messages[0].parts[0].state.attachments[0]"],
  [[{ type: "text" }], "messages[0].parts[0].state.attachments[0].type"],
  [[{ type: "file", url: 42, mime: "image/png" }], "messages[0].parts[0].state.attachments[0].url"],
  [[{ type: "file", url: "/attachment/project/pic.png", mime: 42 }], "messages[0].parts[0].state.attachments[0].mime"],
  [[{ type: "file", url: "/attachment/project/pic.png", mime: "image/png", filename: 42 }], "messages[0].parts[0].state.attachments[0].filename"],
])("a completed tool attachment returns its exact field error: %j", (attachments, field) => {
  const snapshot = { session: original.session, messages: [{ ...original.messages[0],
    parts: [{ type: "tool", tool: "read", state: { status: "completed", attachments } }],
  }] }
  expect(() => conversationAttachmentUrls(snapshot, options.sessionID))
    .toThrow(expect.objectContaining({ name: "ConversationExportError", code: "INVALID_CONVERSATION_EXPORT", field }))
})

test("uploaded File Parts retain each caller filename in readable download destinations", () => {
  const url = "/attachment/project/shared.csv"
  const names = ["甲方 #1 [原件].csv", "乙方 #2 (复核).csv"]
  const snapshot = { session: original.session, messages: [{ ...original.messages[0], parts:
    names.map(filename => ({ type: "file", url, filename, mime: "text/csv" })),
  }] }
  const destinations = names.map(filename => attachmentDownloadUrl({ url, filename }))
  expect(conversationAttachmentUrls(snapshot, options.sessionID)).toEqual(destinations)
  const markdown = conversationExport(snapshot, { ...options, format: "markdown" })
  const links = lexer(markdown.text).flatMap(token => token.type === "paragraph" ? token.tokens : [])
    .filter((token): token is Tokens.Link => token.type === "link").map(token => token.href)
  expect(links).toEqual(destinations.map(url => `https://review.example.test/corvus${url}`))
  expect(JSON.parse(conversationExport(snapshot, { ...options, format: "json" }).text)).toEqual(snapshot)
})

test.each([undefined, "", "  "])("an unnamed File Part retains its canonical destination: %j", filename => {
  const url = "/attachment/project/shared.csv"
  const snapshot = { session: original.session, messages: [{ ...original.messages[0], parts: [{ type: "file", url, mime: "text/csv", ...(filename === undefined ? {} : { filename }) }] }] }
  expect(conversationAttachmentUrls(snapshot, options.sessionID)).toEqual([url])
  expect(JSON.parse(conversationExport(snapshot, { ...options, format: "json" }).text)).toEqual(snapshot)
})
const original = {
  session: { id: "ses_export", title: "交接 *说明* <draft>", time: { created: now, updated: now + 60000 } },
  messages: [
    { info: { id: "msg_controller", sessionID: "ses_export", role: "user", author: "goal-controller", time: { created: now } },
      parts: [{ type: "text", text: "保留原文\n\n```typescript\nconst answer = 42\n```" }] },
    { info: { id: "msg_assistant", sessionID: "ses_export", role: "assistant", author: "chat", time: { created: now + 1, completed: now + 2 },
      error: { name: "MessageAbortedError", data: { message: "session aborted", cancellation: { actor: "user", source: "session.abort", requestID: "stop-original" } } } },
      parts: [{ type: "text", text: "已输出部分🙂" }, { type: "tool", tool: "read", state: { status: "completed", output: "original ````` fence" } },
        { type: "source-file", sourceId: "source-original", path: "src/report.ts", range: { startLine: 4, endLine: 8 } }] },
  ],
}

test("Markdown preserves actual authors, original text and round-trippable session/message records", () => {
  const file = conversationExport(original, { ...options, format: "markdown" })
  const records = lexer(file.text).filter((token): token is Tokens.Code => token.type === "code" && token.lang === "json").map(token => JSON.parse(token.text))
  expect({ filename: file.filename, mime: file.mime }).toEqual({ filename: "交接 _说明_ _draft_ - ses_export.md", mime: "text/markdown;charset=utf-8" })
  expect(records).toEqual([original.session, ...original.messages])
  expect(file.text.split("\n\n").slice(0, 4)).toEqual([
    "# 交接 \\*说明\\* &lt;draft&gt;", "**Session ID:** ` ses_export `", "**Created:** Oct 28, 2026, 4:00 AM", "**Updated:** Oct 28, 2026, 4:01 AM",
  ])
  expect(file.text.includes("## goal\\-controller")).toBe(true)
  expect(file.text.includes(original.messages[0].parts[0].text!)).toBe(true)
  expect(file.text.includes("> **Stopped**\n> session aborted")).toBe(true)
})

test("session updates and completed replies have independent timestamps in both formats", () => {
  const exported = { ...original, session: { ...original.session, lastSettledAt: now + 2 } }
  const markdown = conversationExport(exported, { ...options, format: "markdown" })
  expect(markdown.text.split("\n\n").slice(3, 5)).toEqual([
    "**Updated:** Oct 28, 2026, 4:01 AM",
    "**Last completed reply:** Oct 28, 2026, 4:00 AM",
  ])
  const json = conversationExport(exported, { ...options, format: "json" })
  expect(JSON.parse(json.text)).toEqual(exported)
})

test("JSON returns the complete original snapshot and current canonical title filename", () => {
  expect(conversationExport(original, { ...options, format: "json" })).toEqual({
    filename: "交接 _说明_ _draft_ - ses_export.json", mime: "application/json;charset=utf-8", text: JSON.stringify(original, null, 2) + "\n",
  })
})

test.each(["Tool failed", "工具执行失败"])("Markdown exports the complete readable canonical tool diagnostic with captured label %s", toolFailure => {
  const message = "\u001b[31m完整诊断\u001b[0m\n`````json\n<angle>& [示例](/attachment/project/example.txt)\n`````\n尾标🚀"
  const failure = { kind: "tool-execution", name: "Error", originSite: "session.processor.tool-error", classification: "tool-execution", message, data: { toolCallId: "call_original" } }
  const file = { type: "file", url: "/attachment/project/report.csv", mime: "text/csv" }
  const record = { ...original.messages[1], info: { ...original.messages[1].info, error: undefined }, parts: [
    { type: "text", text: "原始正文" }, { type: "tool", tool: "run_script", state: { status: "error", failure } }, file,
  ] }
  const snapshot = { session: original.session, messages: [record] }
  const markdown = conversationExport(snapshot, { ...options, labels: { ...labels, toolFailure }, format: "markdown" })
  const tokens = lexer(markdown.text)
  expect(tokens.filter((token): token is Tokens.Code => token.type === "code" && token.lang === "text").map(token => token.text)).toEqual([
    'tool-execution/Error at session.processor.tool-error: 完整诊断\n`````json\n<angle>& [示例](/attachment/project/example.txt)\n`````\n尾标🚀; data={"toolCallId":"call_original"}',
  ])
  expect(tokens.filter((token): token is Tokens.Heading => token.type === "heading" && token.depth === 3).map(token => token.text)).toEqual([`${toolFailure}: \` run_script \``])
  expect(tokens.filter((token): token is Tokens.Code => token.type === "code" && token.lang === "json").map(token => JSON.parse(token.text))).toEqual([snapshot.session, JSON.parse(JSON.stringify(record))])
  expect(conversationAttachmentUrls(snapshot, options.sessionID)).toEqual([file.url])
  expect(JSON.parse(conversationExport(snapshot, { ...options, format: "json" }).text)).toEqual(JSON.parse(JSON.stringify(snapshot)))
})

test("Markdown preserves typed cancellations, skipped calls and failures in part order", () => {
  const failures = [
    { kind: "MessageAbortedError", name: "MessageAbortedError", message: "停止原任务" },
    { kind: "tool-execution", name: "Error", message: "MessageAbortedError is literal input" },
    { kind: "repeated-tool-call-warning", name: "RepeatedToolCallSoftWarningError", message: "Repeated call" },
  ].map(failure => ({ ...failure, originSite: "tool.execution", classification: "tool-execution" }))
  const snapshot = { session: original.session, messages: [{ ...original.messages[0], parts: failures.map((failure, i) => ({
    type: "tool", tool: `tool_${i}`, state: { status: "error", failure },
  })) }] }
  const tokens = lexer(conversationExport(snapshot, { ...options, format: "markdown" }).text)
  expect(tokens.filter((token): token is Tokens.Heading => token.type === "heading" && token.depth === 3).map(token => token.text)).toEqual([
    "Stopped: ` tool_0 `", "Tool failed: ` tool_1 `", "Repeated call skipped: ` tool_2 `",
  ])
  expect(tokens.filter((token): token is Tokens.Code => token.type === "code" && token.lang === "text").map(token => token.text)).toEqual([
    "MessageAbortedError/MessageAbortedError at tool.execution: 停止原任务",
    "tool-execution/Error at tool.execution: MessageAbortedError is literal input",
    "repeated-tool-call-warning/RepeatedToolCallSoftWarningError at tool.execution: Repeated call",
  ])
})

test.each([
  ['[账本](/attachment/prj/source.xlsx "原件")', '[账本](<https://review.example.test/corvus/attachment/prj/source.xlsx> "原件")'],
  ['- [本次交接摘要附件：北仓 #1 [复核]+.csv](/attachment/prj/source.csv)', '- [本次交接摘要附件：北仓 #1 [复核]+.csv](<https://review.example.test/corvus/attachment/prj/source.csv>)'],
  ['![图 [一 [二]]](/attachment/prj/source.png)', '![图 [一 [二]]](<https://review.example.test/corvus/attachment/prj/source.png>)'],
  ['> ![图](</attachment/prj/pic%20one.png>)', '> ![图](<https://review.example.test/corvus/attachment/prj/pic%20one.png>)'],
  ['[原件][file]\n\n[file]: /attachment/prj/book.xlsx "下载"', '[原件][file]\n\n[file]: <https://review.example.test/corvus/attachment/prj/book.xlsx> "下载"'],
  ['- **[账本](/attachment/prj/账本\\(1\\).xlsx)**', '- **[账本](<https://review.example.test/corvus/attachment/prj/%E8%B4%A6%E6%9C%AC(1).xlsx>)**'],
  ['[账本](&#47;attachment/prj/source.xlsx)', '[账本](<https://review.example.test/corvus/attachment/prj/source.xlsx>)'],
  ['[外部](https://files.example.test/a.xlsx)\n\n`[示例](/attachment/prj/a.xlsx)`\n\n```md\n[示例](/attachment/prj/a.xlsx)\n```\n\n<div>[示例](/attachment/prj/a.xlsx)</div>\n\n[原件](/attachment/prj/a.xlsx)', '[外部](https://files.example.test/a.xlsx)\n\n`[示例](/attachment/prj/a.xlsx)`\n\n```md\n[示例](/attachment/prj/a.xlsx)\n```\n\n<div>[示例](/attachment/prj/a.xlsx)</div>\n\n[原件](<https://review.example.test/corvus/attachment/prj/a.xlsx>)'],
])("Markdown resolves stored attachment destinations and preserves the exact original record: %s", (text, expected) => {
  const message = { ...original.messages[0], parts: [{ type: "text", text }] }
  const snapshot = { session: original.session, messages: [message] }
  const file = conversationExport(snapshot, { ...options, format: "markdown" })
  const detail = file.text.indexOf('<details>\n<summary>Original message data</summary>')
  const body = file.text.slice(file.text.indexOf('**Created:** Oct 28, 2026, 4:00 AM', file.text.indexOf('## goal'))).split('\n\n').slice(1).join('\n\n')
  expect(body.slice(0, body.indexOf('<details>'))).toBe(expected + '\n\n')
  expect(JSON.parse(lexer(file.text.slice(detail)).find((token): token is Tokens.Code => token.type === "code" && token.lang === "json")!.text)).toEqual(message)
  expect(JSON.parse(conversationExport(snapshot, { ...options, format: "json" }).text)).toEqual(snapshot)
})

test("attachment export uses the exact local server root and rejects credentials in a server URL", () => {
  const text = '[原件](/attachment/prj/a.xlsx)'
  const snapshot = { session: original.session, messages: [{ ...original.messages[0], parts: [{ type: "text", text }] }] }
  const file = conversationExport(snapshot, { ...options, attachmentDestination: { kind: "server", url: 'http://127.0.0.1:53710/' }, format: "markdown" })
  expect(lexer(file.text).flatMap(token => token.type === "paragraph" ? token.tokens : []).filter((token): token is Tokens.Link => token.type === "link").map(token => token.href))
    .toEqual(['http://127.0.0.1:53710/attachment/prj/a.xlsx'])
  expect(() => conversationExport(snapshot, { ...options, attachmentDestination: { kind: "server", url: 'https://user:password@review.example.test/' }, format: "markdown" }))
    .toThrow(expect.objectContaining({ name: "ServerBaseUrlError", reason: "user_info" }))
})

test.each([null, false, 0, {}, { netAmount: 17.65, marker: { currency: null, text: "原文 ```json\n**金额** 🙂", empty: {} } }])(
  "structured response files round-trip the canonical result and original record: %j", (structured) => {
    const message = { info: { id: "msg_result", sessionID: "ses_export", role: "assistant", author: "chat", time: { created: now }, structured }, parts: [] }
    const snapshot = { session: original.session, messages: [message] }
    const markdown = conversationExport(snapshot, { ...options, format: "markdown" })
    const records = lexer(markdown.text).filter((token): token is Tokens.Code => token.type === "code" && token.lang === "json").map(token => JSON.parse(token.text))
    expect(records).toEqual([snapshot.session, structured, message])
    expect(JSON.parse(conversationExport(snapshot, { ...options, format: "json" }).text)).toEqual(snapshot)
  },
)

test("both download names retain each segment of a title with path separators", () => {
  const snapshot = { ...original, session: { ...original.session, title: "Finance / Budget \\ Q4 report" } }
  const json = conversationExport(snapshot, { ...options, format: "json" })
  const markdown = conversationExport(snapshot, { ...options, format: "markdown" })

  expect(json.filename).toBe("Finance _ Budget _ Q4 report - ses_export.json")
  expect(markdown.filename).toBe("Finance _ Budget _ Q4 report - ses_export.md")
  expect(JSON.parse(json.text)).toEqual(snapshot)
  expect(markdown.text.split("\n", 1)[0]).toBe("# Finance / Budget \\\\ Q4 report")
})

test("overlong download titles fit at a Unicode boundary and preserve the actual session identity", () => {
  const prefix = "界".repeat(60)
  const title = prefix + "😀 Additional review details"
  const session = { ...original.session, title }
  const snapshot = { session, messages: [] }
  const json = conversationExport(snapshot, { ...options, format: "json" })
  const markdown = conversationExport(snapshot, { ...options, format: "markdown" })

  expect(json.filename).toBe(prefix + " - ses_export.json")
  expect(markdown.filename).toBe(prefix + " - ses_export.md")
  expect(JSON.parse(json.text)).toEqual(snapshot)
  expect(markdown.text.split("\n", 1)[0]).toBe("# " + title)

  const anotherSession = { ...session, id: "ses_second" }
  const another = conversationExport({ session: anotherSession, messages: [] }, {
    ...options, sessionID: anotherSession.id, format: "json",
  })
  expect(another.filename).toBe(prefix + " - ses_second.json")
})

test("a conversation beyond a history page preserves every original message in order", () => {
  const messages = Array.from({ length: 121 }, (_, index) => ({
    info: { ...original.messages[0].info, id: `msg_${index}`, time: { created: now + index } },
    parts: [{ type: "text", text: `原文 ${index}\nUnicode 🙂` }],
  }))
  const snapshot = { session: original.session, messages }
  const file = conversationExport(snapshot, { ...options, format: "markdown" })
  expect(lexer(file.text).filter((token): token is Tokens.Code => token.type === "code" && token.lang === "json").map(token => JSON.parse(token.text)))
    .toEqual([snapshot.session, ...messages])
})

test("an empty conversation exports its original session metadata and localized empty state", () => {
  const snapshot = { session: { id: "ses_export", title: "空对话", time: { created: now, updated: now } }, messages: [] }
  const file = conversationExport(snapshot, { ...options, format: "markdown", locale: "zh-CN", labels: { ...labels, empty: "此对话还没有消息。" } })
  expect(file.filename).toBe("空对话 - ses_export.md")
  expect(file.text.split("\n\n").at(-1)).toBe("此对话还没有消息。\n")
  expect(lexer(file.text).filter((token): token is Tokens.Code => token.type === "code" && token.lang === "json").map(token => JSON.parse(token.text))).toEqual([snapshot.session])
})

test("an invalid settlement reports its own timestamp field", () => {
  const exported = { ...original, session: { ...original.session, lastSettledAt: 0 } }
  let result: unknown
  try { conversationExport(exported, { ...options, format: "markdown" }) } catch (error) { result = error }
  expect(result).toMatchObject({ code: "INVALID_CONVERSATION_EXPORT", field: "session.lastSettledAt" })
})

test("a source snapshot belonging to another session returns the explicit identity error", () => {
  let result: unknown
  try { conversationExport(original, { ...options, sessionID: "ses_other", format: "markdown" }) } catch (error) { result = error }
  expect(result).toBeInstanceOf(ConversationExportError)
  expect(result).toMatchObject({ name: "ConversationExportError", code: "CONVERSATION_EXPORT_IDENTITY_MISMATCH", field: "session.id" })
})

test("an invalid text Part returns its exact data field error", () => {
  const snapshot = { session: original.session, messages: [{ info: original.messages[0].info, parts: [{ type: "text", text: 42 }] }] }
  let result: unknown
  try { conversationExport(snapshot, { ...options, format: "markdown" }) } catch (error) { result = error }
  expect(result).toMatchObject({ name: "ConversationExportError", code: "INVALID_CONVERSATION_EXPORT", field: "messages[0].parts[0].text" })
})

test("a message from another session returns its exact ownership error", () => {
  const snapshot = { session: original.session, messages: [{ ...original.messages[0], info: { ...original.messages[0].info, sessionID: "ses_other" } }] }
  let result: unknown
  try { conversationExport(snapshot, { ...options, format: "markdown" }) } catch (error) { result = error }
  expect(result).toMatchObject({ name: "ConversationExportError", code: "CONVERSATION_EXPORT_IDENTITY_MISMATCH", field: "messages[0].info.sessionID" })
})

test("duplicate message identities return the precise snapshot contract error", () => {
  const snapshot = { session: original.session, messages: [original.messages[0], original.messages[0]] }
  let result: unknown
  try { conversationExport(snapshot, { ...options, format: "markdown" }) } catch (error) { result = error }
  expect(result).toMatchObject({ name: "ConversationExportError", code: "INVALID_CONVERSATION_EXPORT", field: "messages[1].info.id" })
})
