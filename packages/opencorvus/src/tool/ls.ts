import z from "zod"
import { Tool } from "./tool"
import * as path from "path"
import DESCRIPTION from "./ls.txt"
import { Instance } from "../project/instance"
import { Ripgrep } from "../file/ripgrep"
import { Filesystem } from "../util/filesystem"
import { assertExternalDirectory } from "./external-directory"

const IGNORE_PATTERNS = [
  "node_modules/",
  "__pycache__/",
  ".git/",
  // `.opencorvus/` covers all Task runtime data and dispatch worktrees.
  ".opencorvus/",
  ".opencorvus-meta.json",
  "dist/",
  "build/",
  "target/",
  "vendor/",
  "bin/",
  "obj/",
  ".idea/",
  ".vscode/",
  ".zig-cache/",
  "zig-out",
  ".coverage",
  "coverage/",
  "tmp/",
  "temp/",
  ".cache/",
  "cache/",
  "logs/",
  ".venv/",
  "venv/",
  "env/",
]

const LIMIT = 100

/** Render a deterministic POSIX-normalized file list into an indented directory tree in $O(D)$. */
export function renderDirectoryTree(rootLabel: string, relativeFiles: readonly string[]): string {
  const childrenByDir = new Map<string, Set<string>>()
  const filesByDir = new Map<string, string[]>()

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
  }),
  async execute(params, ctx) {
    const rawPath =
      params.path && process.platform === "win32" ? Filesystem.windowsPath(params.path) : params.path
    const searchPath = path.resolve(Instance.directory, rawPath || ".")
    await assertExternalDirectory(ctx, searchPath, { kind: "directory" })

    const ignoreGlobs = IGNORE_PATTERNS.map((p) => `!${p}*`).concat(params.ignore?.map((p) => `!${p}`) || [])
    const files: string[] = []
    const executionAuthority = Tool.requireExecutionAuthority(ctx)
    const matches = executionAuthority.kind === "task"
      ? Ripgrep.filesForTask({
          cwd: searchPath,
          glob: ignoreGlobs,
          signal: ctx.abort,
          taskID: executionAuthority.taskID,
        })
      : Ripgrep.filesForHost({ cwd: searchPath, glob: ignoreGlobs, signal: ctx.abort })
    for await (const file of matches) {
      files.push(file)
      if (files.length >= LIMIT) break
    }

    const output = renderDirectoryTree(searchPath, files)

    return {
      title: path.relative(Instance.worktree, searchPath),
      metadata: {
        count: files.length,
        truncated: files.length >= LIMIT,
      },
      output,
    }
  },
})
