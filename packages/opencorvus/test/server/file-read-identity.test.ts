import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ConfigPaths } from "../../src/config/paths"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { Server } from "../../src/server/server"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function configure(directory: string, content: string) {
  await fs.writeFile(path.join(directory, "README.md"), content)
  const config = ConfigPaths.projectFile(directory)
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.writeFile(config, JSON.stringify({ model: "missing-file-reader/model", small_model: "missing-file-reader/model" }))
}

async function read(directory: string, route: string) {
  const response = await runOutsideInstanceContext(() =>
    Server.App().request(route, { headers: { "x-opencorvus-directory": directory } }),
  )
  return { status: response.status, body: await response.json() }
}

test("cold file readers use exact Project file facts with unavailable execution models", async () => {
  await using first = await memoryProject("file-reader-first")
  await using second = await memoryProject("file-reader-second")
  const firstContent = "FileReaderMarker-FIRST\n"
  const secondContent = "FileReaderMarker-SECOND\n"
  await configure(first.path, firstContent)
  await configure(second.path, secondContent)

  async function readCold(directory: string, route: string) {
    await Instance.disposeAll()
    return read(directory, route)
  }

  for (const [directory, content] of [[first.path, firstContent], [second.path, secondContent]]) {
    const relative = await readCold(directory!, "/file/content?path=README.md")
    expect(relative).toMatchObject({ status: 200, body: { type: "text", content, revision: expect.any(String) } })
    const absolute = await readCold(directory!, `/file/source-content?${new URLSearchParams({ path: path.join(directory!, "README.md") })}`)
    expect(absolute).toMatchObject({ status: 200, body: { type: "text", content } })
    const listing = await readCold(directory!, "/file?path=")
    expect(listing).toMatchObject({ status: 200, body: expect.arrayContaining([
      { name: "README.md", path: "README.md", absolute: path.join(directory!, "README.md"), type: "file", entryIdentity: expect.any(String), entryKind: "file", directoryTarget: false, ignored: false },
    ]) })
    const files = await readCold(directory!, "/find/file?query=README&dirs=false&type=file")
    expect(files).toEqual({ status: 200, body: ["README.md"] })
    const matches = await readCold(directory!, `/find?${new URLSearchParams({ pattern: content!.trim() })}`)
    expect(matches).toMatchObject({ status: 200, body: expect.arrayContaining([
      expect.objectContaining({ path: { text: "README.md" }, lines: { text: content }, line_number: 1 }),
    ]) })
    const status = await readCold(directory!, "/file/status")
    expect(status).toMatchObject({ status: 200, body: expect.arrayContaining([
      { path: "README.md", added: 1, removed: 0, status: "added" },
    ]) })
  }
}, 30_000)

test("project text search returns the first ten matching lines across files", async () => {
  await using project = await memoryProject("file-search-limit")
  await configure(project.path, "Search limits\n")
  const pattern = "ProjectSearchMarker"
  for (const name of ["b.txt", "a.txt"]) {
    await fs.writeFile(path.join(project.path, name), (pattern + "  \n").repeat(6))
  }
  const result = await read(project.path, "/find?" + new URLSearchParams({ pattern }))
  expect(result.status).toBe(200)
  expect(result.body).toHaveLength(10)
  expect(result.body).toMatchObject(Array.from({ length: 10 }, (_, i) => ({
    path: { text: i < 6 ? "a.txt" : "b.txt" },
    lines: { text: pattern + "  \n" },
    line_number: i % 6 + 1,
  })))
}, 30_000)

