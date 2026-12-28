import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { BlobReader, TextWriter, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js"
import { marked } from "marked"
import { attachmentDownloadUrl, DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { conversationAttachmentUrls, conversationExport } from "../src/services/conversation-export"
import { CONVERSATION_BUNDLE_LIMITS, createConversationBundle } from "../src/services/conversation-export-bundle"
import type { StoredAttachmentReference } from "../src/services/attachment-reference"

const now = Date.UTC(2026, 10, 29, 4)
const options = {
  sessionID: "ses_bundle", locale: "en-US", timeZone: "UTC",
  labels: { sessionID: "Session ID", messageID: "Message ID", created: "Created", updated: "Updated", lastSettledAt: "Last completed reply", sessionData: "Original session data", messageData: "Original message data", structuredResponse: "Structured response", empty: "This conversation has no messages.", stopped: "Stopped", failed: "Response incomplete", toolFailure: "Tool failed", toolSkipped: "Repeated call skipped" },
}
function resource(filename: string, values: number[], mime = "application/octet-stream") {
  const bytes = Uint8Array.from(values)
  const sha = createHash("sha256").update(bytes).digest("hex")
  const reference: StoredAttachmentReference = { sha, url: `/attachment/project/${sha}.bin`, size: bytes.length, filename, mime }
  return { reference, blob: new Blob([bytes]) }
}
function snapshot(parts: Record<string, unknown>[]) {
  return {
    session: { id: options.sessionID, title: "交接 *原文*", time: { created: now, updated: now } },
    messages: [{ info: { id: "msg_original", sessionID: options.sessionID, author: "user", role: "user", time: { created: now } }, parts }],
  }
}
async function open(blob: Blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false })
  const entries = await reader.getEntries()
  return {
    names: entries.map((entry) => entry.filename),
    text: (name: string) => entries.find((entry) => entry.filename === name)!.getData!(new TextWriter()),
    bytes: (name: string) => entries.find((entry) => entry.filename === name)!.getData!(new Uint8ArrayWriter()),
    close: () => reader.close(),
  }
}

