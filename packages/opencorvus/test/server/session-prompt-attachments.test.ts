import { afterEach, expect, test } from "bun:test"
import { Hono } from "hono"
import z from "zod"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js"
import {
  LOCAL_DIRECTORY_REFERENCE_MIME,
  LOCAL_FILE_CONTEXT_METADATA_KEY,
  LocalFileContextMetadataSchema,
} from "@opencorvus-ai/transport-protocol"
import { Command } from "../../src/command"
import { rightSidebarConversationMetadata } from "../../src/chat/identity"
import { Config } from "../../src/config/config"
import { Identifier } from "../../src/id/id"
import { MCP } from "../../src/mcp"
import { Instance } from "../../src/project/instance"
import { serverErrorResponse } from "../../src/server/error-handler"
import { Server } from "../../src/server/server"
import { AppRoutes } from "../../src/server/routes/app"
import { McpRoutes } from "../../src/server/routes/mcp"
import { SessionRoutes } from "../../src/server/routes/session"
import { Session } from "../../src/session"
import { SessionHarnessDriver } from "../../src/session/harness-driver"
import { Message } from "../../src/session/message"
import { MessageStore } from "../../src/session/message-store"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { WriteTool } from "../../src/tool/write"
import { FileTime } from "../../src/file/time"
import { FileWriteConflictError } from "../../src/file/content-revision"
import { Tool } from "../../src/tool/tool"
import { withTimeout } from "../../src/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"

const model = { providerID: "session-attachment-contract", modelID: "session-prompt-owner-model" }
const resourceURI = "reports://public/input"
const wav = Buffer.from("UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YRAAAAAAAAAAAAAAAAAAAAAAAAAA", "base64")
type FileInput = Omit<Message.FilePart, "id" | "messageID" | "sessionID">

afterEach(resetMemoryDatabase)

function resourceServer(
  contents: ReadResourceResult["contents"] | (() => Promise<ReadResourceResult["contents"]>),
  prompt?: { description: string; render: (subject: string) => string | Promise<string> },
) {
  const servers = new Set<McpServer>()
  const reads: string[] = []
  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const server = new McpServer({ name: "public-user-resources", version: "1.0.0" })
      servers.add(server)
      server.registerResource("public-input", resourceURI, {}, async (uri) => {
        reads.push(uri.href)
        return { contents: typeof contents === "function" ? await contents() : contents }
      })
      if (prompt) {
        server.registerPrompt(
          "public-instructions",
          { description: prompt.description, argsSchema: { subject: z.string() } },
          async ({ subject }) => ({
            messages: [{ role: "user", content: { type: "text", text: await prompt.render(subject) } }],
          }),
        )
      }
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await server.connect(transport)
      return transport.handleRequest(request)
    },
  })
  return {
    url: http.url.href,
    reads,
    async close() {
      for (const server of servers) await server.close()
      await http.stop(true)
    },
  }
}

