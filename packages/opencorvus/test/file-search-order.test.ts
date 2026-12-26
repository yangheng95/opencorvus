import { ProcessSupervisor } from "@/shell/process-supervisor"
import { spawnNativeCommand } from "@/shell/process-supervisor/spawn"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { Bus } from "../src/bus"
import { File } from "../src/file"
import * as ProjectIndex from "../src/file/project-index"
import { FileWatcher } from "../src/file/watcher"
import { InstanceBootstrap } from "../src/project/bootstrap"
import { Instance } from "../src/project/instance"
import { FileRoutes } from "../src/server/routes/file"
import { serverErrorResponse } from "../src/server/error-handler"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

async function populate(directory: string) {
  const files: string[] = []
  const directories: string[] = []
  for (let group = 11; group >= 0; group--) {
    const name = `group-${String(group).padStart(2, "0")}`
    directories.push(`${name}/`)
    await fs.mkdir(path.join(directory, name))
    for (let entry = 7; entry >= 0; entry--) {
      const file = path.posix.join(name, `entry-${String(entry).padStart(2, "0")}.txt`)
      files.push(file)
      await fs.writeFile(path.join(directory, file), `${name}: ${entry}\n`)
    }
  }
  return { files: files.sort(), directories: directories.sort() }
}

test("first search sees files created after project bootstrap without a watcher", async () => {
  const previous = process.env.OPENCORVUS_RUNTIME_PROFILE
  process.env.OPENCORVUS_RUNTIME_PROFILE = "cli-minimal"
  try {
    await using project = await memoryProject("search-after-bootstrap")
    await Instance.provide({ directory: project.path, init: InstanceBootstrap, fn: async () => {
      await fs.writeFile(path.join(project.path, "new-journal.txt"), "first search\n")
      expect(await File.search({ query: "new-journal.txt", type: "file" })).toEqual(["new-journal.txt"])
    } })
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
    else process.env.OPENCORVUS_RUNTIME_PROFILE = previous
  }
}, 30_000)

test("a late native scan preserves the newer published search result", async () => {
  await using project = await memoryProject("search-overlap")
  await Instance.provide({ directory: project.path, fn: async () => {
    const find = () => File.search({ query: "journal-", type: "file" })
    const first = path.join(project.path, "journal-one.txt")
    const second = path.join(project.path, "journal-two.txt")
    await fs.writeFile(first, "original\n")
    expect(await find()).toEqual(["journal-one.txt"])

    const captured = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const scan = ProjectIndex.readProjectIndex
    let owner: AbortSignal | undefined
    const scans = spyOn(ProjectIndex, "readProjectIndex").mockImplementationOnce(async (directory, signal) => {
      owner = signal
      const snapshot = await scan(directory, signal)
      captured.resolve()
      await release.promise
      return snapshot
    })
    try {
      await Bus.publish(FileWatcher.Event.Updated, { file: first, event: "add" })
      const earlier = find()
      try {
        await Promise.race([captured.promise, earlier])
        await fs.rename(first, second)
        await Bus.publish(FileWatcher.Event.Updated, { file: second, event: "add" })
        expect(await Promise.all([find(), find()])).toEqual([["journal-two.txt"], ["journal-two.txt"]])
      } finally {
        release.resolve()
      }
      expect(owner?.aborted).toBe(true)
      expect(await earlier).toEqual(["journal-two.txt"])
      expect(await find()).toEqual(["journal-two.txt"])
      expect(scans).toHaveBeenCalledTimes(2)
    } finally {
      scans.mockRestore()
    }
  } })
}, 30_000)

test("publishes the canonical complete file index and directory identities", async () => {
  await using project = await memoryProject("file-search-index-order")
  const created = await populate(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    const files = await File.search({ query: "", type: "file", limit: 200 })
    expect(files).toEqual([...files].sort())
    expect(files.filter((file) => file.startsWith("group-"))).toEqual(created.files)
    const directories = await File.search({ query: "", type: "directory", limit: 200 })
    expect(directories.filter((directory) => directory.startsWith("group-"))).toEqual(created.directories)
    expect(await File.search({ query: "group-03/entry-05.txt", type: "file", limit: 10 }))
      .toEqual([path.posix.join("group-03", "entry-05.txt")])
  } })
})

