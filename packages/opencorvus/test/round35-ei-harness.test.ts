import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import { FileWatcher } from "@/file/watcher"
import type { Node as FileNode } from "@/file/contracts"
import { LspManager } from "@/lsp/manager"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { withTimeout } from "@/util/await-with-timeout"
import { hostGit } from "@/util/git"
import { runFixtureGit } from "./fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { conforms, documentFor, request } from "./fixture/openapi"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await LspManager.disposeAll()
  await resetMemoryDatabase()
}, 60_000)

async function ok(directory: string, method: string, route: string, body?: unknown) {
  const result = await request(directory, method, route, body)
  expect(result.status, JSON.stringify(result.body)).toBe(200)
  return result.body
}

async function sourceProject(directory: string) {
  await fs.mkdir(path.join(directory, "src"))
  await fs.writeFile(path.join(directory, "tsconfig.json"), JSON.stringify({ include: ["src/*.ts"] }))
}

test("EI-01 health and another project's file complete during an ordered TypeScript scan", async () => {
  await using project = await memoryDirectory()
  await using other = await memoryDirectory()
  await sourceProject(project.path)
  await Promise.all(Array.from({ length: 48 }, (_, i) =>
    fs.writeFile(path.join(project.path, "src", "unit" + i + ".ts"), "export const n: number = 'bad'\n"),
  ))
  await fs.writeFile(path.join(other.path, "note.txt"), "independent")
  await using server = Bun.serve({
    hostname: "127.0.0.1", port: 0, idleTimeout: 60, fetch: (req) => Server.App().fetch(req),
  })
  const read = async (route: string) => {
    const response = await fetch(new URL(route, server.url), { headers: { "x-opencorvus-directory": other.path } })
    expect(response.status).toBe(200)
    return response.json()
  }
  const note = "/file/content?path=note.txt&includeDiff=false"
  expect(await read(note)).toMatchObject({ content: "independent" })

  // Automatic discovery has no asynchronous file resolution before the inspection loop.
  const order: string[] = []
  const scan = LspManager.workspaceProblems({ workspaceRoot: project.path, limit: 2 }).then((result) => {
    order.push("scan")
    return result
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const [health, file, result] = await Promise.all([
    read("/global/health").then((body) => {
      order.push("health")
      return body
    }),
    read(note).then((body) => {
      order.push("file")
      return body
    }),
    scan,
  ])
  expect(health).toMatchObject({ healthy: true })
  expect(file).toMatchObject({ content: "independent" })
  expect(order.at(-1)).toBe("scan")
  expect(result).toMatchObject({
    totalErrors: 48, totalWarnings: 0, truncated: true,
    files: [{ path: "src/unit0.ts", errors: 1 }, { path: "src/unit1.ts", errors: 1 }],
  })

  const controller = new AbortController()
  const cancelled = LspManager.workspaceProblems({ workspaceRoot: project.path, signal: controller.signal })
  setImmediate(() => controller.abort())
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" })
}, 90_000)

test("EI-02 search and reviewed replacement use the same literal comma and Windows glob paths", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  await fs.mkdir(path.join(root, "comma"))
  await fs.mkdir(path.join(root, "dir"))
  const pattern = "alpha.beta"
  for (const file of ["comma,ei.txt", "comma/,ei.txt", "dir/file.txt"]) {
    await fs.writeFile(path.join(root, file), pattern + "\n")
  }
  for (const [glob, target] of [
    ["comma\\,ei.txt", "comma,ei.txt"],
    ["comma[,]ei.txt", "comma,ei.txt"],
    ["dir\\file.txt", "dir/file.txt"],
    ["{dir,other}/[f,x]ile.txt,comma\\,ei.txt,!comma\\,ei.txt", "dir/file.txt"],
  ]) {
    const query = new URLSearchParams({ pattern, fixedStrings: "true", glob })
    const matches = await ok(root, "GET", "/find?" + query)
    expect(matches).toMatchObject([{
      path: { text: target }, line_number: 1, submatches: [{ start: 0, end: 10, match: { text: pattern } }],
    }])
    const [hit] = matches
    const [span] = hit.submatches
    const reviewed = { lineNumber: hit.line_number, startByte: span.start, endByte: span.end, text: span.match.text }
    const plan = await ok(root, "POST", "/file/replace-plan", {
      scope: "matches", pattern, glob, replacement: "changed", regex: false, caseSensitive: true,
      targets: [{ path: hit.path.text, matches: [reviewed], excludedLines: [] }],
    })
    expect(plan).toMatchObject({
      totalReplacements: 1,
      files: [{ path: target, nextContent: "changed\n", changes: [{ ...reviewed, replacement: "changed" }] }],
    })
  }
}, 120_000)

test("EI-03 configured siblings enter and leave diagnostics and definitions with file mutations", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  await sourceProject(root)
  const consumer = { path: "src/use.ts" }
  await fs.writeFile(path.join(root, consumer.path), "const here: number = eiProvided;\n")
  const check = () => ok(root, "POST", "/lsp/diagnostics", consumer)
  const missing = { totalErrors: 1, diagnostics: [{ code: 2304 }] }
  expect(await check()).toMatchObject(missing)
  const created = await ok(root, "POST", "/file/item", {
    type: "file", path: "src/provide.ts", content: "const eiProvided = 9;\n",
  })
  expect(await check()).toMatchObject({ status: "ok", server: "ts", totalErrors: 0 })
  const definition = () => ok(root, "POST", "/lsp/definition", { ...consumer, line: 1, character: 23 })
  expect(await definition()).toMatchObject({
    locations: [{ path: "src/provide.ts", line: 1, character: 7, endCharacter: 17 }],
  })
  for (let i = 0; i < 2; i++) {
    expect(await ok(root, "POST", "/lsp/problems", {})).toMatchObject({ totalErrors: 0, incomplete: false })
  }
  const identity = (node: FileNode) => ({
    path: node.path, expectedEntryKind: node.entryKind, expectedEntryIdentity: node.entryIdentity,
  })
  const moved = await ok(root, "PATCH", "/file/item", { ...identity(created), newPath: "outside.ts" })
  expect(await check()).toMatchObject(missing)
  const copy = await ok(root, "POST", "/file/item/copy", { ...identity(moved.node), newPath: "src/copy.ts" })
  expect(await definition()).toMatchObject({ locations: [{ path: "src/copy.ts", line: 1, character: 7 }] })
  const selection = new URLSearchParams(identity(copy.node))
  expect(await ok(root, "DELETE", "/file/item?" + selection)).toEqual({ path: "src/copy.ts" })
  expect(await check()).toMatchObject(missing)
}, 90_000)

