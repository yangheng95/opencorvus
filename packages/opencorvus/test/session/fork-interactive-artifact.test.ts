import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { Identifier } from "../../src/id/id"
import { File } from "../../src/file"
import { fileSource } from "../../src/tool/source"
import { findInteractiveArtifact, publishInteractiveArtifact, updateMcpAppToolLifecycle } from "../../src/interactive-artifact/persist"
import type { InteractiveArtifactPayload } from "../../src/interactive-artifact/schema"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionEventLog } from "../../src/session/event-log"
import { attachmentIndexText } from "../../src/session/attachment-index"
import type { Message } from "../../src/session/message"
import { InteractiveArtifactTable, MessageTable, PartTable, SessionTable } from "../../src/session/session.sql"
import { Server } from "../../src/server/server"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { Database, eq, sql } from "../../src/storage/db"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const table = {
  schemaVersion: "1", renderer: "table@1", title: "Original value types",
  columns: [{ id: "passed", label: "Passed", dataType: "boolean" }],
  rows: [{ passed: "false" }, { passed: false }, { passed: null }],
} satisfies InteractiveArtifactPayload

async function delivery(
  payload: unknown,
  attachments: Message.FilePart[] = [],
  sourceSha?: string,
  sources: Message.SourcePayload[] = [],
) {
  const session = await Session.create({ kind: "assistant", title: "Artifact copy source" })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user",
    agent: "chat", model: { providerID: "test", modelID: "copy" }, time: { created: 1 },
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, role: "assistant", author: "chat", agent: "chat",
    parentID: user.id, acceptedInputMessageIDs: [user.id], providerID: "test", modelID: "copy",
    cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    path: { cwd: Instance.directory, root: Instance.worktree }, time: { created: 2 },
  })
  if (assistant.role !== "assistant") throw new Error("Expected an artifact delivery assistant")
  const artifact = await publishInteractiveArtifact({ sessionID: session.id, messageID: assistant.id, payload })
  const tool: Message.ToolPart = {
    id: Identifier.ascending("part"), sessionID: session.id, messageID: assistant.id,
    type: "tool", callID: "original-delivery", tool: "work_artifact_deliver",
    state: {
      status: "completed", input: {}, title: "Delivered", output: `Original artifact ${artifact.id}`,
      metadata: { artifactID: artifact.id, ...(sourceSha ? { sourceSha } : {}) }, time: { start: 3, end: 4 },
      attachments: attachments.map(part => ({ ...part, sessionID: session.id, messageID: assistant.id })),
    },
  }
  await Session.persistCompletedToolResult({ tool, sources, display: [0, 1].map(() => ({
    id: Identifier.ascending("part"), sessionID: session.id, messageID: assistant.id,
    type: "interactive-artifact", artifactID: artifact.id,
  })) })
  await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: 5 } })
  return { session, artifact, tool }
}

async function copied(sessionID: string) {
  const messages = await Session.messages({ sessionID })
  const assistant = messages.find(message => message.info.role === "assistant")!
  const displays = assistant.parts.filter((part): part is Message.InteractiveArtifactPart => part.type === "interactive-artifact")
  return { assistant, displays, record: findInteractiveArtifact({ sessionID, artifactID: displays[0]!.artifactID, projectID: Instance.project.id })! }
}

