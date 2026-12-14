import fs from "node:fs/promises"
import z from "zod"
import path from "path"
import { Tool } from "./tool"
import { Filesystem } from "../util/filesystem"
import DESCRIPTION from "./glob.txt"
import { Ripgrep } from "../file/ripgrep"
import { Instance } from "../project/instance"
import { assertExternalDirectory } from "./external-directory"

const DEFAULT_GLOB_RESULT_LIMIT = 100
const MAX_GLOB_RESULT_LIMIT = 1_000
export const GLOB_MAX_SCAN_FILES = 5_000
const GLOB_STAT_CONCURRENCY = 32

export const GlobTool = Tool.define("glob", {
  description: DESCRIPTION,
  parameters: z.object({
    pattern: z
      .string()
      .optional()
      .describe("Single glob pattern (provide `pattern` or `patterns`)"),
    patterns: z
      .array(z.string().min(1))
      .min(1)
      .max(16)
      .optional()
      .describe("1..16 glob patterns in one traversal (provide `pattern` or `patterns`)"),
    path: z
      .string()
      .optional()
      .describe("Directory to search; omit to use the current workspace directory."),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_GLOB_RESULT_LIMIT)
      .optional()
      .describe(`Max matches to return (default ${DEFAULT_GLOB_RESULT_LIMIT}, max ${MAX_GLOB_RESULT_LIMIT})`),
    offset: z.coerce
      .number()
      .int()
      .min(0)
      .optional()
      .describe("0-based result offset for pagination (default 0)"),
  }),
  async execute(params, ctx) {
    const hasSingle = typeof params.pattern === "string" && params.pattern.trim().length > 0
    const hasBatch = Array.isArray(params.patterns) && params.patterns.length > 0
    if (hasSingle && hasBatch) {
      throw new Error("Provide either `pattern` or `patterns`, not both.")
    }
    if (!hasSingle && !hasBatch) {
      throw new Error("Either `pattern` (non-empty string) or `patterns` (non-empty array of glob strings) is required.")
    }
    const activePatterns = hasBatch
      ? [...new Set(params.patterns!.map((item) => item.trim()).filter(Boolean))]
      : [params.pattern!]
    if (activePatterns.length === 0) {
      throw new Error("At least one non-empty glob pattern is required.")
    }

    let search = params.path ?? Instance.directory
    // On win32, translate Git Bash / Cygwin / WSL mount paths
    // (`/c/...`, `/mnt/c/...`) to native Windows form BEFORE path.isAbsolute
    // / path.resolve / fs.stat see it.
    if (process.platform === "win32") search = Filesystem.windowsPath(search)
    search = path.isAbsolute(search) ? search : path.resolve(Instance.directory, search)
    await assertExternalDirectory(ctx, search)

    const limit = params.limit ?? DEFAULT_GLOB_RESULT_LIMIT
    const offset = params.offset ?? 0

    const candidates: string[] = []
    const seenPaths = new Set<string>()
    let hitScanCap = false
    const executionAuthority = Tool.requireExecutionAuthority(ctx)
    const matches =
      executionAuthority.kind === "task"
        ? Ripgrep.filesForTask({
            cwd: search,
            glob: activePatterns,
            signal: ctx.abort,
            taskID: executionAuthority.taskID,
          })
        : Ripgrep.filesForHost({ cwd: search, glob: activePatterns, signal: ctx.abort })
    for await (const file of matches) {
      const full = path.resolve(search, file)
      if (seenPaths.has(full)) continue
      seenPaths.add(full)
      if (candidates.length >= GLOB_MAX_SCAN_FILES) {
        hitScanCap = true
        break
      }
      candidates.push(full)
    }

    const files: Array<{ path: string; mtime: number }> = []
    for (let i = 0; i < candidates.length; i += GLOB_STAT_CONCURRENCY) {
      ctx.abort.throwIfAborted()
      const batch = candidates.slice(i, i + GLOB_STAT_CONCURRENCY)
      const batchStats = await Promise.all(
        batch.map(async (full) => {
          const stat = await fs.stat(full).catch(() => undefined)
          return { path: full, mtime: stat ? stat.mtime.getTime() : 0 }
        }),
      )
      files.push(...batchStats)
    }
    files.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
    const selected = files.slice(offset, offset + limit)
    const hasMoreAfterPage = offset + selected.length < files.length
    const truncated = hitScanCap || hasMoreAfterPage

    const output: string[] = []
    if (selected.length === 0) output.push("No files found")
    if (selected.length > 0) {
      output.push(...selected.map((f) => f.path))
      if (truncated) {
        output.push("")
        const nextOffsetHint = hasMoreAfterPage ? ` Pass offset=${offset + selected.length} for the next page.` : ""
        output.push(
          `(Results are truncated: showing ${offset + 1}..${offset + selected.length} of ${files.length}${hitScanCap ? "+" : ""} matches.${nextOffsetHint})`,
        )
      }
    }

    return {
      title: path.relative(Instance.worktree, search),
      metadata: {
        count: selected.length,
        totalMatches: files.length,
        offset,
        limit,
        truncated,
      },
      output: output.join("\n"),
    }
  },
})