test("nested path queries return original file identities and each Project's content", async () => {
  await using first = await memoryProject("file-search-path-first")
  await using second = await memoryProject("file-search-path-second")
  const relative = path.join("工作目录", "review v1.txt")
  for (const [directory, marker] of [[first.path, "FIRST"], [second.path, "SECOND"]] as const) {
    await configure(directory, `Search project ${marker}\n`)
    const content = `Path search ${marker}\n`
    await fs.mkdir(path.join(directory, "工作目录"), { recursive: true })
    await fs.writeFile(path.join(directory, relative), content)
    for (const query of [relative.split(path.sep).join("/"), relative]) {
      const wire = relative.split(path.sep).join("/")
      for (const type of ["file", undefined] as const) {
        const params = new URLSearchParams({ query, limit: "10" })
        if (type) params.set("type", type)
        const result = await read(directory, `/find/file?${params}`)
        expect(result).toEqual({ status: 200, body: [wire] })
        const opened = await read(directory, `/file/content?${new URLSearchParams({ path: result.body[0] })}`)
        expect(opened).toMatchObject({ status: 200, body: { type: "text", content, revision: expect.any(String) } })
      }
    }
  }
}, 30_000)

test("native and portable directory queries retain visible and hidden directory identities", async () => {
  await using project = await memoryProject("file-search-directory-paths")
  await configure(project.path, "Directory search project\n")
  const directories = [path.join("目录索引", "公开", "子目录"), path.join("目录索引", ".审核", "子目录")]
  for (const relative of directories) {
    await fs.mkdir(path.join(project.path, relative), { recursive: true })
    await fs.writeFile(path.join(project.path, relative, "receipt.txt"), `Directory ${relative}\n`)
  }
  for (const relative of directories) {
    const wire = relative.split(path.sep).join("/")
    for (const query of [wire, relative]) {
      const result = await read(project.path, `/find/file?${new URLSearchParams({ query, type: "directory", limit: "1" })}`)
      expect(result).toEqual({ status: 200, body: [`${wire}/`] })
    }
  }
}, 30_000)

test("displayed path labels find the original file and directory identities", async () => {
  await using project = await memoryProject("file-search-display-label")
  await configure(project.path, "Displayed path search project\n")
  const names = ["parcel.txt", "  parcel.txt", "literal-u0020.txt"]
  for (const name of names) await fs.writeFile(path.join(project.path, name), "Original " + name + "\n")
  const directoryName = "  inbound"
  await fs.mkdir(path.join(project.path, directoryName))
  const queries = [
    { query: '"\\u0020\\u0020parcel.txt"', type: "file", expected: "  parcel.txt" },
    { query: '"\\u0020\\u0020inbound"', type: "directory", expected: directoryName + "/" },
    { query: '"\\u0020\\u0020inbound/"', type: "directory", expected: directoryName + "/" },
    { query: "literal-u0020.txt", type: "file", expected: "literal-u0020.txt" },
  ]
  for (const { query, type, expected } of queries) {
    expect(await read(project.path, "/find/file?" + new URLSearchParams({ query, type, limit: "1" })))
      .toEqual({ status: 200, body: [expected] })
  }
  const found = await read(project.path, "/find/file?query=parcel.txt&type=file")
  expect(found).toEqual({ status: 200, body: ["parcel.txt", "  parcel.txt"] })
  for (const name of names) {
    const opened = await read(project.path, "/file/content?" + new URLSearchParams({ path: name }))
    expect(opened).toMatchObject({ status: 200, body: { type: "text", content: "Original " + name + "\n" } })
  }
}, 30_000)

test("source readers retain explicit path and missing-file error contracts", async () => {
  await using project = await memoryProject("file-reader-errors")
  await configure(project.path, "FileReaderMarker\n")
  expect(await read(project.path, "/file/source-content?path=README.md")).toMatchObject({
    status: 400,
    body: { name: "FileInvalidPathError", data: { path: "README.md", message: "Source file path must be absolute: README.md" } },
  })
  const missing = path.join(project.path, "missing.md")
  expect(await read(project.path, `/file/source-content?${new URLSearchParams({ path: missing })}`)).toMatchObject({
    status: 404,
    body: { name: "FileNotFoundError", data: { path: missing } },
  })
}, 30_000)