test("ordinary, bounded, repeated and side forks own complete table snapshots with real route identity", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const source = await delivery(table)
    const cut = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID: source.session.id, role: "user", author: "user",
      agent: "chat", model: { providerID: "test", modelID: "copy" }, time: { created: 6 },
    })
    const ordinary = await Session.fork({ sessionID: source.session.id })
    const bounded = await Session.fork({ sessionID: source.session.id, messageID: cut.id })
    const repeated = await Session.fork({ sessionID: ordinary.id })
    const side = await Session.fork({ sessionID: source.session.id, purpose: "side-chat" })
    const snapshots = [source.artifact.id]
    for (const fork of [ordinary, bounded, repeated, side]) {
      const copy = await copied(fork.id)
      snapshots.push(copy.record.id)
      const tool = copy.assistant.parts.find((part): part is Message.ToolPart => part.type === "tool")!
      const response = await Server.App().request(`/session/${fork.id}/interactive-artifact/${copy.record.id}`, {
        headers: { "x-opencorvus-directory": project.path },
      })
      expect({
        status: response.status, body: await response.json(), displayIDs: copy.displays.map(part => part.artifactID),
        bindings: copy.displays.map(part => part.toolPartID), toolOutput: tool.state.status === "completed" && tool.state.output,
      }).toEqual({
        status: 200, body: { ...source.artifact, id: copy.record.id, sessionID: fork.id, messageID: copy.assistant.info.id },
        displayIDs: [copy.record.id, copy.record.id], bindings: [tool.id, tool.id],
        toolOutput: `Original artifact ${source.artifact.id}`,
      })
    }
    expect(new Set(snapshots).size).toBe(5)
    expect((await Session.messages({ sessionID: bounded.id })).map(message => message.info.role)).toEqual(["user", "assistant"])
    const wrong = await Server.App().request(`/session/${side.id}/interactive-artifact/${source.artifact.id}`, {
      headers: { "x-opencorvus-directory": project.path },
    })
    expect({ status: wrong.status, body: await wrong.json() }).toEqual({
      status: 404, body: { name: "NotFoundError", data: { message: `Interactive artifact not found: ${source.artifact.id}` } },
    })
    const sideCopy = await copied(side.id)
    Database.immediateTransaction(db => db.delete(SessionTable).where(eq(SessionTable.id, source.session.id)).run())
    expect(findInteractiveArtifact({ sessionID: side.id, artifactID: sideCopy.record.id, projectID: Instance.project.id })).toEqual(sideCopy.record)
  } })
}, 60_000)

test("a copied native delivery resolves original attachment bytes through its remapped Tool binding", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const source = await AttachmentStore.write(Instance.project.id, Buffer.from([0, 1, 2, 255]), "application/octet-stream", "original.bin")
    const preview = await AttachmentStore.write(Instance.project.id, Buffer.from("%PDF-1.7\n"), "application/pdf", "preview.pdf")
    const original = await delivery({ schemaVersion: "1", renderer: "file-preview@1", title: "Native delivery", kind: "pdf", source: preview }, [source, preview].map(ref => ({
      id: Identifier.ascending("part"), sessionID: "", messageID: "", type: "file", url: ref.url, mime: ref.mime, filename: ref.filename,
    })), source.sha)
    const side = await Session.fork({ sessionID: original.session.id, purpose: "side-chat" })
    const copy = await copied(side.id)
    Database.immediateTransaction(db => db.delete(SessionTable).where(eq(SessionTable.id, original.session.id)).run())
    const record = findInteractiveArtifact({ sessionID: side.id, artifactID: copy.record.id, projectID: Instance.project.id })!
    const downloaded = await Server.App().request(record.downloads![0]!.url)
    expect({ downloads: record.downloads, payload: record.payload, status: downloaded.status, bytes: [...new Uint8Array(await downloaded.arrayBuffer())] }).toEqual({
      downloads: [{ url: source.url, mime: source.mime, filename: source.filename }], payload: original.artifact.payload,
      status: 200, bytes: [0, 1, 2, 255],
    })
  } })
}, 60_000)

test("MCP copies retain verified resource snapshots and settle their own lifecycle", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const html = "<!doctype html><p>Original MCP resource</p>"
    const source = await delivery({
      schemaVersion: "1", renderer: "mcp-app@1", title: "MCP snapshot",
      server: { id: "test", configDigest: createHash("sha256").update("real fixture configuration").digest("hex"), authority: { kind: "configured" } },
      tool: { name: "review", definition: {}, lifecycle: { status: "running", input: {} } },
      resource: { uri: "ui://review/index", mimeType: "text/html;profile=mcp-app", html, sha: createHash("sha256").update(html).digest("hex"), metadata: {} },
    })
    const side = await Session.fork({ sessionID: source.session.id, purpose: "side-chat" })
    const copy = await copied(side.id)
    const updated = updateMcpAppToolLifecycle({ sessionID: side.id, artifactID: copy.record.id, projectID: Instance.project.id, lifecycle: { status: "completed", input: {}, result: { content: [{ type: "text", text: "Settled copy" }] } } })
    expect({ original: findInteractiveArtifact({ sessionID: source.session.id, artifactID: source.artifact.id, projectID: Instance.project.id }), copied: copy.record.payload, lifecycle: updated.payload.renderer === "mcp-app@1" && updated.payload.tool.lifecycle }).toEqual({
      original: source.artifact, copied: source.artifact.payload, lifecycle: { status: "completed", input: {}, result: { content: [{ type: "text", text: "Settled copy" }] } },
    })
  } })
}, 60_000)

