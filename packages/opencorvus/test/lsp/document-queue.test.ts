import { expect, test } from "bun:test"
import path from "node:path"
import { LspClient } from "@/lsp/client"
import { memoryDirectory } from "../fixture/memory"

// Hold the first read until the independent document answers. Read the text
// at response time so an interleaved change would corrupt the result.
const peer = String.raw`
const docs = new Map()
let held
let buffer = Buffer.alloc(0)
function respond(id, result) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, result })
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
    const doc = params?.textDocument
    if (method === "exit") process.exit(0)
    if (!doc) { if (id !== undefined) respond(id, {}); continue }
    if (method === "textDocument/didOpen") docs.set(doc.uri, doc.text)
    if (method === "textDocument/didChange") docs.set(doc.uri, params.contentChanges[0].text)
    if (id === undefined) continue
    const read = () => respond(id, { method, text: docs.get(doc.uri) })
    if (method === "textDocument/hover") { held = read; continue }
    read()
    if (doc.uri.endsWith("other.ts")) held()
  }
})
`

test("a language server reads the admitted text while another document proceeds concurrently", async () => {
  await using project = await memoryDirectory()
  const client = new LspClient({ id: "ordered", command: [process.execPath, "-e", peer], cwd: project.path })
  try {
    const file = path.join(project.path, "first.ts")
    const pos = { line: 0, character: 0 }
    await client.ready()
    const values = await Promise.all([
      client.hover(file, "first", pos),
      client.definition(file, "second", pos),
      client.references(file, "third", pos),
      client.documentSymbols(file, "fourth"),
      client.documentSymbols(path.join(project.path, "other.ts"), "independent"),
    ])
    expect(values).toEqual([
      { method: "textDocument/hover", text: "first" },
      { method: "textDocument/definition", text: "second" },
      { method: "textDocument/references", text: "third" },
      { method: "textDocument/documentSymbol", text: "fourth" },
      { method: "textDocument/documentSymbol", text: "independent" },
    ])
  } finally {
    await client.dispose()
  }
}, 30_000)