test("PDF and image readers return exact encoded preview bytes in both file scopes", async () => {
  await using project = await memoryProject("file-reader-media")
  await configure(project.path, "Encoded preview inputs\n")
  const inputs = [
    ["source.PDF", "../../../web/public/papers/self-authored-paper/opencorvus-systems-paper.pdf", "application/pdf"],
    ["source.png", "../../../overlay/src-tauri/icons/128x128@2x.png", "image/png"],
  ] as const
  for (const [filename, repositoryPath, mimeType] of inputs) {
    const original = await fs.readFile(path.resolve(import.meta.dir, repositoryPath))
    const absolutePath = path.join(project.path, filename)
    await fs.writeFile(absolutePath, original)
    for (const route of [
      `/file/content?${new URLSearchParams({ path: filename })}`,
      `/file/source-content?${new URLSearchParams({ path: absolutePath })}`,
    ]) {
      const response = await read(project.path, route)
      expect(response).toMatchObject({ status: 200, body: { type: "text", encoding: "base64", mimeType } })
      expect(Buffer.from(response.body.content, "base64").equals(original)).toBe(true)
    }
  }
}, 30_000)

test("binary reads report the source size in project and absolute file scopes", async () => {
  await using project = await memoryProject("file-reader-binary-size")
  await configure(project.path, "Binary size inputs\n")
  const cases = [
    { name: "payload.bin", bytes: Buffer.alloc(4096, 0xa5) },
    { name: "empty.bin", bytes: Buffer.alloc(0) },
    { name: "sequence.mid", bytes: Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6]), mimeType: "audio/midi" },
    { name: "binary.txt", bytes: Buffer.from([0, 65, 200, 66, 31]) },
  ]
  for (const { name, bytes, mimeType } of cases) {
    const absolutePath = path.join(project.path, name)
    await fs.writeFile(absolutePath, bytes)
    for (const route of [
      `/file/content?${new URLSearchParams({ path: name })}`,
      `/file/source-content?${new URLSearchParams({ path: absolutePath })}`,
    ]) {
      expect(await read(project.path, route)).toMatchObject({
        status: 200,
        body: { type: "binary", content: "", sizeBytes: bytes.byteLength, ...(mimeType && { mimeType }) },
      })
    }
  }
}, 30_000)

test("delimited files keep their media type and exact text through both readers and draft saves", async () => {
  await using project = await memoryProject("file-reader-table")
  await configure(project.path, "Manifest\n")
  for (const [name, mimeType, separator] of [
    ["运单.CSV", "text/csv", ","],
    ["清单.tsv", "text/tab-separated-values", "\t"],
  ]) {
    const absolute = path.join(project.path, name)
    const content = `\ufeff编号${separator}备注\r\n001${separator}"第一行\r\n第二行"\r\n`
    await fs.writeFile(absolute, content)
    const expected = { status: 200, body: { type: "text", content, mimeType } }
    const loaded = await read(project.path, "/file/content?" + new URLSearchParams({ path: name }))
    expect(loaded).toMatchObject(expected)
    expect(await read(project.path, "/file/source-content?" + new URLSearchParams({ path: absolute }))).toMatchObject(expected)
    const updated = content + `002${separator}已核\r\n`
    const response = await runOutsideInstanceContext(() =>
      Server.App().request("/file/content", {
        method: "PATCH",
        headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
        body: JSON.stringify({ path: name, content: updated, expectedRevision: loaded.body.revision }),
      }),
    )
    expect(await response.json()).toMatchObject({ type: "text", content: updated, mimeType, revision: expect.any(String) })
    expect(await fs.readFile(absolute, "utf8")).toBe(updated)
  }
}, 60_000)

test("file writes preserve their bytes and revision independently of the execution model", async () => {
  await using project = await memoryProject("file-reader-write-runtime")
  await configure(project.path, "FileReaderMarker\n")
  const loaded = await read(project.path, "/file/content?path=README.md")
  const response = await runOutsideInstanceContext(() =>
    Server.App().request("/file/content", {
      method: "PATCH",
      headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
      body: JSON.stringify({ path: "README.md", content: "New content\n", expectedRevision: loaded.body.revision }),
    }),
  )
  expect({ status: response.status, body: await response.json() }).toMatchObject({
    status: 200,
    body: { type: "text", content: "New content\n", revision: expect.any(String) },
  })
  expect(await fs.readFile(path.join(project.path, "README.md"), "utf8")).toBe("New content\n")
}, 30_000)