test("artifact insertion failure rolls back the complete fork and retry commits all owned rows", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const source = await delivery(table)
    const footprint = () => Database.use(db => ({
      sessions: db.select().from(SessionTable).all(), messages: db.select().from(MessageTable).all(),
      parts: db.select().from(PartTable).all(), artifacts: db.select().from(InteractiveArtifactTable).all(),
    }))
    const before = footprint()
    Database.use(db => db.run(sql.raw(`CREATE TEMP TRIGGER fail_copied_artifact AFTER INSERT ON interactive_artifact BEGIN SELECT RAISE(ABORT,'injected copied artifact failure'); END`)))
    try { await expect(Session.fork({ sessionID: source.session.id })).rejects.toThrow("injected copied artifact failure") }
    finally { Database.use(db => db.run(sql.raw("DROP TRIGGER fail_copied_artifact"))) }
    expect(footprint()).toEqual(before)
    const fork = await Session.fork({ sessionID: source.session.id })
    expect((await copied(fork.id)).record.payload).toEqual(source.artifact.payload)
  } })
}, 60_000)

test("an unavailable owned payload returns its canonical corruption identity and preserves the source", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const source = await delivery(table)
    Database.immediateTransaction(db => db.delete(InteractiveArtifactTable).where(eq(InteractiveArtifactTable.id, source.artifact.id)).run())
    const original = await Session.messages({ sessionID: source.session.id })
    await expect(Session.fork({ sessionID: source.session.id, purpose: "side-chat" })).rejects.toMatchObject({
      name: "InteractiveArtifactCorruptionError",
      data: { artifactID: source.artifact.id, message: `Copied Message ${source.artifact.messageID} has no owned interactive artifact ${source.artifact.id}` },
    })
    expect(await Session.messages({ sessionID: source.session.id })).toEqual(original)
  } })
}, 60_000)

test("rollout retains one owned snapshot for both display rows across upgrade, restart and concurrent import", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const original = await delivery(table)
    const jsonl = await SessionEventLog.exportJsonl(original.session.id)
    const lines = jsonl.split("\n")
    const first = JSON.parse(lines[0]!)
    const bundle = first.payload._rollout_hydration
    expect(bundle.version).toBe(4)
    expect(bundle.resources.artifacts).toHaveLength(1)
    first.payload._rollout_hydration = { version: 1, messages: bundle.messages }
    const legacy = [JSON.stringify(first), ...lines.slice(1)].join("\n")
    const upgraded = await Session.create({ kind: "assistant", title: "Local upgrade" })
    await SessionEventLog.importJsonl(upgraded.id, legacy)
    expect((await copied(upgraded.id)).record.payload).toEqual(table)
    Database.immediateTransaction(db => db.delete(SessionTable).where(eq(SessionTable.id, original.session.id)).run())
    Database.close()
    const target = await Session.create({ kind: "assistant", title: "Recovered delivery" })
    await expect(SessionEventLog.importJsonl(target.id, legacy)).rejects.toMatchObject({ data: { code: "invalid_bundle" } })
    const attempts = await Promise.allSettled([1, 2].map(() => SessionEventLog.importJsonl(target.id, jsonl)))
    expect(attempts).toContainEqual(expect.objectContaining({ status: "fulfilled" }))
    expect(attempts).toContainEqual(expect.objectContaining({
      status: "rejected", reason: expect.objectContaining({ data: expect.objectContaining({ code: "target_not_empty" }) }),
    }))
    Database.close()
    const copy = await copied(target.id)
    const tool = copy.assistant.parts.find((part) => part.type === "tool")!
    expect(copy.record).toMatchObject({ payload: table, sessionID: target.id, messageID: copy.assistant.info.id })
    expect(copy.displays.map(part => [part.artifactID, part.toolPartID])).toEqual([
      [copy.record.id, tool.id], [copy.record.id, tool.id],
    ])
    expect(SessionEventLog.list(target.id)).toHaveLength(lines.length)
  } })
}, 60_000)

test("export checks every reference when two displays share the same attachment bytes", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const text = await AttachmentStore.write(Instance.project.id, Buffer.from("canonical"), "text/plain", "note.txt")
    const source = await delivery({
      schemaVersion: "1", renderer: "file-preview@1", title: "Note", kind: "text", source: text,
    }, [{
      id: Identifier.ascending("part"), sessionID: "", messageID: "", type: "file",
      mime: "application/xml", url: text.url, filename: "note.xml",
    }])
    await expect(SessionEventLog.exportJsonl(source.session.id)).rejects.toMatchObject({
      data: { code: "invalid_bundle", message: `Conflicting attachment reference ${text.url}` },
    })
  } })
}, 60_000)