test("completed tool files produce readable images and an original-byte offline ZIP", async () => {
  const image = resource("品牌封面 #1.asset", [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=", "base64")], "Image/PNG; profile=brand-original")
  const report = resource("核验 [原件].csv", [...new TextEncoder().encode("file,bytes\r\noriginal,68\r\n")], "text/csv")
  const resources = [image, report]
  const original = snapshot([
    { type: "text", text: "先读取原件。" },
    { type: "tool", tool: "read", state: { status: "completed", output: "原始工具结果", metadata: { original: true },
      attachments: resources.map(entry => ({ type: "file", ...entry.reference })),
    } },
    { type: "text", text: "原件已读取。" },
  ])
  const urls = resources.map(entry => attachmentDownloadUrl(entry.reference))
  expect(conversationAttachmentUrls(original, options.sessionID)).toEqual(urls)
  const markdown = conversationExport(original, { ...options, format: "markdown", attachmentDestination: { kind: "server", url: "https://example.test/corvus" } })
  const readable: Array<{ type: string; href: string }> = []
  marked.walkTokens(marked.lexer(markdown.text), token => {
    if (token.type === "image" || token.type === "link") readable.push({ type: token.type, href: token.href })
  })
  expect(readable).toEqual(urls.map((url, index) => ({ type: index === 0 ? "image" : "link", href: `https://example.test/corvus${url}` })))
  const result = await createConversationBundle(original, options, resources.map(entry => entry.reference),
    async reference => resources.find(entry => entry.reference.url === reference.url)!.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    const paths = resources.map(entry => `attachments/${entry.reference.filename}`)
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json", ...paths])
    expect(JSON.parse(await zip.text("conversation.json"))).toEqual(original)
    expect(JSON.parse(await zip.text("attachments.json"))).toEqual({ schemaVersion: 1, sessionID: options.sessionID,
      files: resources.map((entry, index) => ({ ...entry.reference, path: paths[index] })),
    })
    const references: Array<{ type: string; href: string }> = []
    marked.walkTokens(marked.lexer(await zip.text("conversation.md")), token => {
      if (token.type === "image" || token.type === "link") references.push({ type: token.type, href: decodeURIComponent(token.href) })
    })
    expect(references).toEqual(paths.map((href, index) => ({ type: index === 0 ? "image" : "link", href })))
    for (const [index, path] of paths.entries()) expect(await zip.bytes(path)).toEqual(new Uint8Array(await resources[index]!.blob.arrayBuffer()))
  } finally { await zip.close() }
})

test("two uploaded File Parts with shared bytes retain both original names in an offline ZIP", async () => {
  const entry = resource("甲方 #1 [原件].csv", [...new TextEncoder().encode("id,amount\r\nA01,12.30\r\n")], "text/csv")
  const names = [entry.reference.filename, "乙方 #2 (复核).csv"]
  const original = snapshot(names.map(filename => ({ type: "file", url: entry.reference.url, mime: entry.reference.mime, filename })))
  const result = await createConversationBundle(original, options, names.map(() => entry.reference), async () => entry.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    const paths = names.map(name => `attachments/${name}`)
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json", ...paths])
    expect(JSON.parse(await zip.text("conversation.json"))).toEqual(original)
    expect(JSON.parse(await zip.text("attachments.json"))).toEqual({ schemaVersion: 1, sessionID: options.sessionID,
      files: names.map((filename, index) => ({ ...entry.reference, filename, path: paths[index] })),
    })
    const links: string[] = []
    marked.walkTokens(marked.lexer(await zip.text("conversation.md")), token => { if (token.type === "link") links.push(token.href) })
    expect(links.map(decodeURIComponent)).toEqual(paths)
    for (const link of links) expect(await zip.bytes(decodeURIComponent(link))).toEqual(new Uint8Array(await entry.blob.arrayBuffer()))
  } finally { await zip.close() }
})

test("a directory File Part retains its logical name and one manifest extension", async () => {
  const entry = resource("资料目录", [...new TextEncoder().encode('{"version":1,"kind":"directory","path":"C:/资料"}')], DIRECTORY_REFERENCE_MIME)
  const original = snapshot([{ type: "file", ...entry.reference }])
  const result = await createConversationBundle(original, options, [entry.reference], async () => entry.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json", "attachments/资料目录.directory.json"])
    expect(JSON.parse(await zip.text("attachments.json")).files).toEqual([{ ...entry.reference, path: "attachments/资料目录.directory.json" }])
    expect(await zip.bytes("attachments/资料目录.directory.json")).toEqual(new Uint8Array(await entry.blob.arrayBuffer()))
    expect(JSON.parse(await zip.text("conversation.json"))).toEqual(original)
  } finally { await zip.close() }
})

test("named download destinations preserve both caller names in a portable ZIP", async () => {
  const first = resource("原包.zip", [0x50, 0x4b, 0, 255])
  const second = { ...first.reference, filename: "复核 #1 (O'Brien)🙂%.zip" }
  const references = [first.reference, second]
  const urls = references.map(reference => `${reference.url}?${new URLSearchParams({ download: reference.filename })}`)
  const original = snapshot([{ type: "text", text: urls.map((url, i) => `[交付${i + 1}](${url})`).join("\n\n") }])
  expect(conversationAttachmentUrls(original, options.sessionID)).toEqual(urls)
  const serverExport = conversationExport(original, { ...options, format: "markdown",
    attachmentDestination: { kind: "server", url: "https://example.test/corvus" } })
  const serverLinks: string[] = []
  marked.walkTokens(marked.lexer(serverExport.text), token => { if (token.type === "link") serverLinks.push(token.href) })
  expect(serverLinks.slice(0, 2)).toEqual(urls.map(url => `https://example.test/corvus${url}`))
  const result = await createConversationBundle(original, options, references, async () => first.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json",
      "attachments/原包.zip", "attachments/复核 #1 (O'Brien)🙂%.zip"])
    expect(JSON.parse(await zip.text("conversation.json"))).toEqual(original)
    expect(JSON.parse(await zip.text("attachments.json"))).toEqual({ schemaVersion: 1, sessionID: options.sessionID,
      files: references.map((reference, index) => ({ ...reference, path: zip.names[index + 3] })) })
    for (const name of zip.names.slice(3)) expect(await zip.bytes(name)).toEqual(new Uint8Array(await first.blob.arrayBuffer()))
    const tokens = marked.lexer(await zip.text("conversation.md")), links: string[] = []
    marked.walkTokens(tokens, token => { if (token.type === "link") links.push(token.href) })
    expect(links.slice(0, 2)).toEqual(zip.names.slice(3).map(name => name.split("/").map(encodeURIComponent).join("/")))
  } finally { await zip.close() }
})

