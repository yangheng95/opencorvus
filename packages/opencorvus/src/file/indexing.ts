import { Bus } from "@/bus"
import path from "path"
import fs from "fs"
import { Filesystem } from "../util/filesystem"
import { Instance } from "../project/instance"
import { createInstanceState } from "../project/instance-state"
import { Project } from "../project/project"
import { readProjectIndex, type ProjectIndex } from "./project-index"
import fuzzysort from "fuzzysort"
import { Global } from "../global"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { unicodeFuzzySearchKey } from "@opencorvus-ai/util/unicode-search"
import { toProjectWirePath } from "../project/vcs-porcelain"
import { Vcs } from "../project/vcs"
import { statusRows } from "../project/vcs-status"
import { FileWatcher } from "./watcher"
import { Event, FILE_INDEX_CACHE_TTL_MS, Info, ListingNode, log } from "./contracts"
import { assertAllowedFilePath, isPathAllowed, fileInvalidPath, isMissingPathError, fileNotFound, createIgnoreMatcher, nodeForEntry } from "./paths"


const state = createInstanceState(
  () => {
    type Scan = { result: Promise<ProjectIndex>; expiresAt: number; controller: AbortController }
    const live = new Set<Scan>()
    let current: Scan | undefined
    let disposed = false
    const invalidate = () => {
      const prior = current
      current = undefined
      prior?.controller.abort()
    }
    const unsubscribeWatcher = Bus.subscribe(FileWatcher.Event.Updated, (event) => {
      const { file, event: kind } = event.properties
      if (kind !== "change" || /(?:^|[\\/])(?:\.(?:gitignore|ignore|rgignore)|\.git[\\/]info[\\/]exclude)$/.test(file)) {
        invalidate()
      }
    })
    const unsubscribeEdited = Bus.subscribe(Event.Edited, invalidate)

    const isHomeDirectory = Filesystem.resolve(Instance.directory) === Filesystem.resolve(Global.Path.home)

    const scan = async (signal: AbortSignal): Promise<ProjectIndex> => {
      // Disable scanning if in root of file system
      if (Instance.directory === path.parse(Instance.directory).root) return { files: [], dirs: [] }

      if (isHomeDirectory) {
        const dirs = new Set<string>()
        const ignore = new Set<string>()

        if (process.platform === "darwin") {
          ignore.add("Library")
          ignore.add(".Trash")
          ignore.add("Caches")
        }
        if (process.platform === "win32") {
          ignore.add("AppData")
          ignore.add("$Recycle.Bin")
          ignore.add("System Volume Information")
        }

        const ignoreNested = new Set(["node_modules", "dist", "build", "target", "vendor"])
        const shouldIgnore = (name: string) => name.startsWith(".") || ignore.has(name)
        const shouldIgnoreNested = (name: string) => name.startsWith(".") || ignoreNested.has(name)

        const top = await fs.promises
          .readdir(Instance.directory, { withFileTypes: true })
          .catch(() => [] as fs.Dirent[])

        for (const entry of top) {
          signal.throwIfAborted()
          if (!entry.isDirectory()) continue
          if (shouldIgnore(entry.name)) continue
          dirs.add(entry.name + "/")

          const base = path.join(Instance.directory, entry.name)
          const children = await fs.promises.readdir(base, { withFileTypes: true }).catch(() => [] as fs.Dirent[])
          for (const child of children) {
            if (!child.isDirectory()) continue
            if (shouldIgnoreNested(child.name)) continue
            dirs.add(entry.name + "/" + child.name + "/")
          }
        }

        return { files: [], dirs: Array.from(dirs).toSorted() }
      }

      const result = await readProjectIndex(Instance.directory, signal)
      // Enumeration order must not decide equal-score search windows.
      result.files = result.files.map(toProjectWirePath).sort()
      result.dirs = result.dirs.map(toProjectWirePath).sort()
      return result
    }

    return {
      async files(): Promise<ProjectIndex> {
        while (!disposed) {
          if (!current || Date.now() >= current.expiresAt) {
            const controller = new AbortController()
            const entry: Scan = { result: scan(controller.signal), expiresAt: Infinity, controller }
            live.add(entry)
            current = entry
          }
          const entry = current
          try {
            const result = await entry.result
            if (entry !== current) continue
            if (entry.expiresAt === Infinity) entry.expiresAt = Date.now() + FILE_INDEX_CACHE_TTL_MS
            return result
          } catch (error) {
            if (current === entry) current = undefined
            if (entry.controller.signal.aborted && error === entry.controller.signal.reason) continue
            throw error
          } finally {
            live.delete(entry)
          }
        }
        throw new DOMException("Project index disposed", "AbortError")
      },
      async dispose() {
        disposed = true
        unsubscribeWatcher()
        unsubscribeEdited()
        invalidate()
        const scans = [...live]
        for (const scan of scans) scan.controller.abort()
        const results = await Promise.allSettled(scans.map(scan => scan.result))
        const failures = results.flatMap((result, i) =>
          result.status === "rejected" && result.reason !== scans[i].controller.signal.reason ? [result.reason] : [],
        )
        if (failures.length) throw new AggregateError(failures, "Project index disposal failed")
      },
    }
  },
  async (entry) => {
    await entry.dispose()
  },
  "file-index",
)