test("a portable rollout restores actual file bytes and local bindings after the source session is deleted", async () => {
  await using source = await memoryProject("portable-original")
  await using target = await memoryProject("portable-copy")
  const bytes = Buffer.from([0, 1, 2, 255])
  const previewBytes = Buffer.from("Score: 37\n")
  const { jsonl, sourceID, originalID } = await Instance.provide({ directory: source.path, fn: async () => {
    const sourceID = Instance.project.id
    const binary = await AttachmentStore.write(sourceID, bytes, "application/octet-stream", "score.bin")
    const text = await AttachmentStore.write(sourceID, previewBytes, "text/plain", "score.txt")
    const original = await delivery({
      schemaVersion: "1", renderer: "file-preview@1", title: "Score", kind: "text", source: text,
    }, [binary, text].map(ref => ({
      id: Identifier.ascending("part"), sessionID: "", messageID: "", type: "file", url: ref.url, mime: ref.mime, filename: ref.filename,
    })), binary.sha)
    const sessionID = original.session.id
    const input = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
      model: { providerID: "test", modelID: "copy" }, time: { created: 6 },
    })
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID: input.id, type: "file",
      presentation: "attachment-index", url: text.url, mime: text.mime, filename: "copy.txt",
    })
    const jsonl = await SessionEventLog.exportJsonl(sessionID)
    Database.immediateTransaction(db => db.delete(SessionTable).where(eq(SessionTable.id, sessionID)).run())
    Database.close()
    return { jsonl, sourceID, originalID: original.artifact.id }
  } })
  await Instance.provide({ directory: target.path, fn: async () => {
    const projectID = Instance.project.id
    expect(new Set([sourceID, projectID]).size).toBe(2)
    const replay = await Session.create({ kind: "assistant", title: "Files" })
    const lines = jsonl.split("\n")
    const first = JSON.parse(lines[0]!)
    const files = first.payload._rollout_hydration.resources.files
    expect(files).toHaveLength(2)
    const detached = structuredClone(first)
    detached.payload._rollout_hydration.messages.shift()
    for (const file of detached.payload._rollout_hydration.resources.files) file.filename = "invalid-" + file.filename
    await expect(SessionEventLog.importJsonl(replay.id, [JSON.stringify(detached), ...lines.slice(1)].join("\n")))
      .rejects.toMatchObject({ data: { code: "invalid_bundle" } })
    files[0].base64 = Buffer.from("changed").toString("base64")
    lines[0] = JSON.stringify(first)
    await expect(SessionEventLog.importJsonl(replay.id, lines.join("\n"))).rejects.toMatchObject({
      data: { code: "invalid_bundle" },
    })
    expect((await SessionEventLog.importJsonl(replay.id, jsonl))[0]?.seq).toBe(1)
    Database.close()
    const fork = await Session.fork({ sessionID: replay.id })
    for (const session of [replay, fork]) {
      const { assistant, record } = await copied(session.id)
      const tool = assistant.parts.find((part) => part.type === "tool")!
      if (tool.state.status !== "completed" || record.payload.renderer !== "file-preview@1") throw Error("Expected preview")
      const [binary, text] = tool.state.attachments!
      expect(tool.state.output).toBe(`Original artifact ${originalID}`)
      expect(record.payload.source.url).toBe(text!.url)
      for (const file of [binary!, text!]) {
        expect(file).toMatchObject({ sessionID: session.id, messageID: assistant.info.id })
        const location = AttachmentStore.nameFromUrl(file.url)!
        expect(location.projectID).toBe(projectID)
        expect((await AttachmentStore.readReference(projectID, location.name)).filename).toBe(file.filename)
      }
      const manual = (await Session.messages({ sessionID: session.id })).at(-1)!.parts[0]!
      expect(attachmentIndexText(manual)).toBe(`[Attached file index: copy.txt — text/plain — ${text!.url}]`)
      const downloaded = await Server.App().request(record.downloads![0]!.url)
      expect(downloaded.status).toBe(200)
      expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(bytes)
      expect((await AttachmentStore.readVerifiedReference({ projectID, url: text!.url })).bytes).toEqual(previewBytes)
    }
  } })
}, 60_000)

