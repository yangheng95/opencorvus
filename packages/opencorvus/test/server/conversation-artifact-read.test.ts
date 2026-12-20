import { afterAll, afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { exactEngineArtifactLocator } from "../../src/artifact-catalog"
import { recordEngineArtifact } from "../../src/engine/artifact"
import { prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { Identifier } from "../../src/id/id"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { ConfigPaths } from "../../src/config/paths"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { createTaskArtifactStoreExecution } from "../../src/task-artifact/store"
import { createToolExecutionSurface } from "../../src/tool/execution-surface"
import type { TaskToolExecutionScope } from "../../src/tool/task-tool-execution-scope"
import { persistEstablishedTask } from "../fixture/engine-task"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { configure as configureArtifactApi } from "../../../overlay/src/services/api"
import { loadConversationArtifactContent, parseContentRange } from "../../../overlay/src/services/conversation-artifact"
import { setSettingsStore } from "../../../overlay/src/store/settings"

let listener: ReturnType<typeof Server.listenPrepared> | undefined
function artifactListener() {
  if (!listener) {
    listener = Server.listenPrepared({ hostname: "127.0.0.1", port: 0, randomPort: true })
    console.log(
      JSON.stringify({
        qualification: "owned artifact checker loopback listener",
        pid: process.pid,
        url: listener.url.toString(),
      }),
    )
  }
  return listener
}
afterAll(async () => {
  if (listener) {
    const url = listener.url.toString()
    await listener.stop(true)
    console.log(
      JSON.stringify({ qualification: "owned artifact listener canonical stop awaited", pid: process.pid, url }),
    )
  }
})

type TaskFixture = {
  taskID: string
  scope: TaskToolExecutionScope
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function createTask(directory: string, title: string): Promise<TaskFixture> {
  return Instance.provide({
    directory,
    fn: async () => {
      const taskID = Identifier.ascending("task")
      const now = Date.now()
      const packageRevision = {
        scope: "built_in" as const,
        projectID: null,
        namespace: "builtin",
        id: "base",
        version: "2026.08.31.1",
        packageDigest: "c".repeat(64),
      }
      const session = Session.prepareRootNext({ kind: "root", directory, title })
      persistEstablishedTask({
        taskID,
        rootSession: session,
        now,
        title,
        request: title,
        source: "test",
        productPillar: "code",
        metadata: { actor: "user" },
        projectID: Instance.project.id,
        packageRevision,
        executionCapsuleBinding: await prepareDirectoryTaskBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: directory,
          packageRevisionSHA256: packageRevision.packageDigest,
          timeCreated: now,
        }),
      })
      return {
        taskID,
        scope: Object.freeze({
          packageToolRef: null,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: directory,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(directory, taskID),
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          toolCallID: Identifier.ascending("tool"),
          toolPartID: Identifier.ascending("part"),
          executionSurface: createToolExecutionSurface({
            toolIDs: ["artifact_search", "artifact_read"],
            permission: [],
          }),
          owner: Object.freeze({
            kind: "projected-scheduler",
            expertSquadID: "test-squad",
            packageRevision: {
              scope: "project" as const,
              projectID: Instance.project.id,
              namespace: "test",
              id: "test-squad",
              version: "1.0.0",
              packageDigest: "c".repeat(64),
            },
            agentID: "orchestrator",
            projectionHash: "a".repeat(64),
          }),
        }),
      }
    },
  })
}

async function publishResources(
  scope: TaskToolExecutionScope,
  files: readonly { path: string; mediaType: string; bytes: Uint8Array }[],
) {
  const store = createTaskArtifactStoreExecution(scope)
  try {
    const stage = await store.stage({ trees: ["deliverables"] })
    for (const file of files) {
      const target = path.join(stage.treeDirectories.deliverables!, file.path)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, file.bytes)
    }
    return await store.publish(stage, {
      snapshot_kind: "catalog",
      files: files.map((file) => ({ tree: "deliverables", path: file.path, media_type: file.mediaType })),
    })
  } finally {
    await store.close()
  }
}