test("returns the same fuzzy file and directory windows through scans and instance recreation", async () => {
  await using project = await memoryProject("file-search-window-order")
  const created = await populate(project.path)
  const windows = () => Instance.provide({ directory: project.path, fn: async () => ({
    files: await File.search({ query: "entry-", type: "file", limit: 10 }),
    directories: await File.search({ query: "group-", type: "directory", limit: 5 }),
    all: await File.search({ query: "group-", limit: 5 }),
  }) })
  const first = await windows()
  expect(first).toEqual({
    files: created.files.slice(0, 10),
    directories: created.directories.slice(0, 5),
    all: created.directories.slice(0, 5),
  })
  const expanded = await Instance.provide({ directory: project.path, fn: () => File.search({ query: "entry-", type: "file", limit: 11 }) })
  expect(expanded.slice(0, 10)).toEqual(first.files)
  for (let iteration = 0; iteration < 4; iteration++) expect(await windows()).toEqual(first)
  await Instance.disposeAll()
  expect(await windows()).toEqual(first)
})

async function api(directory: string) {
  const app = new Hono().onError(serverErrorResponse).route("/", FileRoutes())
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    fetch: async (request) => Instance.provide({ directory, fn: () => app.fetch(request) }),
  })
  return {
    async search(query: string, type: "file" | "directory" = "file", limit = 10) {
      const response = await fetch(new URL(`/find/file?${new URLSearchParams({ query, type, limit: String(limit) })}`, server.url), {
        signal: AbortSignal.timeout(20_000),
      })
      expect(response.status).toBe(200)
      return response.json()
    },
    async [Symbol.asyncDispose]() { await server.stop(true) },
  }
}

test("serves each project's exact original file paths through the public search route", async () => {
  await using left = await memoryProject("file-search-left")
  await using right = await memoryProject("file-search-right")
  await fs.mkdir(path.join(left.path, "left"))
  await fs.mkdir(path.join(right.path, "right"))
  await fs.writeFile(path.join(left.path, "left", "entry.txt"), "left original\n")
  await fs.writeFile(path.join(right.path, "right", "entry.txt"), "right original\n")
  await using leftAPI = await api(left.path)
  await using rightAPI = await api(right.path)
  const expected: [string[], string[]] = [[path.posix.join("left", "entry.txt")], [path.posix.join("right", "entry.txt")]]
  expect(await Promise.all([leftAPI.search("entry.txt"), rightAPI.search("entry.txt")])).toEqual(expected)
  expect(await Promise.all([leftAPI.search("left/entry.txt"), rightAPI.search("right/entry.txt")])).toEqual(expected)
})

test("finds indexed files and directories by their complete paths in the current project", async () => {
  await using project = await memoryProject("file-search-absolute-path")
  const folder = path.join(project.path, "receiving records")
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, "warehouse #86.txt"), "receiving record\n")
  await fs.writeFile(path.join(folder, "warehouse #86 notes.txt"), "separate receiving notes\n")

  await using searchAPI = await api(project.path)
  const absolute = path.join(folder, "warehouse #86.txt")
  const indexedPath = path.posix.join("receiving records", "warehouse #86.txt")
  expect(await searchAPI.search(absolute)).toEqual([indexedPath])
  expect(await searchAPI.search(`  "${absolute.split(path.sep).join("/")}"  `)).toEqual([indexedPath])
  expect(await searchAPI.search(folder, "directory")).toEqual(["receiving records/"])
})

test("finds physical empty directories and eligible files in their own projects", async () => {
  await using project = await memoryProject("project-directory-identities")
  await using sibling = await memoryProject("sibling-directory-identities")
  const directories = [
    "scope-empty",
    "scope-parent",
    path.posix.join("scope-parent", "scope-empty-child"),
    "scope-occupied",
    "scope-文件夹",
  ]
  for (const directory of [...directories, "scope-git-ignored", "scope-ignored", "scope-rg-ignored"]) {
    await fs.mkdir(path.join(project.path, directory), { recursive: true })
  }
  await fs.writeFile(path.join(project.path, ".gitignore"), "scope-git-ignored/\n")
  await fs.writeFile(path.join(project.path, ".ignore"), "scope-ignored/\n")
  await fs.writeFile(path.join(project.path, ".rgignore"), "scope-rg-ignored/\n")
  await fs.writeFile(path.join(project.path, "scope-occupied", "scope-note.txt"), "visible file\n")
  await fs.mkdir(path.join(sibling.path, "scope-sibling-empty"))

  await using projectAPI = await api(project.path)
  await using siblingAPI = await api(sibling.path)
  const [fromProject, fromSibling] = await Promise.all([
    projectAPI.search("scope-", "directory", 20),
    siblingAPI.search("scope-", "directory", 20),
  ])
  expect(fromProject.sort()).toEqual(directories.map((directory) => directory + "/").sort())
  expect(fromSibling).toEqual(["scope-sibling-empty/"])
  expect(await projectAPI.search("scope-note.txt")).toEqual([path.posix.join("scope-occupied", "scope-note.txt")])
})