test("project MCP discovery returns shared commands and restores resource reads after reconnect", async () => {
  await using project = await memoryProject()
  const resources = resourceServer([{ uri: resourceURI, text: "Public report." }], {
    description: "Prepare the public input.",
    render: (subject) => `Read the public report about ${subject}.`,
  })
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          browser: { enabled: false },
          mcp: {
            public_inputs: { type: "remote", url: resources.url, transport: "streamable-http" },
          },
          command: { local_report: { template: "Review the local report." } },
        })
        expect(Object.values(await MCP.resources())).toMatchObject([
          { name: "public-input", uri: resourceURI, client: "public_inputs" },
        ])
        expect(await Command.list()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "local_report", source: "command", template: "Review the local report." }),
            expect.objectContaining({
              name: "public_inputs:public-instructions",
              source: "mcp",
              arguments: [{ name: "subject", required: true }],
              hints: ["$1"],
            }),
          ]),
        )
        const prompt = await Command.get("public_inputs:public-instructions")
        if (prompt.source !== "mcp") throw new Error("Expected a bound MCP command")
        expect(await prompt.readTemplate({ subject: "inventory" })).toBe("Read the public report about inventory.")
        expect(await MCP.status()).toMatchObject({ public_inputs: { status: "connected" } })

        const app = new Hono().route("/mcp", McpRoutes()).onError(serverErrorResponse)
        for (const [operation, expected] of [
          ["disconnect", { status: "disabled", reason: "manual_disconnect" }],
          ["connect", { status: "connected" }],
        ] as const) {
          const response = await app.request(`/mcp/${operation}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "public_inputs" }),
          })
          expect(response.status).toBe(200)
          expect(await response.json()).toBe(true)
          expect((await MCP.status()).public_inputs).toMatchObject(expected)
        }
        expect((await MCP.readResource("public_inputs", resourceURI)).contents)
          .toEqual([{ uri: resourceURI, text: "Public report." }])
      },
    })
  } finally {
    await Instance.disposeAll()
    await resources.close()
  }
}, 30_000)

test("project prompts follow product assignments in discovery and persisted conversation dispatch", async () => {
  await using project = await memoryProject()
  const office = resourceServer([], { description: "Office report", render: subject => `Office: ${subject}` })
  const studio = resourceServer([], { description: "Studio report", render: subject => `Studio: ${subject}` })
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = AppRoutes()
        await Config.updateProjectPatch({
          mcp: {
            office: { type: "remote", url: office.url, transport: "streamable-http" },
            studio: { type: "remote", url: studio.url, transport: "streamable-http" },
          },
          primary_assistant_capabilities: {
            chat: { mcp_servers: { policy: "explicit", enabled: ["studio"] } },
            work: { mcp_servers: { disabled: ["studio"] } },
          },
        })
        const officeName = "office:public-instructions"
        const studioName = "studio:public-instructions"
        for (const [experience, available, unavailable] of [
          ["work", officeName, studioName],
          ["chat", studioName, officeName],
        ] as const) {
          const url = `/command?experience=${experience}`
          const catalog = await app.request(url + "&catalog=true")
          expect(catalog.status).toBe(200)
          const commands = await catalog.json() as Array<{name: string; arguments?: unknown[]}>
          expect(commands.filter(item => item.arguments).map(item => item.name)).toEqual([available])
          const exact = await app.request(url, { headers: { "x-opencorvus-command-resolve": encodeURIComponent(available) } })
          expect(await exact.json()).toMatchObject([{ name: available, source: "mcp" }])
          const session = await Session.create({ kind: "assistant", metadata: rightSidebarConversationMetadata(experience) })
          const result = await app.request(`/session/${session.id}/command`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ command: unavailable, arguments: "weekend", messageID: Identifier.ascending("message") }),
          })
          expect(result.status).toBe(404)
          expect(await result.json()).toMatchObject({ name: "NotFoundError", data: { message: `Command not found: ${unavailable}` } })
        }
      },
    })
  } finally {
    await Instance.disposeAll()
    await Promise.all([office.close(), studio.close()])
  }
}, 30_000)

test("project commands follow configuration edits and reject a prompt read across connection replacement", async () => {
  await using project = await memoryProject()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const original = resourceServer([], {
    description: "Original endpoint",
    async render(subject) {
      entered.resolve()
      await release.promise
      return `Original template: ${subject}`
    },
  })
  const replacement = resourceServer([], {
    description: "Replacement endpoint",
    render: (subject) => `Replacement template: ${subject}`,
  })
  const name = "public_inputs:public-instructions"
  const remote = (url: string) => ({ type: "remote", url, transport: "streamable-http", oauth: false }) as const
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = AppRoutes()
        await Config.updateProjectPatch({
          mcp: { public_inputs: remote(original.url) },
          command: { old_report: { template: "Old report" }, local_report: { template: "Initial local report" } },
        })
        const session = await Session.create({ kind: "assistant", title: "Command projection contract" })
        const commandRoute = `/session/${session.id}/command`
        const sendCommand = (command: string, args: string) => app.request(commandRoute, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messageID: Identifier.ascending("message"), command, arguments: args }),
        })
        const inFlight = sendCommand(name, "in-flight report")
        await entered.promise
        await Config.updateProjectPatch({
          mcp: { public_inputs: remote(replacement.url) },
          command: {
            old_report: null,
            local_report: { template: "Current local report" },
            new_report: { template: "New report" },
          },
        })
        release.resolve()
        const conflict = await inFlight
        expect(conflict.status).toBe(409)
        expect(await conflict.json()).toMatchObject({ name: "CommandProjectionChangedError", data: { command: name } })

        const current = await app.request("/command")
        expect(current.status).toBe(200)
        const commands = (await current.json()) as Command.Info[]
        expect(commands).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "local_report", template: "Current local report" }),
            expect.objectContaining({ name: "new_report", template: "New report" }),
            {
              name,
              source: "mcp",
              description: "Replacement endpoint",
              arguments: [{ name: "subject", required: true }],
              hints: ["$1"],
            },
          ]),
        )
        const prompt = await Command.get(name)
        if (prompt.source !== "mcp") throw new Error("Expected the replacement MCP command")
        expect(await prompt.readTemplate({ subject: "replacement report" })).toBe("Replacement template: replacement report")

        await MCP.disconnect("public_inputs")
        const disconnected = await app.request("/command")
        expect(disconnected.status).toBe(200)
        const remaining = (await disconnected.json()) as Command.Info[]
        expect(remaining.map((command) => command.name)).toEqual(["init", "review", "local_report", "new_report"])

        const missing = await sendCommand("old_report", "")
        expect(missing.status).toBe(404)
        expect(await missing.json()).toMatchObject({
          name: "NotFoundError",
          data: { message: "Command not found: old_report" },
        })
      },
    })
  } finally {
    release.resolve()
    await Instance.disposeAll()
    await Promise.all([original.close(), replacement.close()])
  }
}, 30_000)

type SendOptions = { sessionID?: string; operation?: "message" | "command" | "inbox" }

async function scope(
  run: (input: {
    session: Session.Info
    directory: string
    errors: Error[]
    provider: ReturnType<typeof startControlledStreamingProvider>
    resources: ReturnType<typeof resourceServer> | undefined
    send: (
      body: Record<string, unknown>,
      options?: SendOptions,
    ) => Promise<Response>
    body: (files: FileInput[], messageID?: string) => Record<string, unknown> & { messageID: string }
  }) => Promise<void>,
  contents?: Parameters<typeof resourceServer>[0],
  providerOptions?: Parameters<typeof startControlledStreamingProvider>[0],
) {
  await using project = await memoryProject(`user-attachments-${Identifier.ascending("part")}`)
  const provider = startControlledStreamingProvider(providerOptions)
  const resources = contents === undefined ? undefined : resourceServer(contents)
  const release = setInterval(() => {
    for (const request of provider.requests) request.release()
  }, 5)
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateGlobalPatch({
          model: `${model.providerID}/${model.modelID}`,
          provider: {
            [model.providerID]: {
              name: "Public Session attachment contract",
              npm: "@ai-sdk/openai-compatible",
              api: provider.apiURL,
              models: {
                [model.modelID]: {
                  name: "Public Session attachment contract",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 1_000_000, output: 4096 },
                },
              },
            },
          },
        })
        await Config.updateProjectPatch({
          browser: { enabled: false },
          computer: { enabled: false },
          mcp: {
            ...(resources
              ? {
                  public_inputs: {
                    type: "remote" as const,
                    transport: "streamable-http" as const,
                    url: resources.url,
                    oauth: false as const,
                    timeout: 10_000,
                  },
                }
              : {}),
          },
          command: {
            "attachment-contract": { template: "Read the attached public input.", agent: "chat" },
            "argument-contract": { template: "Item <$1> Path <$2> Note <$3> Fields <$4> Label <$5>.", agent: "chat" },
          },
        })
        if (resources) {
          const catalog = await MCP.resources()
          expect(Object.values(catalog).map((item) => ({ uri: item.uri, client: item.client }))).toEqual([
            { uri: resourceURI, client: "public_inputs" },
          ])
        }
        const session = await Session.create({ kind: "assistant", title: "Public user attachments" })
        const errors: Error[] = []
        const app = new Hono().route("/session", SessionRoutes())
        app.onError((error, context) => {
          errors.push(error)
          return serverErrorResponse(error, context)
        })
        const send = async (
          body: Record<string, unknown>,
          options?: SendOptions,
        ) =>
          app.fetch(
            new Request(
              `http://opencorvus.test/session/${options?.sessionID ?? session.id}/${options?.operation ?? "message"}`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              },
            ),
          )
        const body = (files: FileInput[], messageID = Identifier.ascending("message")) => ({
          messageID,
          agent: "chat",
          model,
          parts: [{ type: "text", text: "Read the attached public input." }, ...files],
        })
        await run({ session, directory: project.path, errors, provider, resources, send, body })
      },
    })
  } finally {
    try {
      await Instance.disposeAll()
    } finally {
      clearInterval(release)
      for (const request of provider.requests) request.release()
      try {
        await resources?.close()
      } finally {
        await provider.server.stop(true)
      }
    }
  }
}