test("EI-03 a native watcher addition refreshes the owning workspace while a second project keeps its definition", async () => {
  await using first = await memoryDirectory()
  await using second = await memoryDirectory()
  const consumer = { path: "src/use.ts", line: 1, character: 18 }
  for (const project of [first, second]) {
    await sourceProject(project.path)
    await fs.writeFile(path.join(project.path, consumer.path), "const item = eiProvided;\n")
  }
  await fs.writeFile(path.join(second.path, "src/other.ts"), "const eiProvided = 'other'\n")
  const definition = (workspaceRoot: string) => LspManager.definitionForEditor({ workspaceRoot, ...consumer })
  await Instance.provide({
    directory: first.path,
    fn: async () => {
      const before = Bus.subscriptionStats().callbacks
      expect(await LspManager.diagnosticsForEditor({ workspaceRoot: first.path, path: consumer.path }))
        .toMatchObject({ diagnostics: [{ code: 2304 }] })
      expect(await definition(second.path)).toMatchObject({ locations: [{ path: "src/other.ts" }] })
      expect(Bus.subscriptionStats().callbacks).toBe(before + 2)
      const file = path.join(first.path, "src", "watched.ts")
      const added = Promise.withResolvers<void>()
      const stop = Bus.subscribe(FileWatcher.Event.Updated, ({ properties }) => {
        if (properties.event === "add" && path.resolve(properties.file) === file) added.resolve()
      })
      const watcher = await FileWatcher.subscribeWithParcel(
        await import("@parcel/watcher"), first.path, [],
        process.platform === "win32" ? "windows" : process.platform === "darwin" ? "fs-events" : "inotify",
        async (directory, _label, callback) => {
          await Instance.provide({ directory, fn: callback }).catch(added.reject)
        },
      )
      try {
        await fs.writeFile(file, "const eiProvided = 9;\n")
        await withTimeout(added.promise, 10_000, "source creation")
        expect(await definition(first.path)).toMatchObject({ locations: [{ path: "src/watched.ts" }] })
        expect(await definition(second.path)).toMatchObject({ locations: [{ path: "src/other.ts" }] })
      } finally {
        stop()
        await watcher.unsubscribe()
      }
    },
  })
}, 60_000)