test("ranks visible directory matches before hidden matches within every result window", async () => {
  await using project = await memoryProject("directory-search-visible-priority")
  for (let index = 0; index < 25; index++) {
    const directory = path.join(project.path, ".hidden", `match-${index}`)
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(path.join(directory, "seed.txt"), "hidden directory\n")
  }
  const visible = ["m-a-t-c-h/", "m-a-t-c-h-z/"]
  for (const directory of visible) {
    await fs.mkdir(path.join(project.path, directory))
    await fs.writeFile(path.join(project.path, directory, "seed.txt"), "visible directory\n")
  }
  const firstHidden = `${path.posix.join(".hidden", "match-0")}/`
  await Instance.provide({ directory: project.path, fn: async () => {
    expect(await File.search({ query: "match", type: "directory", limit: 1 })).toEqual(visible.slice(0, 1))
    expect(await File.search({ query: "match", type: "directory", limit: 2 })).toEqual(visible)
    expect(await File.search({ query: "match", type: "directory", limit: 3 })).toEqual([...visible, firstHidden])
    expect(await File.search({ query: ".hidden/match-0", type: "directory", limit: 1 })).toEqual([firstHidden])
  } })
  await using publicAPI = await api(project.path)
  expect(await publicAPI.search("match", "directory", 1)).toEqual(visible.slice(0, 1))
  expect(await publicAPI.search("match", "directory", 2)).toEqual(visible)
})

test("Unicode fuzzy queries return original file and directory identities while retaining code-name ranking", async () => {
  await using left = await memoryProject("unicode-file-search-left")
  await using right = await memoryProject("unicode-file-search-right")
  const nested = path.posix.join("定位-ΟΣ", "核对说明.txt")
  await fs.mkdir(path.join(left.path, "定位-ΟΣ"))
  for (const name of ["交接-ΟΣ", nested, "UserInterfaceController.ts", "uniformincrementcoordinator.ts", "КЛИЕНТ", "𐐀"]) {
    await fs.writeFile(path.join(left.path, name), `Left original: ${name}\n`)
  }
  await fs.writeFile(path.join(right.path, "独立-ΟΣ"), "Right original\n")
  await using leftAPI = await api(left.path)
  await using rightAPI = await api(right.path)

  expect(await leftAPI.search("uic")).toEqual(["UserInterfaceController.ts", "uniformincrementcoordinator.ts"])
  for (const query of ["οσ", "ος", "ΟΣ"]) {
    expect(await leftAPI.search(query)).toEqual(["交接-ΟΣ", nested])
    expect(await leftAPI.search(query, "file", 1)).toEqual(["交接-ΟΣ"])
    expect(await leftAPI.search(query, "directory", 1)).toEqual(["定位-ΟΣ/"])
    expect(await Promise.all([leftAPI.search(query), rightAPI.search(query)]))
      .toEqual([["交接-ΟΣ", nested], ["独立-ΟΣ"]])
  }
  expect(await leftAPI.search("клиент")).toEqual(["КЛИЕНТ"])
  expect(await leftAPI.search("𐐨")).toEqual(["𐐀"])
  expect(await leftAPI.search(path.join(left.path, nested))).toEqual([nested])
  await Instance.provide({ directory: left.path, fn: async () => {
    expect(await File.read(nested)).toMatchObject({ type: "text", content: `Left original: ${nested}\n` })
  } })
}, 30_000)

test.each(["invalidation", "disposal"] as const)("%s joins physical index scans and preserves the reader outcome", async reason => {
  await using project = await memoryProject("index-physical-supersession")
  await Instance.provide({ directory: project.path, fn: async () => {
    const file = path.join(project.path, "newly-indexed.txt")
    const started = Promise.withResolvers<{ handle: ProcessSupervisor.Handle; signal?: AbortSignal }>()
    const restore = ProcessSupervisor.setCommandFactoryForTest(async options => {
      restore()
      const handle = await spawnNativeCommand({
        ...options, executable: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"],
      })
      started.resolve({ handle, signal: options.signal })
      return handle
    })
    try {
      const find = () => File.search({ query: "newly-indexed", type: "file" })
      const first = find()
      const { handle, signal } = await started.promise
      if (reason === "disposal") {
        const outcome = first.catch(error => error)
        await Instance.dispose()
        expect(await outcome).toMatchObject({ name: "AbortError", message: "Project index disposed" })
      } else {
        await fs.writeFile(file, "available")
        await Bus.publish(FileWatcher.Event.Updated, { file, event: "add" })
        expect(await Promise.all([first, find()])).toEqual([["newly-indexed.txt"], ["newly-indexed.txt"]])
      }
      expect(signal?.aborted).toBe(true)
      expect(await handle.exited).toEqual(expect.any(Number))
      await handle.outputSettled
    } finally {
      restore()
      await ProcessSupervisor.disposeLiveProcessesUnder(project.path)
    }
  } })
}, 30_000)