test("a real ZIP preserves files, relative Markdown references and every original record", async () => {
  const workbook = resource("交接 #1 [计划]+.xlsx", [0, 1, 2, 255])
  const image = resource("CON.png", [137, 80, 78, 71], "image/png")
  const original = snapshot([
    { type: "text", text: `[账本 [复核]](${workbook.reference.url})\n\n\`[示例](${workbook.reference.url})\`` },
    { type: "file", url: image.reference.url, mime: "image/png", filename: "图 [#1] & work?.png" },
    { type: "text", text: `![原图](${image.reference.url})\n\n[网站](https://example.test/reference)` },
  ])
  const resources = [workbook, image, image]
  expect(conversationAttachmentUrls(original, options.sessionID)).toEqual([
    workbook.reference.url,
    attachmentDownloadUrl({ url: image.reference.url, filename: "图 [#1] & work?.png" }),
    image.reference.url,
  ])
  const result = await createConversationBundle(original, options, resources.map((entry) => entry.reference), async (reference) => resources.find((entry) => entry.reference.url === reference.url)!.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    expect({ filename: result.filename, mime: result.mime }).toEqual({ filename: "交接 _原文_ - ses_bundle.zip", mime: "application/zip" })
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json", "attachments/交接 #1 [计划]+.xlsx", "attachments/图 [#1] & work_.png", "attachments/_CON.png"])
    expect(JSON.parse(await zip.text("conversation.json"))).toEqual(original)
    const manifest = JSON.parse(await zip.text("attachments.json"))
    expect(manifest).toEqual({ schemaVersion: 1, sessionID: options.sessionID, files: resources.map((entry, index) => ({
      ...entry.reference, ...(index === 1 ? { filename: "图 [#1] & work?.png" } : {}), path: zip.names[index + 3],
    })) })
    for (let index = 0; index < resources.length; index++) expect(await zip.bytes(zip.names[index + 3]!)).toEqual(new Uint8Array(await resources[index]!.blob.arrayBuffer()))
    const tokens = marked.lexer(await zip.text("conversation.md")), links: string[] = [], records: unknown[] = []
    marked.walkTokens(tokens, (token) => {
      if (token.type === "link" || token.type === "image") links.push(token.href)
      if (token.type === "code" && token.lang === "json") records.push(JSON.parse(token.text))
    })
    expect(links).toEqual(["attachments/%E4%BA%A4%E6%8E%A5%20%231%20%5B%E8%AE%A1%E5%88%92%5D%2B.xlsx", "attachments/%E5%9B%BE%20%5B%231%5D%20%26%20work_.png", "attachments/_CON.png", "https://example.test/reference"])
    expect(records).toEqual([original.session, ...original.messages])
  } finally { await zip.close() }
})

test("archive member identities distinguish case-equal names and preserve Unicode and extensions", async () => {
  const resources = [resource("same.txt", [1]), resource("SAME.TXT", [2]), resource("界".repeat(70) + ".xlsx", [3])]
  const original = snapshot(resources.map((entry) => ({ type: "file", ...entry.reference })))
  const result = await createConversationBundle(original, options, resources.map((entry) => entry.reference), async (reference) => resources.find((entry) => entry.reference.url === reference.url)!.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json", "attachments/same.txt", "attachments/SAME (2).TXT", `attachments/${"界".repeat(65)}.xlsx`])
    expect(JSON.parse(await zip.text("attachments.json")).files.map((entry: StoredAttachmentReference) => entry.filename)).toEqual(resources.map((entry) => entry.reference.filename))
  } finally { await zip.close() }
})

test("selected sibling reports keep their original relative links and complete attachment bytes", async () => {
  const csvName = "逐行 #1 [账本]+%20.csv", jsonName = "完整 汇总.json"
  const text = `# 交付说明\n\n[CSV](${encodeURIComponent(csvName)})\n\n[JSON](${encodeURIComponent(jsonName)})\n`
  const encoder = new TextEncoder()
  const resources = [
    resource(csvName, [...encoder.encode("\uFEFFid,amount\r\nA01,8.30\r\n")], "text/csv"),
    resource(jsonName, [...encoder.encode('{"amount":"8.30"}\n')], "application/json"),
    resource("交付 说明.md", [...encoder.encode(text)], "text/markdown"),
  ]
  const original = snapshot(resources.map((entry) => ({ type: "file", ...entry.reference })))
  const result = await createConversationBundle(original, options, resources.map((entry) => entry.reference),
    async (reference) => resources.find((entry) => entry.reference.url === reference.url)!.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json",
      `attachments/${csvName}`, `attachments/${jsonName}`, "attachments/交付 说明.md"])
    expect(await zip.text("attachments/交付 说明.md")).toBe(text)
    const links: string[] = []
    marked.walkTokens(marked.lexer(await zip.text("attachments/交付 说明.md")), (token) => {
      if (token.type === "link") links.push(token.href)
    })
    expect(links.map(decodeURIComponent)).toEqual([csvName, jsonName])
    for (const [index, link] of links.entries()) {
      expect(await zip.bytes(`attachments/${decodeURIComponent(link)}`))
        .toEqual(new Uint8Array(await resources[index]!.blob.arrayBuffer()))
    }
    expect(JSON.parse(await zip.text("conversation.json"))).toEqual(original)
  } finally { await zip.close() }
})