test("a cited attachment is recoverable after its original directory is retired", async () => {
  const content = "first\noriginal line\nthird\n"
  const citation = { title: "记录.txt", origin: "attachment" as const, snippet: "original line",
    provider: "opencorvus-read", range: { startLine: 2, endLine: 2 } }
  const exportSource = async () => {
    await using source = await memoryProject("only-a-citation")
    return await Instance.provide({ directory: source.path, fn: async () => {
      const ref = await AttachmentStore.write(Instance.project.id, Buffer.from(content), "text/plain", citation.title)
      const { name, projectID } = AttachmentStore.nameFromUrl(ref.url)!
      const path = AttachmentStore.resolveAbsolute(projectID, name)!
      const original = await delivery(table, [], undefined, [fileSource({ ...citation, path })])
      return { jsonl: await SessionEventLog.exportJsonl(original.session.id), name }
    } })
  }
  const { jsonl, name } = await exportSource()
  const lines = jsonl.split("\n")
  const first = JSON.parse(lines[0]!)
  const files = first.payload._rollout_hydration.resources.files
  expect(files).toHaveLength(1)
  files.pop()
  lines[0] = JSON.stringify(first)
  await using target = await memoryProject("restore-citation")
  await Instance.provide({ directory: target.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Imported citation" })
    await expect(SessionEventLog.importJsonl(session.id, lines.join("\n"))).rejects.toMatchObject({
      data: { code: "invalid_bundle" },
    })
    await SessionEventLog.importJsonl(session.id, jsonl)
    Database.close()
    const expectedPath = AttachmentStore.resolveAbsolute(Instance.project.id, name)!
    const fork = await Session.fork({ sessionID: session.id, purpose: "side-chat" })
    for (const copy of [session, fork]) {
      const { assistant } = await copied(copy.id)
      const source = assistant.parts.find((part) => part.type === "source-file")!
      const tool = assistant.parts.find((part) => part.type === "tool")!
      expect(source).toMatchObject({
        ...fileSource({ ...citation, path: expectedPath }),
        sessionID: copy.id, messageID: assistant.info.id, toolPartID: tool.id,
      })
      expect(await File.readSource(source.path)).toEqual({ type: "text", content })
      const original = await File.openDownload(source.path, undefined, "source")
      expect(original.filename).toBe(citation.title)
      const chunks: Buffer[] = []
      for await (const chunk of original.stream) chunks.push(chunk)
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(content))
    }
  } })
}, 60_000)

test("a model archive validates the original glTF bytes before publishing its destination name", async () => {
  await using source = await memoryProject("model-export")
  await using target = await memoryProject("model-restore")
  const jsonl = await Instance.provide({ directory: source.path, fn: async () => {
    const data = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, scenes: [{}], scene: 0 }))
    const ref = await AttachmentStore.write(Instance.project.id, data, "model/gltf+json", "original.gltf")
    const original = await delivery({ schemaVersion: "1", renderer: "model-3d@1", title: "Scene", alt: "Scene", source: ref })
    return SessionEventLog.exportJsonl(original.session.id)
  } })
  await Instance.provide({ directory: target.path, fn: async () => {
    const targetSession = await Session.create({ kind: "assistant", title: "Restore model" })
    const lines = jsonl.split("\n")
    const first = JSON.parse(lines[0]!)
    const { files, artifacts } = first.payload._rollout_hydration.resources
    // A valid attachment address by itself says nothing about the model format.
    const invalid = Buffer.from(JSON.stringify({ asset: { version: "1.0" } }))
    const { reference } = AttachmentStore.describe(Instance.project.id, invalid, "model/gltf+json", "unsupported.gltf")
    files[0] = { ...reference, base64: invalid.toString("base64") }
    artifacts[0].payload.source = reference
    lines[0] = JSON.stringify(first)
    await expect(SessionEventLog.importJsonl(targetSession.id, lines.join("\n")))
      .rejects.toThrow("3D model glTF attachment must declare asset.version 2.0")
    const published = await AttachmentStore.write(Instance.project.id, invalid, reference.mime, "diagnostic.gltf")
    const { name } = AttachmentStore.nameFromUrl(published.url)!
    expect((await AttachmentStore.readReference(Instance.project.id, name)).filename).toBe("diagnostic.gltf")
    await SessionEventLog.importJsonl(targetSession.id, jsonl)
    expect((await copied(targetSession.id)).record.payload).toMatchObject({
      renderer: "model-3d@1", source: { filename: "original.gltf", mime: "model/gltf+json" },
    })
  } })
}, 60_000)