// Seed real, disposable repositories using the same import path as the Windows probe.
async function importRevision(cwd: string, branch: string, text: string, parent?: string) {
  async function* input() {
    yield Buffer.from([
      "commit refs/heads/" + branch,
      "committer Test <test@example.invalid> 1700000000 +0000",
      "data 4", "seed",
      ...(parent ? ["from " + parent] : []),
      "M 100644 inline entry.md",
      "data " + Buffer.byteLength(text), text, "", "done", "",
    ].join("\n"))
  }
  const result = await hostGit(["fast-import", "--quiet"], { cwd, input: input() })
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  await runFixtureGit(cwd, ["read-tree", "HEAD"])
  await fs.writeFile(path.join(cwd, "entry.md"), text)
  return runFixtureGit(cwd, ["rev-parse", "HEAD"])
}

async function linkedProject(directory: string, name: string) {
  await runFixtureGit(directory, ["init", "-b", "main"])
  await importRevision(directory, "main", name)
  return ok(directory, "POST", "/experimental/worktree", { name })
}

test("EI-04 list, stat and creation flags agree with ripgrep and the native index in primary and linked roots", async () => {
  await using project = await memoryDirectory()
  const linked = await linkedProject(project.path, "ei-ignore")
  await fs.writeFile(path.join(project.path, ".git/info/exclude"), "exclude-ei.txt\n")
  const paths = ["exclude-ei.txt", "sub/priority-ei.txt", "sub/priority-keep.txt", "LOWER-EI.txt", "sub/seen-ei.txt"]
  const ignored = [true, true, false, false, false]
  const visible = paths.slice(2).sort()
  for (const root of [project.path, linked.directory]) {
    await fs.mkdir(path.join(root, "sub"))
    await fs.writeFile(path.join(root, ".gitignore"), "lower-ei.txt\n")
    await fs.writeFile(path.join(root, ".ignore"), "sub/priority-ei.txt\n!sub/priority-keep.txt\n")
    await fs.writeFile(path.join(root, "sub/.gitignore"), "!priority-ei.txt\npriority-keep.txt\n")
    for (const [i, file] of paths.entries()) {
      const receipt = await ok(root, "POST", "/file/item", { type: "file", path: file, content: "EIEXAMPLE\n" })
      expect(receipt).toMatchObject({ path: file, ignored: ignored[i] })
    }
    const entries = await ok(root, "POST", "/file/stat", { paths })
    expect(entries.map((entry) => entry.ignored)).toEqual(ignored)
    const listing = [...await ok(root, "GET", "/file?path="), ...await ok(root, "GET", "/file?path=sub")]
    expect(paths.map(file => listing.find(entry => entry.path === file)?.ignored)).toEqual(ignored)
    const index = await ok(root, "GET", "/find/file?type=file&query=&limit=200")
    expect(index.filter((file: string) => file.endsWith(".txt")).sort()).toEqual(visible)
    const hits = await ok(root, "GET", "/find?pattern=EIEXAMPLE")
    expect(hits.map(hit => hit.path.text).sort()).toEqual(visible)
  }
}, 300_000)

test("EI-04 the nearest rule wins within a family and an ignored ancestor governs all descendants", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  await runFixtureGit(root, ["init", "-b", "main"])
  await fs.mkdir(path.join(root, "sub/hidden"), { recursive: true })
  await fs.writeFile(path.join(root, ".rgignore"), "*.log\nsub/hidden/\n!sub/keep.txt\n/alias/keep.txt\n")
  await fs.writeFile(path.join(root, "sub/.ignore"), "keep.txt\n")
  await fs.writeFile(path.join(root, "sub/.rgignore"), "!ok.log\n!hidden/show.txt\n")
  const paths = ["sub/ok.log", "sub/other.log", "sub/hidden/show.txt", "sub/keep.txt"]
  for (const file of paths) await fs.writeFile(path.join(root, file), "EIANCESTOR\n")
  const entries = await ok(root, "POST", "/file/stat", { paths })
  expect(entries.map(entry => entry.ignored)).toEqual([false, true, true, false])
  await fs.writeFile(path.join(root, ".git/info/exclude"), "sub/ok.log\nsub/new.txt\n")
  await fs.writeFile(path.join(root, "sub/new.txt"), "new\n")
  const refreshed = await ok(root, "POST", "/file/stat", { paths: ["sub/ok.log", "sub/new.txt"] })
  expect(refreshed.map(entry => entry.ignored)).toEqual([false, true])
  const hits = await ok(root, "GET", "/find?pattern=EIANCESTOR")
  expect(hits.map(hit => hit.path.text).sort()).toEqual(["sub/keep.txt", "sub/ok.log"])
  await fs.symlink(path.join(root, "sub"), path.join(root, "alias"), process.platform === "win32" ? "junction" : "dir")
  const alias = await ok(root, "GET", "/file?path=alias")
  expect(alias.find(entry => entry.name === "keep.txt")).toMatchObject({ path: "alias/keep.txt", ignored: true })
}, 60_000)