test("an unrepresentable filename reports the existing reference error with its original budget cause", async () => {
  const entry = resource(`original.${"x".repeat(200)}`, [1])
  await expect(createConversationBundle(snapshot([{ type: "file", ...entry.reference }]), options, [entry.reference],
    async () => entry.blob, new AbortController().signal)).rejects.toMatchObject({
      name: "ConversationBundleError", code: "ATTACHMENT_REFERENCE_INVALID", subject: entry.reference.filename,
      cause: { name: "ArtifactFilenameLimitError", filename: entry.reference.filename, byteLimit: 200 },
    })
})

test("an empty conversation produces its three complete documents", async () => {
  const original = { ...snapshot([]), messages: [] }
  const result = await createConversationBundle(original, options, [], async () => new Blob([]), new AbortController().signal)
  const zip = await open(result.blob)
  try {
    expect(zip.names).toEqual(["conversation.md", "conversation.json", "attachments.json"])
    expect(JSON.parse(await zip.text("conversation.json"))).toEqual(original)
    expect(JSON.parse(await zip.text("attachments.json"))).toEqual({ schemaVersion: 1, sessionID: options.sessionID, files: [] })
    expect((await zip.text("conversation.md")).split("\n\n").at(-1)).toBe(options.labels.empty + "\n")
  } finally { await zip.close() }
})

test("the maximum declared attachment count produces a complete ZIP", async () => {
  const resources = Array.from({ length: CONVERSATION_BUNDLE_LIMITS.attachments }, (_, index) => resource(`${index}.bin`, [index]))
  const original = snapshot(resources.map((entry) => ({ type: "file", ...entry.reference })))
  const result = await createConversationBundle(original, options, resources.map((entry) => entry.reference), async (reference) => resources.find((entry) => entry.reference.url === reference.url)!.blob, new AbortController().signal)
  const zip = await open(result.blob)
  try {
    expect(zip.names.length).toBe(131)
    expect(JSON.parse(await zip.text("attachments.json")).files.length).toBe(128)
    expect(await zip.bytes("attachments/127.bin")).toEqual(Uint8Array.from([127]))
  } finally { await zip.close() }
})

test.each([
  ["count", "ATTACHMENT_COUNT_LIMIT"],
  ["bytes", "ATTACHMENT_BYTES_LIMIT"],
  ["metadata", "ATTACHMENT_REFERENCE_INVALID"],
  ["missing", "ATTACHMENT_REFERENCE_INVALID"],
  ["size", "ATTACHMENT_SIZE_MISMATCH"],
] as const)("%s input returns the explicit bundle error contract", async (kind, code) => {
  const entry = resource("original.bin", [1])
  const resources = kind === "count" ? Array.from({ length: 129 }, (_, index) => resource(`${index}.bin`, [index])) : [entry]
  const original = snapshot(resources.map((item) => ({ type: "file", ...item.reference })))
  const references = kind === "missing" ? [] : resources.map((item) => ({ ...item.reference, ...(kind === "bytes" ? { size: CONVERSATION_BUNDLE_LIMITS.bytes + 1 } : kind === "metadata" ? { url: "/attachment/project/different.bin" } : {}) }))
  await expect(createConversationBundle(original, options, references, async () => kind === "size" ? new Blob([]) : entry.blob, new AbortController().signal))
    .rejects.toMatchObject({ name: "ConversationBundleError", code })
})

test.each(["before", "read"])("%s cancellation retains the original reason after ZIP cleanup", async (phase) => {
  const entry = resource("original.bin", [1]), controller = new AbortController(), reason = new Error("owned cancellation")
  if (phase === "before") controller.abort(reason)
  const original = snapshot([{ type: "file", ...entry.reference }])
  await expect(createConversationBundle(original, options, [entry.reference], async () => { controller.abort(reason); return entry.blob }, controller.signal)).rejects.toBe(reason)
})

test("a selected stored destination requires its exact bundle path", () => {
  const entry = resource("original.bin", [1])
  expect(() => conversationExport(snapshot([{ type: "file", ...entry.reference }]), { ...options, attachmentDestination: { kind: "bundle", paths: new Map() }, format: "markdown" }))
    .toThrow(expect.objectContaining({ name: "ConversationExportError", code: "INVALID_CONVERSATION_EXPORT", field: "attachmentDestination.paths" }))
})

test("an invalid uploaded file returns its original snapshot field error", () => {
  expect(() => conversationAttachmentUrls(snapshot([{ type: "file", url: 42, mime: "image/png" }]), options.sessionID))
    .toThrow(expect.objectContaining({ name: "ConversationExportError", code: "INVALID_CONVERSATION_EXPORT", field: "messages[0].parts[0].url" }))
})