test("BOM UTF-16 file readers expose exact read-only text and original downloads in both scopes", async () => {
  await using project = await memoryProject("file-reader-utf16")
  await configure(project.path, "Read-only Unicode files\n")
  const text = '编码核对\r\nCafé € 😀\n反斜杠\\与引号"\'\r末行'
  for (const endian of ["le", "be"] as const) {
    for (const body of [text, ""]) {
      const name = `原件 UTF-16${endian} ${body ? "完整" : "空"}.txt`
      const absolute = path.join(project.path, name)
      const bytes = Buffer.from(`\ufeff${body}`, "utf16le")
      if (endian === "be") bytes.swap16()
      await fs.writeFile(absolute, bytes)
      const expected = { status: 200, body: { type: "text", content: `\ufeff${body}` } }
      expect(await read(project.path, "/file/content?" + new URLSearchParams({ path: name }))).toEqual(expected)
      expect(await read(project.path, "/file/source-content?" + new URLSearchParams({ path: absolute }))).toEqual(expected)
      const download = await runOutsideInstanceContext(() => Server.App().request(
        "/file/download?" + new URLSearchParams({ path: name }),
        { headers: { "x-opencorvus-directory": project.path } },
      ))
      expect({ status: download.status, bytes: Buffer.from(await download.arrayBuffer()) }).toEqual({ status: 200, bytes })
      const save = await runOutsideInstanceContext(() => Server.App().request("/file/content", {
        method: "PATCH",
        headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
        body: JSON.stringify({ path: name, content: "new text", expectedRevision: "0".repeat(64) }),
      }))
      expect({ status: save.status, body: await save.json() }).toEqual({
        status: 400,
        body: {
          name: "FileInvalidPathError",
          data: { path: name, reason: "managed_attachment", message: `Cannot edit read-only file: ${name}` },
        },
      })
      expect(await fs.readFile(absolute)).toEqual(bytes)
    }
  }
}, 30_000)

test("malformed Unicode and NUL file candidates retain complete binary responses", async () => {
  await using project = await memoryProject("file-reader-invalid-unicode")
  await configure(project.path, "Strict original file classification\n")
  const inputs = [
    [Buffer.from([0xff, 0xfe, 0x41]), "UTF-16LE"],
    [Buffer.from([0xfe, 0xff, 0xd8, 0x00]), "UTF-16BE"],
    [Buffer.from([0xff, 0xfe, 0x00, 0xdc]), "UTF-16LE"],
    [Buffer.from([0xef, 0xbb, 0xbf, 0xe4, 0xb8]), "UTF-8"],
    [Buffer.from([0xff, 0xfe, 0x00, 0x00]), undefined],
    [Buffer.from([0xfe, 0xff, 0x00, 0x00]), undefined],
    [Buffer.from("ASCII without BOM", "utf16le"), undefined],
  ] as const
  for (const [index, [bytes, decodeFailureEncoding]] of inputs.entries()) {
    const name = `原字节 ${index}.txt`
    const absolute = path.join(project.path, name)
    await fs.writeFile(absolute, bytes)
    const expected = {
      status: 200,
      body: { type: "binary", content: "", sizeBytes: bytes.length, ...(decodeFailureEncoding && { decodeFailureEncoding }) },
    }
    expect(await read(project.path, "/file/content?" + new URLSearchParams({ path: name }))).toEqual(expected)
    expect(await read(project.path, "/file/source-content?" + new URLSearchParams({ path: absolute }))).toEqual(expected)
    expect(await fs.readFile(absolute)).toEqual(bytes)
  }
}, 30_000)