async function readArtifact(
  projectPath: string,
  taskID: string,
  locator: unknown,
  byteOffset = 0,
  maxBytes = 65_536,
  origin?: string,
): Promise<Response> {
  const response = await fetch(new URL(`/task/${taskID}/artifact-read`, artifactListener().url), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-opencorvus-directory": projectPath,
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify({ locator, byte_offset: byteOffset, max_bytes: maxBytes }),
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status !== 200) {
    throw new Error(`Conversation Artifact read returned ${response.status}: ${await response.text()}`)
  }
  return response
}

describe("Conversation Artifact byte route", () => {
  test("an end offset round-trips an empty window with the verified resource length and digest", async () => {
    await using project = await memoryDirectory()
    const task = await createTask(project.path, "Terminal resource read")
    const publication = await publishResources(task.scope, [
      { path: "binary.bin", mediaType: "application/octet-stream", bytes: Buffer.from([253, 254, 255]) },
      { path: "text.txt", mediaType: "text/plain", bytes: Buffer.from("end 终") },
    ])
    for (const ref of publication.artifacts) {
      const locator = { source: "task_artifact_resource", ref }
      const response = await readArtifact(project.path, task.taskID, locator, ref.bytes)
      expect(response.headers.get("etag")).toBe(`"sha256:${ref.sha256}"`)
      expect(parseContentRange(response.headers.get("content-range")!)).toEqual({
        byteStart: ref.bytes, byteEnd: ref.bytes, totalBytes: ref.bytes,
      })
      expect((await response.arrayBuffer()).byteLength).toBe(0)
    }
  })

  test.each([
    {
      name: "UTF-16LE signature",
      bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("中🙂\r\n\uFEFFtail", "utf16le")]),
      mediaType: "text/markdown",
      text: "中🙂\r\n\uFEFFtail",
    },
    {
      name: "UTF-16BE signature",
      bytes: Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("中🙂\r\n\uFEFFtail", "utf16le").swap16()]),
      mediaType: "text/plain",
      text: "中🙂\r\n\uFEFFtail",
    },
    { name: "UTF-16BE empty body", bytes: Buffer.from([0xfe, 0xff]), mediaType: "text/plain", text: "" },
    { name: "UTF-16LE empty body", bytes: Buffer.from([0xff, 0xfe]), mediaType: "text/plain", text: "" },
    { name: "malformed UTF-8 original", bytes: Buffer.from([0x61, 0xff, 0x62]), mediaType: "text/plain" },
  ])("transports exact original bytes and their display result for $name", async ({ name, bytes, mediaType, text }) => {
    await using project = await memoryDirectory()
    const task = await createTask(project.path, name)
    const publication = await publishResources(task.scope, [{ path: "original.txt", mediaType, bytes }])
    const ref = publication.artifacts[0]!
    const locator = { source: "task_artifact_resource", ref }
    const chunks: Uint8Array[] = []
    for (let offset = 0; offset < bytes.byteLength; offset += 5) {
      const end = Math.min(offset + 5, bytes.byteLength)
      const response = await readArtifact(project.path, task.taskID, locator, offset, 5)
      const chunk = new Uint8Array(await response.arrayBuffer())
      expect(chunk).toEqual(new Uint8Array(bytes.subarray(offset, end)))
      expect({ range: response.headers.get("content-range"), type: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"), etag: response.headers.get("etag") }).toEqual({
        range: `bytes ${offset}-${end - 1}/${bytes.byteLength}`, type: mediaType,
        disposition: "inline", etag: `"sha256:${ref.sha256}"`,
      })
      chunks.push(chunk)
    }
    expect(Buffer.concat(chunks)).toEqual(bytes)
    configureArtifactApi({ serverUrl: artifactListener().url.toString(), username: "dummy", password: "", directory: project.path })
    setSettingsStore("directory", project.path)
    const content = await loadConversationArtifactContent({ taskID: task.taskID, locator })
    expect(content.bytes).toEqual(new Uint8Array(bytes))
    expect(content.totalBytes).toBe(bytes.byteLength)
    if (text === undefined) {
      expect(content.decodingError).toMatchObject({
        name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8", cause: expect.any(TypeError),
      })
    } else expect(content.text).toBe(text)
  })

  test("cold published resources retain exact bytes and Project authority with an unavailable execution model", async () => {
    await using project = await memoryDirectory()
    await using other = await memoryDirectory()
    const task = await createTask(project.path, "Cold Artifact resource owner")
    const expected = "# 已发布成果\n\n真实发布的完整正文。\n"
    const publication = await publishResources(task.scope, [
      { path: "result.md", mediaType: "text/markdown", bytes: Buffer.from(expected, "utf8") },
    ])
    const config = ConfigPaths.projectFile(project.path)
    await fs.mkdir(path.dirname(config), { recursive: true })
    await fs.writeFile(config, JSON.stringify({ model: "artifact-reader-unavailable/model" }))
    await Instance.disposeAll()
    await runOutsideInstanceContext(async () => {
      const manifest = await readArtifact(project.path, task.taskID, {
        source: "task_artifact_snapshot",
        snapshot: publication.snapshot,
      })
      expect(JSON.parse(await manifest.text())).toEqual(publication.manifest)
      const resource = publication.artifacts[0]!
      const locator = { source: "task_artifact_resource", ref: resource }
      const response = await readArtifact(project.path, task.taskID, locator)
      expect({
        status: response.status,
        text: await response.text(),
        type: response.headers.get("content-type"),
        range: response.headers.get("content-range"),
        etag: response.headers.get("etag"),
      }).toEqual({
        status: 200,
        text: expected,
        type: "text/markdown",
        range: `bytes 0-${Buffer.byteLength(expected) - 1}/${Buffer.byteLength(expected)}`,
        etag: `"sha256:${resource.sha256}"`,
      })
      const crossProject = await fetch(new URL(`/task/${task.taskID}/artifact-read`, artifactListener().url), {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencorvus-directory": other.path },
        body: JSON.stringify({ locator, byte_offset: 0, max_bytes: 65536 }),
        signal: AbortSignal.timeout(15000),
      })
      expect({ status: crossProject.status, body: await crossProject.json() }).toEqual({
        status: 404,
        body: { name: "NotFoundError", data: { message: `Task not found: ${task.taskID}` } },
      })
      const execution = await fetch(new URL(`/session/${task.scope.sessionID}/config`, artifactListener().url), {
        headers: { "x-opencorvus-directory": project.path },
        signal: AbortSignal.timeout(15000),
      })
      expect({ status: execution.status, body: await execution.json() }).toMatchObject({
        status: 400,
        body: {
          name: "ProviderModelNotFoundError",
          data: { providerID: "artifact-reader-unavailable", modelID: "model" },
        },
      })
    })
  })

  test("reads exact Engine Unicode bytes owned by each addressed Task through short windows", async () => {
    await using project = await memoryDirectory()
    const firstTask = await createTask(project.path, "First Artifact owner")
    const secondTask = await createTask(project.path, "Second Artifact owner")
    const [first, second] = await Instance.provide({
      directory: project.path,
      fn: async () =>
        [
          { taskID: firstTask.taskID, owner: "first" },
          { taskID: secondTask.taskID, owner: "second" },
        ].map((entry) => {
          const artifactID = recordEngineArtifact({
            taskID: entry.taskID,
            kind: "expert_output",
            label: `${entry.owner} deliverable`,
            payload: { owner: entry.owner, note: "\uFEFF中🙂\r\n" },
          })
          return {
            ...entry,
            locator: exactEngineArtifactLocator({ taskID: entry.taskID, artifactID }),
          }
        }),
    })

    for (const entry of [first, second]) {
      const response = await readArtifact(project.path, entry.taskID, entry.locator)
      const payload = JSON.parse(await response.text())
      expect(payload).toEqual({ owner: entry.owner, note: "\uFEFF中🙂\r\n" })
      expect(response.headers.get("content-disposition")).toBe("inline")
      expect(response.headers.get("content-type")).toBe("application/json")
      expect(response.headers.get("etag")).toBe(`"sha256:${entry.locator.expected_sha256}"`)
      const expected = Buffer.from(JSON.stringify({ owner: entry.owner, note: "\uFEFF中🙂\r\n" }), "utf8")
      const chunks: Uint8Array[] = []
      let offset = 0
      while (offset < expected.byteLength) {
        const page = await readArtifact(project.path, entry.taskID, entry.locator, offset, 5)
        const bytes = new Uint8Array(await page.arrayBuffer())
        expect(bytes.byteLength).toBeGreaterThan(0)
        expect(bytes.byteLength).toBeLessThanOrEqual(5)
        expect(bytes).toEqual(new Uint8Array(expected.subarray(offset, offset + bytes.byteLength)))
        expect(page.headers.get("content-range")).toBe(
          `bytes ${offset}-${offset + bytes.byteLength - 1}/${expected.byteLength}`,
        )
        expect(Buffer.from(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes))).toEqual(
          Buffer.from(bytes),
        )
        chunks.push(bytes)
        offset += bytes.byteLength
      }
      expect(Buffer.concat(chunks)).toEqual(expected)
    }
  })

  test("reads a snapshot manifest and reconstructs its UTF-8 text resource from exact byte ranges", async () => {
    await using project = await memoryDirectory()
    const task = await createTask(project.path, "Snapshot and text resource")
    const expectedText = '{"message":"你好🙂","status":"complete"}'
    const publication = await publishResources(task.scope, [
      { path: "report.json", mediaType: "application/json", bytes: Buffer.from(expectedText, "utf8") },
    ])

    const manifestResponse = await readArtifact(project.path, task.taskID, {
      source: "task_artifact_snapshot",
      snapshot: publication.snapshot,
    })
    expect(JSON.parse(await manifestResponse.text())).toEqual(publication.manifest)

    const locator = { source: "task_artifact_resource", ref: publication.artifacts[0]! }
    const chunks: Uint8Array[] = []
    let offset = 0
    let total = -1
    while (total < 0 || offset < total) {
      const response = await readArtifact(project.path, task.taskID, locator, offset, 5)
      const range = response.headers.get("content-range")
      if (!range) throw new Error("Text resource response has no Content-Range")
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)
      if (!match) throw new Error(`Unexpected Content-Range ${range}`)
      const start = Number(match[1])
      const end = Number(match[2]) + 1
      total = Number(match[3])
      expect(start).toBe(offset)
      chunks.push(new Uint8Array(await response.arrayBuffer()))
      offset = end
    }
    const combined = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
    let cursor = 0
    for (const chunk of chunks) {
      combined.set(chunk, cursor)
      cursor += chunk.byteLength
    }
    expect(new TextDecoder("utf-8", { fatal: true }).decode(combined)).toBe(expectedText)
  })

  test.each([
    { name: "boundary BOM", boundaryText: "\uFEFF", firstBytes: 65_535 },
    { name: "three-byte character", boundaryText: "中", firstBytes: 65_535 },
    { name: "four-byte character", boundaryText: "🙂", firstBytes: 65_534 },
  ])("preserves large original Unicode bytes across transport boundaries at $name", async ({ name, boundaryText, firstBytes }) => {
    await using project = await memoryDirectory()
    const task = await createTask(project.path, `Large Unicode ${name}`)
    // The source signature and later literal BOM remain in the original bytes.
    // Original-byte transport can split any code point at its 65536-byte budget.
    const prefix = "\uFEFF" + "a".repeat(firstBytes - 3)
    const expectedText = prefix + boundaryText + "\uFEFF第二段🙂\n"
    const expectedBytes = Buffer.from(expectedText, "utf8")
    const publication = await publishResources(task.scope, [
      { path: "unicode.txt", mediaType: "text/plain", bytes: expectedBytes },
    ])
    const resource = publication.artifacts[0]!
    const locator = { source: "task_artifact_resource", ref: resource }
    const manifestResponse = await readArtifact(project.path, task.taskID, {
      source: "task_artifact_snapshot",
      snapshot: publication.snapshot,
    })
    expect(JSON.parse(await manifestResponse.text())).toEqual(publication.manifest)

    const chunks: Uint8Array[] = []
    const ranges: string[] = []
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    let actualText = ""
    let offset = 0
    while (offset < expectedBytes.byteLength) {
      const response = await readArtifact(project.path, task.taskID, locator, offset, 65_536)
      const end = Math.min(offset + 65_536, expectedBytes.byteLength)
      const expectedRange = `bytes ${offset}-${end - 1}/${expectedBytes.byteLength}`
      expect({
        status: response.status,
        range: response.headers.get("content-range"),
        mediaType: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"),
        etag: response.headers.get("etag"),
      }).toEqual({
        status: 200,
        range: expectedRange,
        mediaType: "text/plain",
        disposition: "inline",
        etag: `"sha256:${resource.sha256}"`,
      })
      const bytes = new Uint8Array(await response.arrayBuffer())
      expect(bytes).toEqual(new Uint8Array(expectedBytes.subarray(offset, end)))
      chunks.push(bytes)
      ranges.push(expectedRange)
      actualText += decoder.decode(bytes, { stream: true })
      // The current consumer owns decoding across exact physical byte windows.
      offset += bytes.byteLength
    }
    actualText += decoder.decode()
    expect(ranges).toEqual([
      `bytes 0-65535/${expectedBytes.byteLength}`,
      `bytes 65536-${expectedBytes.byteLength - 1}/${expectedBytes.byteLength}`,
    ])
    expect(Buffer.concat(chunks)).toEqual(expectedBytes)
    expect(actualText).toBe(expectedText)
    expect(Buffer.from(actualText, "utf8")).toEqual(expectedBytes)
    configureArtifactApi({
      serverUrl: artifactListener().url.toString(),
      username: "dummy",
      password: "",
      directory: project.path,
    })
    setSettingsStore("directory", project.path)
    const decoded = await loadConversationArtifactContent({ taskID: task.taskID, locator })
    expect({
      text: decoded.text,
      bytes: decoded.totalBytes,
      mediaType: decoded.mediaType,
      sha256: decoded.sha256,
    }).toEqual({
      text: expectedText.slice(1),
      bytes: expectedBytes.byteLength,
      mediaType: "text/plain",
      sha256: resource.sha256,
    })
    expect(decoded.bytes).toEqual(new Uint8Array(expectedBytes))
  })

  test("returns a binary resource as exact raw bytes with immutable metadata", async () => {
    await using project = await memoryDirectory()
    const task = await createTask(project.path, "Binary resource")
    const expected = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
    const publication = await publishResources(task.scope, [
      { path: "preview.png", mediaType: "image/png", bytes: expected },
    ])
    const resource = publication.artifacts[0]!

    const response = await readArtifact(
      project.path,
      task.taskID,
      {
        source: "task_artifact_resource",
        ref: resource,
      },
      0,
      65_536,
      "http://localhost:5173",
    )
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected)
    expect(response.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''preview.png")
    expect(response.headers.get("content-range")).toBe(`bytes 0-${expected.byteLength - 1}/${expected.byteLength}`)
    expect(response.headers.get("content-type")).toBe("image/png")
    expect(response.headers.get("etag")).toBe(`"sha256:${resource.sha256}"`)
    expect(response.headers.get("access-control-expose-headers")).toBe(
      "Content-Disposition,Content-Range,ETag,x-opencorvus-request-id,x-next-cursor-updated,x-next-cursor-session-id",
    )
  })
})
