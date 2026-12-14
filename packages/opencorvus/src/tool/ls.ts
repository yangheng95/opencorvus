import z from "zod"
import { Tool } from "./tool"
import * as path from "path"
import DESCRIPTION from "./ls.txt"
import { Instance } from "../project/instance"
import { Ripgrep } from "../file/ripgrep"
import { Filesystem } from "../util/filesystem"
import { assertExternalDirectory } from "./external-directory"

const DEFAULT_IGNORE_DIRS = [
  "node_modules",
  "__pycache__",
  ".git",
  // `.opencorvus/` covers all Task runtime data and dispatch worktrees.
  ".opencorvus",
  "dist",
  "build",
  "target",
  "vendor",
  "obj",
  ".idea",
  ".vscode",
  ".zig-cache",
  "zig-out",
  "coverage",
  "tmp",
  "temp",
  ".cache",
  "cache",
  "logs",
  ".venv",
  "venv",
]

const DEFAULT_IGNORE_FILES = [".opencorvus-meta.json", ".coverage"]

const DEFAULT_LIMIT = 200
const MAX_LIMIT = 1000
const MAX_COLLECT_FILES = 10_000

/** Render a deterministic POSIX-normalized file list into an indented directory tree in O(D). */
export function renderDirectoryTree(
  rootLabel: string,
  relativeFiles: readonly string[],
  options?: { maxDepth?: number },
): string {
  const maxDepth = options?.maxDepth
  const childrenByDir = new Map<string, Set<string>>()
  const filesByDir = new Map<string, string[]>()
  const collapsedCountsByDir = new Map<string, number>()

  const registerChildDir = (parent: string, child: string) => {
    let set = childrenByDir.get(parent)
    if (!set) {
      set = new Set<string>()
      childrenByDir.set(parent, set)
    }
    set.add(child)
  }

  for (const rawFile of relativeFiles) {
    const normalized = rawFile.replaceAll("\\", "/")
    const dir = path.posix.dirname(normalized)
    const parts = dir === "." ? [] : dir.split("/").filter(Boolean)

    // File depth is `parts.length + 1` (root-level file has depth 1).
    if (maxDepth !== undefined && parts.length + 1 > maxDepth) {
      const visibleParts = parts.slice(0, maxDepth)
      let parent = "."
      for (let i = 0; i < visibleParts.length; i += 1) {
        const child = i === 0 ? visibleParts[0]! : `${parent}/${visibleParts[i]!}`
        registerChildDir(parent, child)
        parent = child
      }
      const collapsedDir = visibleParts.join("/")
      collapsedCountsByDir.set(collapsedDir, (collapsedCountsByDir.get(collapsedDir) ?? 0) + 1)
      continue
    }

    let parent = "."
    for (let i = 0; i < parts.length; i += 1) {
      const child = i === 0 ? parts[0]! : `${parent}/${parts[i]!}`
      registerChildDir(parent, child)
      parent = child
    }

    const bucketKey = parts.length === 0 ? "." : parts.join("/")
    let bucket = filesByDir.get(bucketKey)
    if (!bucket) {
      bucket = []
      filesByDir.set(bucketKey, bucket)
    }
    bucket.push(path.posix.basename(normalized))
  }

  function renderDir(dirPath: string, depth: number): string {
    const indent = "  ".repeat(depth)
    let output = ""

    if (depth > 0) {
      const collapsed = collapsedCountsByDir.get(dirPath)
      const hasVisibleChildren =
        (childrenByDir.get(dirPath)?.size ?? 0) > 0 || (filesByDir.get(dirPath)?.length ?? 0) > 0
      if (collapsed && !hasVisibleChildren) {
        output += `${indent}${path.posix.basename(dirPath)}/ (${collapsed} file${collapsed === 1 ? "" : "s"})\n`
        return output
      }
      output += `${indent}${path.posix.basename(dirPath)}/\n`
    }

    const childIndent = "  ".repeat(depth + 1)
    const children = [...(childrenByDir.get(dirPath) ?? [])].sort()
    for (const child of children) {
      output += renderDir(child, depth + 1)
    }

    const dirFiles = filesByDir.get(dirPath)
    if (dirFiles) {
      for (const file of dirFiles.sort()) {
        output += `${childIndent}${file}\n`
      }
    }

    return output
  }

  return `${rootLabel}/\n` + renderDir(".", 0)
}

export const ListTool = Tool.define("list", {
  description: DESCRIPTION,
  parameters: z.object({
    path: z.string().describe("Directory path (default workspace root)").optional(),
    ignore: z.array(z.string()).describe("Extra ignore globs").optional(),
    depth: z.coerce.number().int().min(1).max(20).describe("Max directory tree depth (optional)").optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_LIMIT)
      .describe(`Max files to render (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT})`)
      .optional(),
  }),
  async execute(params, ctx) {
    const rawPath =
      params.path && process.platform === "win32" ? Filesystem.windowsPath(params.path) : params.path
    const searchPath = path.resolve(Instance.directory, rawPath || ".")
    await assertExternalDirectory(ctx, searchPath)

    const limit = params.limit ?? DEFAULT_LIMIT
    const defaultIgnoreGlobs = [
      ...DEFAULT_IGNORE_DIRS.map((dir) => `!**/${dir}/**`),
      ...DEFAULT_IGNORE_FILES.map((file) => `!**/${file}`),
    ]
    const extraIgnoreGlobs = (params.ignore ?? []).map((p) => (p.startsWith("!") ? p : `!${p}`))
    const ignoreGlobs = [...defaultIgnoreGlobs, ...extraIgnoreGlobs]

    const collected: string[] = []
    let hitCollectCap = false
    const executionAuthority = Tool.requireExecutionAuthority(ctx)
    const matches =
      executionAuthority.kind === "task"
        ? Ripgrep.filesForTask({
            cwd: searchPath,
            glob: ignoreGlobs,
            signal: ctx.abort,
            taskID: executionAuthority.taskID,
          })
        : Ripgrep.filesForHost({ cwd: searchPath, glob: ignoreGlobs, signal: ctx.abort })

    for await (const file of matches) {
      collected.push(file.replaceAll("\\", "/"))
      if (collected.length >= MAX_COLLECT_FILES) {
        hitCollectCap = true
        break
      }
    }

    collected.sort()
    const truncated = hitCollectCap || collected.length > limit
    const selected = truncated ? collected.slice(0, limit) : collected
    let output = renderDirectoryTree(searchPath, selected, { maxDepth: params.depth })
    if (truncated) {
      output += `\n(Showing ${selected.length} of ${collected.length}${hitCollectCap ? "+" : ""} files; pass a narrower \`path\`, \`depth\`, or higher \`limit\` up to ${MAX_LIMIT}.)`
    }

    return {
      title: path.relative(Instance.worktree, searchPath),
      metadata: {
        count: selected.length,
        totalScanned: collected.length,
        truncated,
      },
      output,
    }
  },
})