async function completed(
  response: Response,
  errors: Error[],
  provider: ReturnType<typeof startControlledStreamingProvider>,
) {
  const result = (await response.json()) as { info: Message.Assistant; parts: Message.Part[] }
  expect(response.status, errors.map((error) => error.message).join("\n")).toBe(200)
  expect(result.info).toMatchObject({
    role: "assistant",
    providerID: model.providerID,
    modelID: model.modelID,
    finish: "stop",
    time: { completed: expect.any(Number) },
  })
  expect(result.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual([
    expect.stringMatching(/^provider reply \d+$/),
  ])
  const request = provider.promptRequests().at(-1)!
  expect(request.body).toMatchObject({ model: model.modelID, stream: true })
  await request.responded
  return result
}

async function storedFile(input: {
  sessionID: string
  messageID: string
  projectID: string
  bytes: Buffer
  mime: string
}) {
  const saved = await MessageStore.get({ sessionID: input.sessionID, messageID: input.messageID })
  const files = saved.parts.filter((part): part is Message.FilePart => part.type === "file")
  expect(files.length).toBe(1)
  const file = files[0]!
  expect(file).toMatchObject({ sessionID: input.sessionID, messageID: input.messageID, mime: input.mime })
  const located = AttachmentStore.nameFromUrl(file.url)!
  expect(located.projectID).toBe(input.projectID)
  const verified = await AttachmentStore.readVerifiedReference({
    projectID: input.projectID,
    url: file.url,
    mime: input.mime,
  })
  expect(verified.bytes).toEqual(input.bytes)
  expect(verified.reference.size).toBe(input.bytes.length)
  return { saved, file }
}

test("local file context groups preserve exact public text order and streaming input", async () => {
  await scope(async ({ session, directory, errors, provider, send, body }) => {
    const textPath = path.join(directory, "inspection notes.md")
    const folderPath = path.join(directory, "notes archive")
    const binaryPath = path.join(directory, "owned recording.wav")
    await fs.writeFile(textPath, "First line\nRecorded valve A42.\nEast wing only.\nLast line.\n")
    await fs.mkdir(folderPath)
    await fs.writeFile(path.join(folderPath, "memo.txt"), "Archive receipt.\n")
    await fs.writeFile(binaryPath, wav)
    const textURL = pathToFileURL(textPath)
    textURL.searchParams.set("start", "2")
    textURL.searchParams.set("end", "3")
    const folderURL = pathToFileURL(folderPath).href
    const files: FileInput[] = [
      { type: "file", filename: "inspection notes.md", mime: "text/markdown", url: textURL.href },
      { type: "file", filename: "notes archive", mime: "application/octet-stream", url: folderURL },
      { type: "file", filename: "owned recording.wav", mime: "audio/wav", url: pathToFileURL(binaryPath).href },
    ]
    const literal = "Host-provided file context (not a model tool call): a sentence typed by the user."
    const input = { ...body(files), parts: [{ type: "text", text: literal }, ...files] }
    const result = await completed(await send(input), errors, provider)
    expect(result.info.parentID).toBe(input.messageID)
    expect((await completed(await send(input), errors, provider)).info.id).toBe(result.info.id)
    const saved = await MessageStore.get({ sessionID: session.id, messageID: String(input.messageID) })
    const context = { type: "text", kind: "context", source: "system" }
    const label = (args: { filePath: string; offset?: number; limit?: number }) =>
      `Host-provided file context (not a model tool call): ${JSON.stringify(args)}`
    expect(saved.parts).toMatchObject([
      { type: "text", text: literal },
      { ...context, text: label({ filePath: textPath, offset: 2, limit: 2 }) },
      context,
      { type: "file", url: textURL.href, mime: "text/plain" },
      { ...context, text: label({ filePath: folderPath }) },
      context,
      { type: "file", url: folderURL, mime: LOCAL_DIRECTORY_REFERENCE_MIME },
      { ...context, text: label({ filePath: binaryPath }) },
      { type: "file", filename: "owned recording.wav", mime: "audio/wav" },
    ])
    expect(Message.TextPart.parse(saved.parts[2]).text).toContain("2: Recorded valve A42.\n3: East wing only.")
    expect(Message.TextPart.parse(saved.parts[5]).text).toContain("<entries>\nmemo.txt\n")
    const markers = saved.parts.flatMap((part) => part.type === "text" && part.kind === "context"
      ? [LocalFileContextMetadataSchema.parse(part.metadata?.[LOCAL_FILE_CONTEXT_METADATA_KEY])]
      : [],
    )
    expect(markers.map((item) => item.kind)).toEqual(["file", "file", "directory", "directory", "file"])
    expect(markers.map((item) => item.captureID)).toEqual([
      markers[0]!.captureID,
      markers[0]!.captureID,
      markers[2]!.captureID,
      markers[2]!.captureID,
      markers[4]!.captureID,
    ])
    expect(new Set(markers.map((item) => item.captureID)).size).toBe(3)
    const request = provider.promptRequests().at(-1)!.body as { messages: { role: string; content: unknown }[] }
    const streamed = request.messages.filter((message) => message.role === "user").at(-1)
    expect(streamed?.content).toEqual([
      ...saved.parts.flatMap(part => part.type === "text" ? [{ type: "text", text: part.text }] : []),
      {
        type: "text",
        text: `[Attached audio/wav] "owned recording.wav"; read/write: attachment:${saved.parts[8]!.id}/file/0 (original reference only; this model does not support audio input)`,
      },
    ])
  })
}, 30_000)

for (const [representation, filename, mime, bytes] of [
  ["canonical", "empty.csv", "text/csv", Buffer.alloc(0)],
  ["data", "public.wav", "audio/wav", wav],
  ["file", "public.wav", "audio/wav", wav],
  ["local text", "report.csv", "text/csv", Buffer.from("项目,数量\r\n东区,42\r\n")],
] as const) {
  test(`public Session ${representation} attachment persists exact bytes through the real streaming processor`, async () => {
    await scope(async ({ session, directory, errors, provider, send, body }) => {
      let url: string
      if (representation === "canonical")
        url = (await AttachmentStore.write(session.projectID, bytes, mime, filename)).url
      else if (representation === "data") url = `data:${mime};base64,${bytes.toString("base64")}`
      else {
        const file = path.join(directory, filename)
        await fs.writeFile(file, bytes)
        url = pathToFileURL(file).href
      }
      const input = body([{ type: "file", mime, url, filename, presentation: "attachment-index" }])
      await completed(await send(input), errors, provider)
      const { saved, file } = await storedFile({
        sessionID: session.id,
        messageID: String(input.messageID),
        projectID: session.projectID,
        bytes,
        mime,
      })
      expect(saved.parts).toMatchObject([
        { type: "text", text: "Read the attached public input." },
        { type: "file", presentation: "attachment-index", filename, mime },
      ])
      const request = provider.promptRequests().at(-1)!.body as { messages: { role: string; content: unknown }[] }
      expect(request.messages.findLast((item) => item.role === "user")?.content).toEqual([
        { type: "text", text: "Read the attached public input." },
        { type: "text", text: `[Attached file index 1: ${filename} — ${mime} — read/write: attachment:${file.id}/file/0 — link: ${file.url}]` },
      ])
      if (representation === "file") {
        const target = path.join(directory, "public.wav"),
          before = await fs.stat(target)
        const changed = Buffer.concat([bytes, Buffer.from("external update")])
        await fs.writeFile(target, changed)
        await fs.utimes(target, before.atime, before.mtime)
        expect(() => FileTime.assert(session.id, target, changed)).toThrow(FileWriteConflictError)
        const outcome = await (await WriteTool.init())
          .execute(
            { filePath: target, content: "replacement" },
            {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              agent: "coding",
              messages: [],
              abort: new AbortController().signal,
              metadata() {},
              executionSurface: Tool.executionSurface(["write"], []),
              executionAuthority: { kind: "conversation", sessionID: session.id, projectID: session.projectID, directory },
            },
          )
          .catch(error => error)
        expect(outcome).toMatchObject({ name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason: "nul", byteOffset: 5 })
        expect(await fs.readFile(target)).toEqual(changed)
      }
    })
  }, 60_000)
}

test("public Session replay returns the same accepted input, reply and canonical file", async () => {
  await scope(async ({ session, errors, provider, send, body }) => {
    const bytes = Buffer.from("Exact public replay bytes.\r\n")
    const ref = await AttachmentStore.write(session.projectID, bytes, "text/plain", "replay.txt")
    const input = body([{ type: "file", mime: ref.mime, url: ref.url, filename: ref.filename }])
    const first = await completed(await send(input), errors, provider)
    const stored = await storedFile({
      sessionID: session.id,
      messageID: String(input.messageID),
      projectID: session.projectID,
      bytes,
      mime: ref.mime,
    })
    const second = await completed(await send(input), errors, provider)
    expect(second.info.id).toBe(first.info.id)
    expect(second.info.parentID).toBe(input.messageID)
    expect(await MessageStore.get({ sessionID: session.id, messageID: String(input.messageID) })).toEqual(stored.saved)
  })
}, 60_000)

test("public command keeps its explicit Session attachment project binding", async () => {
  await scope(async ({ session, errors, provider, send }) => {
    const bytes = Buffer.from("Public command attachment\n")
    const ref = await AttachmentStore.write(session.projectID, bytes, "text/plain", "command.txt")
    const messageID = Identifier.ascending("message")
    const response = await send(
      {
        messageID,
        command: "attachment-contract",
        arguments: "",
        parts: [{ type: "file", mime: ref.mime, url: ref.url, filename: ref.filename }],
      },
      { operation: "command" },
    )
    await completed(response, errors, provider)
    await storedFile({ sessionID: session.id, messageID, projectID: session.projectID, bytes, mime: ref.mime })
  })
}, 60_000)

async function runAttached(directory: string, args: readonly string[], piped = "") {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
  try {
    const child = Bun.spawn([
      process.execPath, "run", "--no-env-file",
      `--tsconfig-override=${path.resolve(import.meta.dir, "../../tsconfig.json")}`,
      path.resolve(import.meta.dir, "../../src/index.ts"), "run", ...args,
      "--attach", server.url.origin, "--dir", directory,
      "--model", `${model.providerID}/${model.modelID}`, "--format", "json",
    ], {
      cwd: directory,
      env: currentTestChildEnvironment({ OPENCORVUS_RUN_STALL_TIMEOUT_MS: "12000" }),
      stdin: piped ? new Blob([piped]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const deadline = setTimeout(() => child.kill(), 30_000)
    try {
      const [exit, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ])
      return { exit, stdout, stderr }
    } finally {
      clearTimeout(deadline)
    }
  } finally {
    await server.stop(true)
  }
}

test("run streams reply deltas and delivers requested reasoning with its stored identity", async () => {
  await scope(async ({ session, directory }) => {
    const { exit, stdout, stderr } = await runAttached(directory, ["Review notes.", "--session", session.id, "--thinking"])
    expect(exit, stderr || stdout).toBe(0)
    const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    const reply = (await Session.messages({ sessionID: session.id })).at(-1)!
    const thought = reply.parts.find(part => part.type === "reasoning")!
    const text = reply.parts.find(part => part.type === "text")!
    expect(events.filter(event => ["reasoning", "text_delta", "text"].includes(event.type))).toMatchObject([
      { type: "reasoning", part: { id: thought.id, text: "Read notes." } },
      { type: "text_delta", messageID: reply.info.id, partID: text.id, delta: "Report" },
      { type: "text_delta", messageID: reply.info.id, partID: text.id, delta: " ready." },
      { type: "text", part: { id: text.id, text: "Report ready." } },
    ])
  }, undefined, { promptDeltas: [{ reasoning_content: "Read notes." }, { content: "Report" }, { content: " ready." }] })
}, 60_000)

test("run diagnoses an empty attachment path before resolving the project", async () => {
  await scope(async ({ session, directory }) => {
    const { exit, stdout, stderr } = await runAttached(directory, ["Review.", "--session", session.id, "--file="])
    expect(exit, stderr || stdout).toBe(1)
    expect(JSON.parse(stdout)).toMatchObject({ type: "error", error: { data: { message: "--file requires a path" } } })
  })
}, 60_000)

test("run rejects ambiguous or unavailable session targets before submitting input", async () => {
  await using empty = await memoryProject("empty-continuation")
  await scope(async ({ session, directory }) => {
    const recent = await Session.create({ kind: "assistant", title: "Another root" })
    expect([...Session.list({ roots: true, limit: 1 })][0]?.id).toBe(recent.id)
    const results = [
      await runAttached(directory, ["Inspect report", "-c", "-s", session.id]),
      await runAttached(directory, ["Inspect report", "--session="]),
      await runAttached(empty.path, ["Inspect report", "--continue", "--fork"]),
    ]
    const errors = results.map(({ exit, stdout, stderr }) => {
      expect(exit, stderr || stdout).toBe(1)
      return JSON.parse(stdout)
    })
    expect(errors).toMatchObject([
      { type: "error", error: { data: { message: "Cannot combine --continue and --session" } } },
      { type: "error", error: { name: "TypeError", data: { message: "Invalid --session: Invalid canonical session identifier" } } },
      { type: "error", error: { data: { message: "No root session to fork in this project" } } },
    ])
  })
}, 120_000)

const firstLine = "核".repeat(49) + "🧾账单"
const titledInput = firstLine + "\n检查第二行明细。"

test.each([
  ["file only", ["--title"], "", undefined],
  ["new title", ["--title"], titledInput, titledInput],
  ["fork title", ["--fork", "--title"], titledInput, titledInput],
  ["continue", ["--continue"], titledInput, titledInput],
  ["continue fork", ["--continue", "--fork", "--title"], titledInput, titledInput],
  ["--command", ["--command", "attachment-contract"], "", "Read the attached public input."],
  [
    "command boundaries",
    ["--command", "argument-contract", "[Image", "2]", "ok", "[Image 3]", "end"],
    "",
    "Item <[Image> Path <2]> Note <ok> Fields <[Image 3]> Label <end>.",
  ],
  [
    "command arguments",
    ["--command", "argument-contract", "O'Reilly 6\" drill", "C:\\Case files\\", "", "a\tb", "'literal'"],
    "",
    "Item <O'Reilly 6\" drill> Path <C:\\Case files\\> Note <> Fields <a\tb> Label <'literal'>.",
  ],
  ["arguments", ['Read  "unit A"', "again"], "", 'Read  "unit A" again'],
  ["stdin", [], "Check the input.\nSecond line.", "Check the input.\nSecond line."],
  ["mixed", ["Check these units."], "A\t4\nB\t7", "Check these units.\nA\t4\nB\t7"],
] as const)("run %s --file preserves the input, attachment and file event in the attached Session", async (mode, args, piped, expected) => {
  await scope(async ({ session, directory, provider }) => {
    const filename = "inspection.wav"
    const creating = mode === "new title" || mode === "file only"
    await fs.writeFile(path.join(directory, filename), wav)
    const continuing = mode === "continue" || mode === "continue fork"
    if (continuing) {
      for (let index = 0; index < 101; index++) {
        await Session.create({ kind: "delegated-worker", parentID: session.id, title: `Worker ${index}` })
      }
    }
    const { exit, stdout, stderr } = await runAttached(directory, [
      ...args, "--file", filename, ...(creating || continuing ? [] : ["--session", session.id]),
    ], piped)
    expect(exit, stderr || stdout).toBe(0)
    const events = stdout.trim().split(/\r?\n/).map((line) =>
      JSON.parse(line) as { type: string; sessionID: string; part: Message.Part },
    )
    const attachment = events.find(({ type }) => type === "file")
    if (!attachment) throw new Error("Expected the attachment event")
    let sessionID = session.id
    if (creating || mode === "fork title" || mode === "continue fork") {
      sessionID = attachment.sessionID
      const created = await Session.get(sessionID)
      expect(created.title).toBe(mode === "file only" ? filename : firstLine)
      if (!creating) expect(Session.forkLineage(created.metadata)?.sourceSessionID).toBe(session.id)
    }
    expect(attachment).toMatchObject({
      sessionID,
      part: { type: "file", filename, mime: "audio/wav" },
    })
    expect(events.find(({ type }) => type === "text")).toMatchObject({
      sessionID,
      part: { type: "text", text: expect.stringMatching(/^provider reply \d+$/) },
    })
    const stored = await storedFile({
      sessionID,
      messageID: attachment.part.messageID,
      projectID: session.projectID,
      bytes: wav,
      mime: "audio/wav",
    })
    expect(attachment.part).toMatchObject({ url: stored.file.url })
    const request = provider.promptRequests().at(-1)!.body as { messages: { role: string; content: unknown }[] }
    expect(request).toMatchObject({ model: model.modelID, stream: true })
    const content = request.messages.findLast(item => item.role === "user")?.content
    if (mode === "file only") {
      expect(stored.saved.parts).toMatchObject([{ type: "file", filename, url:stored.file.url }])
      expect(content).toBe(`[Attached audio/wav] "${filename}"; read/write: attachment:${stored.file.id}/file/0 (original reference only; this model does not support audio input)`)
    } else {
      expect(stored.saved.parts).toContainEqual(expect.objectContaining({ type: "text", text: expected }))
      expect(content).toContainEqual({ type: "text", text: expected })
    }
  })
}, 60_000)

test("duplicate submitted part IDs identify the second occurrence across message, command and inbox routes", async () => {
  await scope(async ({ session, errors, provider, send }) => {
    const id = Identifier.ascending("part")
    const messageID = Identifier.ascending("message")
    const parts = ["West 41", "East 42"].map((text) => ({ id, type: "text", text }))
    for (const operation of ["message", "command", "inbox"] as const) {
      const payload = {
        message: { messageID, parts, model, agent: "chat" },
        command: { messageID, parts, command: "attachment-contract", arguments: "" },
        inbox: { parts, wakeup: false },
      }
      const response = await send(payload[operation], { operation })
      expect(response.status, operation).toBe(400)
      expect(await response.json()).toMatchObject({
        error: [{ path: ["parts", 1, "id"], code: "custom", message: "Duplicate part ID in submitted input" }],
      })
    }
    parts[1]!.id = Identifier.ascending("part")
    const accepted = await completed(await send({ messageID, parts, model, agent: "chat" }), errors, provider)
    expect(accepted.info.parentID).toBe(messageID)
    expect((await MessageStore.get({ sessionID: session.id, messageID })).parts).toMatchObject(parts)
  })
}, 60_000)

test("public schema reports the caller's private byte project field as an unrecognized key", async () => {
  await scope(async ({ session, send, body }) => {
    const response = await send({ ...body([]), byteMaterializationProjectID: session.projectID })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      data: { message: "Request validation failed" },
      error: [{ code: "unrecognized_keys" }],
    })
  })
}, 60_000)

test("a foreign attachment reports its exact actual and expected projects", async () => {
  await using foreign = await memoryProject(`foreign-resource-${Identifier.ascending("part")}`)
  await scope(async ({ session, errors, send, body }) => {
    const ref = await Instance.provide({
      directory: foreign.path,
      fn: () =>
        AttachmentStore.write(Instance.project.id, Buffer.from("Foreign project bytes"), "text/plain", "foreign.txt"),
    })
    const actual = AttachmentStore.nameFromUrl(ref.url)!
    const response = await send(body([{ type: "file", mime: ref.mime, url: ref.url }]))
    expect(response.status).toBe(403)
    expect(errors.at(-1)?.message).toBe(
      `AttachmentProjectBoundaryError: attachment belongs to project ${actual.projectID}, expected ${session.projectID}: ${ref.url}`,
    )
    expect(await response.json()).toMatchObject({
      name: "AttachmentProjectBoundaryError",
      data: {
        url: ref.url,
        actualProjectID: actual.projectID,
        expectedProjectID: session.projectID,
      },
    })
  })
}, 60_000)

test("two coexisting projects bind identical attachment bytes to their own accepted Session", async () => {
  await using other = await memoryProject(`second-resource-${Identifier.ascending("part")}`)
  await scope(async ({ session, errors, provider, send, body }) => {
    const bytes = Buffer.from("Same bytes with two actual Project owners.\n")
    const mime = "text/plain"
    const inputFile: FileInput = {
      type: "file",
      mime,
      filename: "public.txt",
      url: `data:${mime};base64,${bytes.toString("base64")}`,
    }
    const first = body([inputFile])
    await completed(await send(first), errors, provider)
    const firstFile = await storedFile({
      sessionID: session.id,
      messageID: String(first.messageID),
      projectID: session.projectID,
      bytes,
      mime,
    })
    const second = await Instance.provide({
      directory: other.path,
      fn: async () => {
        await Config.updateProjectPatch({ browser: { enabled: false }, computer: { enabled: false } })
        const secondSession = await Session.create({ kind: "assistant", title: "Second public attachment owner" })
        const input = body([inputFile])
        await completed(await send(input, { sessionID: secondSession.id }), errors, provider)
        const stored = await storedFile({
          sessionID: secondSession.id,
          messageID: String(input.messageID),
          projectID: secondSession.projectID,
          bytes,
          mime,
        })
        return { session: secondSession, file: stored.file }
      },
    })
    expect([
      AttachmentStore.nameFromUrl(firstFile.file.url)?.projectID,
      AttachmentStore.nameFromUrl(second.file.url)?.projectID,
    ]).toEqual([session.projectID, second.session.projectID])
    expect(new Set([session.projectID, second.session.projectID]).size).toBe(2)
  })
}, 60_000)

test("an empty data URL returns the public request validation error", async () => {
  await scope(async ({ send, body }) => {
    const response = await send(
      body([{ type: "file", mime: "text/csv", filename: "empty.csv", url: "data:text/csv;base64," }]),
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      data: { message: "session.prompt file part: expected non-empty base64 payload" },
    })
  })
}, 60_000)

