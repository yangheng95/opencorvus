import { expect, test } from "bun:test"
import ts from "typescript"
import {
  createOpenCorvusClient,
  type AttachmentGetErrors,
  type AttachmentReferenceErrors,
  type ProjectDirectoryIntegrityError,
} from "../src/client.js"
import { buildClientParams } from "../src/gen/core/params.gen.js"

// Bun erases the type assertions below. Check the same call sites against
// the generated declarations when this harness runs after regeneration.
function checkGeneratedTypes() {
  const program = ts.createProgram([import.meta.path], {
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    module: ts.ModuleKind.Preserve,
    target: ts.ScriptTarget.ESNext,
    types: ["bun"],
  })
  const source = program.getSourceFile(import.meta.path)
  if (!source) throw new Error("Could not load the SDK contract test")
  const diagnostics = program.getSemanticDiagnostics(source)
  if (diagnostics.length) {
    throw new Error(diagnostics.map(issue => ts.flattenDiagnosticMessageText(issue.messageText, "\n")).join("\n"))
  }
}

test("DP-04: attachment.reference and attachment.get narrow the directory discovery error on HTTP 400", async () => {
  checkGeneratedTypes()
  const directory = "/missing/工作区"
  const failure = {
    name: "ProjectDirectoryIntegrityError",
    data: { directory, reason: "missing", message: "Project directory is missing" },
  } as const satisfies Extract<AttachmentGetErrors[400], ProjectDirectoryIntegrityError>
    & Extract<AttachmentReferenceErrors[400], ProjectDirectoryIntegrityError>
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json(failure, { status: 400 }),
  })
  try {
    const sdk = createOpenCorvusClient({ baseUrl: server.url.href })
    const target = { projectID: "prj_owner", name: "note.txt", directory }
    for (const result of [await sdk.attachment.reference(target), await sdk.attachment.get(target)]) {
      expect(result.response?.status).toBe(400)
      const error = result.error
      if (typeof error !== "object" || !error || !("name" in error) || error.name !== "ProjectDirectoryIntegrityError") {
        throw new Error("Expected a project directory integrity error")
      }
      const narrowed: ProjectDirectoryIntegrityError = error
      expect(narrowed.data).toEqual(failure.data)
    }
  } finally {
    await server.stop(true)
  }
}, 60_000)

test("DP-06: typed directory headers and queries select one literal project on the wire", async () => {
  const unicode = "D:/项目/文档 📚 + %20"
  const literal = "D:/workspace/100%25+literal"
  const chosen = "D:/指定/selected"
  const received: Array<{ query: string[]; header: string | null }> = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      received.push({
        query: new URL(request.url).searchParams.getAll("directory"),
        header: request.headers.get("x-opencorvus-directory"),
      })
      return Response.json({ id: "prj_owner" })
    },
  })
  try {
    const sdk = createOpenCorvusClient({ baseUrl: server.url.href, directory: "D:/default" })
    await sdk.project.current({ "x-opencorvus-directory": unicode }, { throwOnError: true })
    await sdk.lsp.problems({ "x-opencorvus-directory": unicode, limit: 1 }, { throwOnError: true })
    await sdk.project.current({ "x-opencorvus-directory": literal }, { throwOnError: true })
    await sdk.project.current({ "x-opencorvus-directory": unicode, directory: chosen }, { throwOnError: true })
    await sdk.project.current({ directory: chosen, "x-opencorvus-directory": literal }, { throwOnError: true })
    expect(received).toEqual([
      { query: [unicode], header: null },
      { query: [unicode], header: null },
      { query: [], header: literal },
      { query: [chosen], header: null },
      { query: [chosen], header: null },
    ])
    const fields = [{ args: [{ in: "headers", key: "dir", map: "X-OpenCorvus-Directory" }] }] as const
    expect(buildClientParams([{ dir: unicode }], fields).query).toEqual({ directory: unicode })
    expect(buildClientParams([{ dir: "/café" }], fields).headers).toEqual({ "X-OpenCorvus-Directory": "/café" })
  } finally {
    await server.stop(true)
  }
})

test("DP-08: omitted fork, problems and session config bodies send zero bytes while empty JSON sends {}", async () => {
  const received: string[][] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      received.push([request.method, new URL(request.url).pathname, await request.text()])
      return Response.json({})
    },
  })
  try {
    const sdk = createOpenCorvusClient({ baseUrl: server.url.href, directory: "/workspace" })
    const sessionID = "ses_source"
    await sdk.session.fork({ sessionID }, { throwOnError: true })
    await sdk.session.fork({ sessionID, body: {} }, { throwOnError: true })
    // These methods bind flat fields. An explicitly supplied undefined field
    // creates a body object whose JSON representation is exactly {}.
    await sdk.lsp.problems()
    await sdk.lsp.problems({ paths: undefined }, { throwOnError: true })
    await sdk.session.config.update({ sessionID }, { throwOnError: true })
    await sdk.session.config.update({ sessionID, model: undefined }, { throwOnError: true })
    expect(received).toEqual([
      ["POST", "/session/ses_source/fork", ""],
      ["POST", "/session/ses_source/fork", "{}"],
      ["POST", "/lsp/problems", ""],
      ["POST", "/lsp/problems", "{}"],
      ["PATCH", "/session/ses_source/config", ""],
      ["PATCH", "/session/ses_source/config", "{}"],
    ])
  } finally {
    await server.stop(true)
  }
})
