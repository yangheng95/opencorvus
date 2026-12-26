import { afterEach, expect, test } from "bun:test"
import { DIRECTORY_REFERENCE_MIME, DirectoryReferenceManifestSchema } from "@opencorvus-ai/transport-protocol"
import fs from "node:fs/promises"
import path from "node:path"
import { ConfigPaths } from "../../src/config/paths"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { Server } from "../../src/server/server"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function configure(directory: string) {
  const config = ConfigPaths.projectFile(directory)
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.writeFile(config, JSON.stringify({ model: "offline-attachment-provider/model" }))
}

async function request(directory: string, route: string, init?: RequestInit) {
  await Instance.disposeAll()
  const headers = new Headers(init?.headers)
  headers.set("x-opencorvus-directory", directory)
  return await runOutsideInstanceContext(() =>
    Server.App().request(route, {
      ...init,
      headers,
    }),
  )
}

test("cold attachment capture returns each project's exact bytes and original filename", async () => {
  await using first = await memoryProject("attachment-capture-first")
  await using second = await memoryProject("attachment-capture-second")
  const filename = "验收说明（原件）.txt"
  for (const [directory, content] of [
    [first.path, "first original\r\n"],
    [second.path, "second original\n"],
  ] as const) {
    await configure(directory)
    const bytes = Buffer.from(content)
    const upload = () =>
      request(directory, `/attachment?${new URLSearchParams({ filename })}`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: bytes,
      })
    const response = await upload()
    expect(response.status).toBe(200)
    const reference = await response.json()
    expect(reference).toMatchObject({ filename, mime: "text/plain", size: bytes.byteLength })
    const absolute = await Instance.provide({
      directory,
      fn: async () => AttachmentStore.resolveAbsolute(Instance.project.id, reference.url.split("/").at(-1)!),
    })
    if (!absolute) throw new Error("Uploaded canonical attachment path required")
    const publishedMetadata = await fs.readFile(`${absolute}.metadata.json`)
    const aged = new Date(Date.now() - 120_000)
    await fs.utimes(absolute, aged, aged)
    const original = await request(directory, reference.url)
    expect(original.status).toBe(200)
    expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes)
    expect(await fs.readFile(`${absolute}.metadata.json`)).toEqual(publishedMetadata)
    const repeated = await upload()
    expect(repeated.status).toBe(200)
    expect((await fs.stat(absolute)).mtimeMs).toBeCloseTo(aged.getTime(), 0)
    expect(await repeated.json()).toEqual(reference)
  }
}, 30_000)

test("cold directory capture returns the canonical local-directory manifest", async () => {
  await using project = await memoryProject("directory-capture-identity")
  await configure(project.path)
  const relative = "archive folder/选择目录（原件）"
  const directory = path.join(project.path, relative)
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(directory, "memo.txt"), "original folder contents")
  const canonical = await fs.realpath(directory)
  const response = await request(project.path, "/attachment/directory-reference", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: directory }),
  })
  expect(response.status).toBe(200)
  const reference = await response.json()
  expect(reference).toMatchObject({
    kind: "folder",
    path: canonical,
    filename: path.basename(canonical),
    mime: DIRECTORY_REFERENCE_MIME,
  })
  const manifest = await request(project.path, reference.url)
  expect(manifest.status).toBe(200)
  const original = await manifest.text()
  const expected = { version: 1, kind: "directory", path: canonical } as const
  expect(original).toBe(JSON.stringify(expected))
  expect(DirectoryReferenceManifestSchema.parse(JSON.parse(original))).toEqual(expected)
  const contents = await request(project.path, `/file?${new URLSearchParams({ path: relative })}`)
  expect(contents.status).toBe(200)
  expect(await contents.json()).toMatchObject([
    { name: "memo.txt", path: path.join(relative, "memo.txt"), type: "file" },
  ])
})

test("executable conversation creation retains its explicit unavailable-model error", async () => {
  await using project = await memoryProject("attachment-execution-admission")
  await configure(project.path)
  const response = await request(project.path, "/coding/chat/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({
    name: "ProviderModelNotFoundError",
    data: { providerID: "offline-attachment-provider", modelID: "model" },
  })
})