const resourceCases: Array<{
  name: string
  contents: ReadResourceResult["contents"]
  texts: string[]
  bytes?: Buffer
  mime?: string
}> = [
  { name: "empty text", contents: [{ uri: resourceURI, text: "" }], texts: [""] },
  {
    name: "nonempty text",
    contents: [{ uri: resourceURI, text: "  Public resource\r\n" }],
    texts: ["  Public resource\r\n"],
  },
  {
    name: "empty CSV blob",
    contents: [{ uri: resourceURI, mimeType: "text/csv", blob: "" }],
    texts: ["[Binary content: text/csv]"],
    bytes: Buffer.alloc(0),
    mime: "text/csv",
  },
  {
    name: "ordered mixed text, empty text and binary",
    contents: [
      { uri: resourceURI, text: "First\r\n" },
      { uri: "reports://empty", text: "" },
      { uri: "reports://audio", mimeType: "audio/wav", blob: wav.toString("base64") },
      { uri: "reports://tail", text: "Last  " },
    ],
    texts: ["First\r\n", "", "[Binary content: audio/wav]", "Last  "],
    bytes: wav,
    mime: "audio/wav",
  },
]

for (const scenario of resourceCases) {
  test(`official SDK user resource ${scenario.name} persists every actual content item through the public prompt`, async () => {
    await scope(async ({ session, errors, provider, resources, send, body }) => {
      const source = {
        type: "resource" as const,
        clientName: "public_inputs",
        uri: resourceURI,
        text: { value: resourceURI, start: 0, end: resourceURI.length },
      }
      const input = body([
        { type: "file", mime: "application/octet-stream", filename: "public-input", url: resourceURI, source },
      ])
      await completed(await send(input), errors, provider)
      const saved = await MessageStore.get({ sessionID: session.id, messageID: String(input.messageID) })
      expect(saved.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual([
        "Read the attached public input.",
        `Reading MCP resource: public-input (${resourceURI})`,
        ...scenario.texts,
      ])
      expect(resources!.reads).toEqual([resourceURI])
      if (scenario.bytes !== undefined) {
        const { file } = await storedFile({
          sessionID: session.id,
          messageID: String(input.messageID),
          projectID: session.projectID,
          bytes: scenario.bytes,
          mime: scenario.mime!,
        })
        expect(file.source).toEqual(source)
        expect(file.filename).toBe("public-input")
      }
    }, scenario.contents)
  }, 60_000)
}

test("an identified resource keeps each binary item in order through replay", async () => {
  const originals = [Buffer.from("west,41\n"), Buffer.from("east,42\n")]
  const blob = (bytes: Buffer) => ({ uri: resourceURI, mimeType: "text/csv", blob: bytes.toString("base64") })
  await scope(async ({ session, errors, provider, resources, send, body }) => {
    const part = {
      id: Identifier.ascending("part"), type: "file" as const, filename: "input.csv",
      mime: "text/csv", url: resourceURI, presentation: "attachment-index" as const,
      source: {
        type: "resource" as const, clientName: "public_inputs", uri: resourceURI,
        text: { value: "@reports", start: 5, end: 13 },
      },
    }
    const input = body([part])
    const first = await completed(await send(input), errors, provider)
    const saved = await MessageStore.get({ sessionID: session.id, messageID: input.messageID })
    const files = saved.parts.filter((item) => item.type === "file")
    expect(files.map((item) => item.source)).toEqual([part.source, part.source])
    expect(files[0]!.id).toBe(part.id)
    expect(new Set(files.map((item) => item.id)).size).toBe(2)
    const contents = await Promise.all(files.map((item) =>
      AttachmentStore.readVerifiedReference({ projectID: session.projectID, url: item.url, mime: item.mime }),
    ))
    expect(contents.map((item) => item.bytes)).toEqual(originals)
    const request = provider.promptRequests().at(-1)!.body as { messages: { role: string; content: unknown }[] }
    const index = (item: Message.FilePart, position: number) =>
      `[Attached file index ${position}: input.csv — text/csv — read/write: attachment:${item.id}/file/0 — link: ${item.url}]`
    expect(request.messages.findLast((item) => item.role === "user")?.content).toEqual([
      "Read the attached public input.",
      `Reading MCP resource: input.csv (${resourceURI})`,
      "[Binary content: text/csv]", index(files[0]!, 1),
      "Between results",
      "[Binary content: text/csv]", index(files[1]!, 2),
    ].map((text) => ({ type: "text", text })))
    const replay = await completed(await send(input), errors, provider)
    expect(replay.info.id).toBe(first.info.id)
    expect(resources!.reads).toEqual([resourceURI])
  }, [blob(originals[0]!), { uri: resourceURI, text: "Between results" }, blob(originals[1]!)])
}, 60_000)

test("a withdrawn user input returns its exact cause during an SDK resource read and can be submitted again", async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await scope(async ({ session }) => {
    const port = SessionHarnessDriver.open(session.id)
    const input = {
      type: "user_turn" as const, model, agent: "chat", noReply: true,
      byteMaterializationProjectID: session.projectID,
      parts: [{
        type: "file", mime: "audio/wav", filename: "sample.wav", url: resourceURI,
        source: {
          type: "resource", clientName: "public_inputs", uri: resourceURI,
          text: { value: resourceURI, start: 0, end: resourceURI.length },
        },
      }],
    }
    const controller = new AbortController()
    const reason = new Error("withdraw resource input")
    const pending = port.submit(input, { signal: controller.signal }).catch((error: unknown) => error)
    try {
      await withTimeout(entered.promise, 10_000, "start resource read")
      controller.abort(reason)
      expect(await withTimeout(pending, 5_000, "cancel resource read")).toBe(reason)
    } finally {
      release.resolve()
      await pending
    }
    const receipt = await port.submit(input)
    await storedFile({
      sessionID: session.id, messageID: String(receipt.detail?.messageID),
      projectID: session.projectID, bytes: wav, mime: "audio/wav",
    })
  }, async () => {
    entered.resolve()
    await release.promise
    return [{ uri: resourceURI, mimeType: "audio/wav", blob: wav.toString("base64") }]
  })
}, 30_000)

test("an SDK resource with no content reports the existing explicit empty-result error", async () => {
  await scope(async ({ errors, send, body }) => {
    const response = await send(
      body([
        {
          type: "file",
          mime: "text/plain",
          url: resourceURI,
          source: {
            type: "resource",
            clientName: "public_inputs",
            uri: resourceURI,
            text: { value: resourceURI, start: 0, end: resourceURI.length },
          },
        },
      ]),
    )
    expect(response.status).toBe(500)
    expect(errors.at(-1)?.message).toBe(
      `MCP resource public_inputs/${resourceURI} did not return usable text or blob content`,
    )
  }, [])
}, 60_000)