export async function status() {
  if (!Project.isGitRepo(Instance.directory)) return []
  const rows = await statusRows()
  if (!rows.length) return []
  // Porcelain owns membership. A staged edit can have zero net lines against HEAD.
  const stats = new Map((await Vcs.diff("git", { patch: false })).map(diff => [diff.file, diff]))
  const paths = new Map<string, Info>()
  for (const row of rows) {
    const diff = stats.get(row.path)
    const status: Info["status"] = row.conflicted
      ? "conflicted"
      : row.worktreeStatus === "D" || row.indexStatus === "D"
        ? "deleted"
        : row.untracked || row.indexStatus === "A" || row.worktreeStatus === "A"
          ? "added"
          : "modified"
    const existing = paths.get(row.path)
    paths.set(row.path, {
      path: row.path,
      // Unmerged conflict always dominates; otherwise a staged deletion and an untracked replacement share one physical path.
      status: existing?.status === "conflicted" || status === "conflicted" ? "conflicted" : existing ? "modified" : status,
      added: diff?.additions ?? 0,
      removed: diff?.deletions ?? 0,
    })
  }
  return [...paths.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export async function list(dir?: string) {
  const exclude = [".git", ".DS_Store"]
  const normalizedDir = dir && !path.isAbsolute(dir) ? dir.replace(/[\\/]+$/, "") : dir
  const resolved = normalizedDir ? path.join(Instance.directory, normalizedDir) : Instance.directory

  if (normalizedDir) {
    await assertAllowedFilePath({ file: normalizedDir, fullPath: resolved })
  } else if (dir && path.isAbsolute(dir)) {
    await assertAllowedFilePath({ file: dir, fullPath: resolved })
  } else if (!(await isPathAllowed(resolved))) {
    throw fileInvalidPath({ path: dir ?? "", message: `Access denied: path escapes project directory` })
  }

  const entries = await fs.promises.readdir(resolved, {
    withFileTypes: true,
  }).catch((error) => {
    if (isMissingPathError(error)) {
      throw fileNotFound({ path: dir ?? "", message: `Directory entry not found: ${dir || "."}` })
    }
    throw error
  })
  const ignored = await createIgnoreMatcher(resolved)
  const nodes: ListingNode[] = []
  for (const child of entries) {
    if (exclude.includes(child.name)) continue
    const fullPath = path.join(resolved, child.name)
    const entry = await fs.promises.lstat(fullPath, { bigint: true }).catch((error) => {
      if (!isMissingPathError(error)) throw error
    })
    if (!entry) continue
    let directoryTarget = entry.isDirectory()
    if (entry.isSymbolicLink() && (await isPathAllowed(fullPath))) {
      try {
        directoryTarget = (await fs.promises.stat(fullPath)).isDirectory()
      } catch (error) {
        if (!isMissingPathError(error)) throw error
      }
    }
    nodes.push({ ...nodeForEntry(fullPath, entry, ignored), directoryTarget })
  }
  return nodes.sort((a, b) => {
    if (a.directoryTarget !== b.directoryTarget) {
      return a.directoryTarget ? -1 : 1
    }
    return a.name.localeCompare(b.name)
  })
}

export async function search(input: { query: string; limit?: number; dirs?: boolean; type?: "file" | "directory" }) {
  const text = input.query.trim()
  const pathText = text.length >= 2 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text
  const absolutePath = path.isAbsolute(pathText) ? pathText : undefined
  const directory = Instance.directory
  const query = text.split(path.sep).join("/")
  const limit = input.limit ?? 100
  const kind = input.type ?? (input.dirs === false ? "file" : "all")
  log.info("search", { query, kind })

  const result = await state().files()

  const hidden = (item: string) => {
    const normalized = item.replace(/\/+$/, "")
    return normalized.split("/").some((p) => p.startsWith(".") && p.length > 1)
  }
  const preferHidden = query.startsWith(".") || query.includes("/.")
  const sortHiddenLast = (items: string[]) => {
    if (preferHidden) return items
    const visible: string[] = []
    const hiddenItems: string[] = []
    for (const item of items) {
      const isHidden = hidden(item)
      if (isHidden) hiddenItems.push(item)
      if (!isHidden) visible.push(item)
    }
    return [...visible, ...hiddenItems]
  }
  if (!query) {
    if (kind === "file") return result.files.slice(0, limit)
    return sortHiddenLast(result.dirs).slice(0, limit)
  }

  const items =
    kind === "file" ? result.files : kind === "directory" ? result.dirs : [...result.files, ...result.dirs].sort()

  if (text.startsWith('"') && text.endsWith('"')) {
    const labelledPath = items.find((item) =>
      filePathLabel(item) === text || filePathLabel(item.replace(/\/$/, "")) === text,
    )
    if (labelledPath !== undefined) return [labelledPath]
  }

  if (absolutePath) {
    if (!Filesystem.contains(directory, absolutePath)) return []
    const indexedPath = items.find((item) => path.relative(absolutePath, path.join(directory, item)) === "")
    return indexedPath === undefined ? [] : [indexedPath]
  }

  const fuzzyQuery = unicodeFuzzySearchKey(query)
  const match = (candidates: string[]) => Array.from(fuzzysort.go(fuzzyQuery, candidates, {
    key: (item) => unicodeFuzzySearchKey(item),
    limit,
  }))
    .sort((a, b) => b.score - a.score || (a.obj < b.obj ? -1 : a.obj > b.obj ? 1 : 0))
    .map((r) => r.obj)
  const output = kind === "directory" && !preferHidden
    ? [...match(items.filter((item) => !hidden(item))), ...match(items.filter(hidden))].slice(0, limit)
    : match(items)

  log.info("search", { query, kind, results: output.length })
  return output
}
