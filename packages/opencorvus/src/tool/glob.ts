import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import path from "path"
import { Tool } from "./tool"
import { collectSearchFiles, searchPage } from "./search-page"
import { Filesystem } from "../util/filesystem"
import DESCRIPTION from "./glob.txt"
import { Ripgrep } from "../file/ripgrep"
import { Instance } from "../project/instance"
import { assertExternalDirectory } from "./external-directory"

const DEFAULT_GLOB_RESULT_LIMIT = 100
const MAX_GLOB_RESULT_LIMIT = 1_000
export const GLOB_MAX_SCAN_FILES = 5_000

const GlobSharedFields = {
  path: z
    .string()
    .optional()
    .describe("Directory to search; omit to use the current workspace directory."),
  limit: numericInput(z.number().int().min(1).max(MAX_GLOB_RESULT_LIMIT))
    .optional()
    .describe(`Max matches to return (default ${DEFAULT_GLOB_RESULT_LIMIT}, max ${MAX_GLOB_RESULT_LIMIT})`),
  offset: numericInput(z.number().int().min(0))
    .optional()
    .describe("0-based result offset for pagination (default 0)"),
}

const SingleGlobParams = z
  .object({
    pattern: z.string().refine((value) => value.trim().length > 0, "pattern must be a non-empty string."),
    ...GlobSharedFields,
  })
  .strict()

const BatchGlobParams = z
  .object({
    patterns: z
      .array(z.string().min(1))
      .min(1)
      .max(16)
      .refine((items) => items.some((item) => item.trim().length > 0), "At least one non-empty glob pattern is required."),
    ...GlobSharedFields,
  })
  .strict()

export const GlobTool = Tool.define("glob", {
  description: DESCRIPTION,
  parameters: z.union([SingleGlobParams, BatchGlobParams], {
    error: "Provide either `pattern` (non-empty string) or `patterns` (non-empty array of glob strings), not both.",
  }),
  async execute(params, ctx) {
    // Re-inclusions are order-sensitive, and spaces can be part of a name.
    const activePatterns = "patterns" in params ? params.patterns.filter(item => item.trim()) : [params.pattern]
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

    const { files, capped } = await collectSearchFiles(ctx, search, activePatterns, GLOB_MAX_SCAN_FILES)
    const sorted = offset >= files.length ? [] : await Ripgrep.filesByModificationTime(
      files.map(file => path.resolve(search, file)), () => ctx.abort.throwIfAborted(),
    )
    const selected = sorted.slice(offset, offset + limit)
    const { hasMore, notice } = searchPage("files", offset, selected.length, files.length, capped)
    const output = selected.map(file => file.path)
    if (notice) {
      if (output.length) output.push("")
      output.push(notice)
    }

    return {
      title: path.relative(Instance.worktree, search) || ".",
      metadata: {
        count: selected.length,
        totalMatches: files.length,
        offset,
        limit,
        hasMore,
        truncated: capped,
      },
      output: output.join("\n"),
    }
  },
})