test("EI-05 both removal routes publish and return the same unmerged branch conflict", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  const { branch, directory, occurrenceID } = await linkedProject(root, "ei-unmerged")
  const parent = await runFixtureGit(root, ["rev-parse", "HEAD"])
  const commit = await importRevision(directory, branch, "unmerged work", parent)
  const doc = await documentFor(root)
  for (const [method, route, id] of [
    ["DELETE", "/experimental/worktree", "worktree.remove"],
    ["POST", "/project/worktree/remove", "project.worktree.remove"],
  ]) {
    const conflict = await request(root, method, route, { directory, occurrenceID })
    conforms(doc, id, conflict)
    expect(conflict).toMatchObject({
      status: 409,
      body: { name: "WorktreeUnmergedError", data: { branch, commit, primaryBranch: "main", forceUnmergedDigest: expect.any(String) } },
    })
  }
  const worktrees = await ok(root, "GET", "/project/current/worktrees")
  expect(worktrees).toContainEqual(expect.objectContaining({ branch, occurrenceID, status: "managed" }))
  expect(await fs.readFile(path.join(directory, "entry.md"), "utf8")).toBe("unmerged work")
  expect(await runFixtureGit(directory, ["rev-parse", "HEAD"])).toBe(commit)
}, 300_000)

test("EI-06 reset publishes the unresolved revision and immutable intent errors while retaining replay", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  const { directory } = await linkedProject(root, "ei-reset")
  const doc = await documentFor(root)
  const reset = (operationID: string, baseRef: string) =>
    request(root, "POST", "/experimental/worktree/reset", { directory, operationID, baseRef })
  const invalid = await reset("unknown", "ei-unknown")
  conforms(doc, "worktree.reset", invalid)
  expect(invalid).toMatchObject({
    status: 400, body: { name: "WorktreeResetFailedError", data: { message: expect.any(String) } },
  })
  expect(await reset("accepted", "main")).toEqual({ status: 200, body: true })
  await fs.writeFile(path.join(directory, "entry.md"), "later edit")
  const changed = await reset("accepted", "HEAD")
  conforms(doc, "worktree.reset", changed)
  expect(changed).toMatchObject({
    status: 400,
    body: { name: "WorktreeResetFailedError", data: { message: expect.stringContaining("immutable reset intent") } },
  })
  await Instance.disposeAll()
  expect(await reset("accepted", "main")).toEqual({ status: 200, body: true })
  expect(await fs.readFile(path.join(directory, "entry.md"), "utf8")).toBe("later edit")
}, 300_000)

test("EI-07 missing, mixed and disabled problems use the first normalized path per workspace", async () => {
  await using project = await memoryDirectory()
  const workspaceRoot = project.path
  const missing = ["./gone.ts", "gone.ts", "src\\lost.ts", "./src/lost.ts"]
  const skipped = [
    { path: "gone.ts", reason: "unavailable" },
    { path: "src/lost.ts", reason: "unavailable" },
  ]
  if (process.platform === "win32") missing.push("GONE.ts")
  const missingOnly = await ok(workspaceRoot, "POST", "/lsp/problems", { paths: missing })
  expect(missingOnly).toMatchObject({ incomplete: true, totalErrors: 0 })
  expect(missingOnly.skippedFiles).toEqual(skipped)
  await fs.writeFile(path.join(workspaceRoot, "live.ts"), "const bad: string = 1\n")
  const paths = [...missing, "live.ts", "./live.ts"]
  const mixed = await ok(workspaceRoot, "POST", "/lsp/problems", { paths })
  expect(mixed.skippedFiles).toEqual(skipped)
  expect(mixed).toMatchObject({
    totalErrors: 1, incomplete: true,
    files: [{ path: "live.ts", errors: 1, diagnostics: [{ code: 2322 }] }],
  })
  const disabled = await LspManager.workspaceProblems({ workspaceRoot, paths, config: false })
  expect(disabled.skippedFiles).toEqual([{ path: "live.ts", reason: "disabled" }, ...skipped])
}, 60_000)
