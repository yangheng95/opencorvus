import z from "zod"
import { braceExpand, Minimatch } from "minimatch"
import { Tool } from "./tool"
import { Filesystem } from "../util/filesystem"
import { Ripgrep } from "../file/ripgrep"
import { FileIgnore } from "../file/ignore"
import { Process } from "../util/process"
import { fileSource } from "./source"
import { searchCodeLineOffsets, searchCodeLines, type SearchCodeLine } from "./search-code-lines"

import DESCRIPTION from "./grep.txt"
import { Instance } from "../project/instance"
import path from "path"
import fs from "node:fs/promises"
import { assertExternalDirectory } from "./external-directory"
import { redactInlinePayloads } from "../util/inline-base64"
import { activeExecutionCapsuleRuntimeFact } from "@/execution-capsule/runtime"

const MAX_LINE_LENGTH = 2000
const MATCH_CONTEXT_BEFORE = 40
const MAX_BATCH_ARGUMENT_CHARACTERS = 12_000
const MAX_INCLUDE_PATTERN_LENGTH = 4096
const MAX_INCLUDE_EXPANSIONS = 256
const MAX_INCLUDE_GLOBSTARS = 32
const SEARCH_CODE_TIMEOUT_MS = 30_000
const DEFAULT_SEARCH_LIMIT = 100
const MAX_SEARCH_LIMIT = 500
const MAX_CONTEXT_LINES = 20
export const SEARCH_CODE_MAX_OUTPUT_BYTES = 2 * 1024 * 1024

export class SearchCodeExecutionError extends Error {
  readonly code = "SEARCH_CODE_EXECUTION_FAILED"

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "SearchCodeExecutionError"
  }
}

function executionError(cause: unknown) {
  const detail = cause instanceof Error ? cause.message : String(cause)
  return new SearchCodeExecutionError(`search_code execution failed: ${detail}`, { cause })
}

const STAT_CONCURRENCY = 32

function parseIncludeFilter(searchPath: string, searchIsFile: boolean, include: string | undefined): {
  match: (filePath: string) => boolean
  nativeTypeGlobs?: string[]
} {
  if (!include) return { match: (_filePath: string) => true }
  const pattern = include.replaceAll("\\", "/")
  let matcher: Minimatch
  let expanded: string[]
  try {
    if (pattern.length > MAX_INCLUDE_PATTERN_LENGTH) {
      throw new Error(`include exceeds ${MAX_INCLUDE_PATTERN_LENGTH} characters`)
    }
    expanded = braceExpand(pattern, { braceExpandMax: MAX_INCLUDE_EXPANSIONS + 1 })
    if (expanded.length > MAX_INCLUDE_EXPANSIONS) {
      throw new Error(`include expands to more than ${MAX_INCLUDE_EXPANSIONS} patterns`)
    }
    if (
      expanded.some(
        (expandedPattern) =>
          expandedPattern.split("/").filter((segment) => segment === "**").length > MAX_INCLUDE_GLOBSTARS,
      )
    ) {
      throw new Error(`include contains more than ${MAX_INCLUDE_GLOBSTARS} globstar path segments`)
    }
    matcher = new Minimatch(pattern, {
      dot: true,
      matchBase: !pattern.includes("/"),
      braceExpandMax: MAX_INCLUDE_EXPANSIONS,
      noext: true,
    })
  } catch (cause) {
    throw executionError(cause)
  }
  const canUseNativeType =
    !searchIsFile &&
    expanded.length > 0 &&
    expanded.every(
      (item) => item.length > 0 && !item.includes("/") && !item.startsWith("!") && !item.includes(":"),
    )
  return {
    match: (filePath: string) => {
      const candidate = (searchIsFile ? path.basename(filePath) : path.relative(searchPath, filePath)).replaceAll(
        "\\",
        "/",
      )
      return matcher.match(candidate)
    },
    ...(canUseNativeType ? { nativeTypeGlobs: expanded } : {}),
  }
}

async function statMtimesConcurrently(
  paths: readonly string[],
  abort: AbortSignal,
  deadlineAt: number,
): Promise<Map<string, number>> {
  const mtimes = new Map<string, number>()
  for (let i = 0; i < paths.length; i += STAT_CONCURRENCY) {
    abort.throwIfAborted()
    if (Date.now() >= deadlineAt) {
      throw executionError(new Error(`search_code exceeded its ${SEARCH_CODE_TIMEOUT_MS}ms deadline`))
    }
    const batch = paths.slice(i, i + STAT_CONCURRENCY)
    const results = await Promise.all(
      batch.map(async (filePath) => {
        const stat = await fs.stat(filePath).catch(() => undefined)
        return [filePath, stat ? stat.mtime.getTime() : undefined] as const
      }),
    )
    for (const [filePath, mtime] of results) {
      if (mtime !== undefined) mtimes.set(filePath, mtime)
    }
  }
  return mtimes
}

function batches(paths: string[], baseArgumentCharacters: number) {
  const result: string[][] = []
  let current: string[] = []
  let characters = baseArgumentCharacters
  for (const filePath of paths) {
    const nextCharacters = filePath.length + 3
    if (current.length > 0 && characters + nextCharacters > MAX_BATCH_ARGUMENT_CHARACTERS) {
      result.push(current)
      current = []
      characters = baseArgumentCharacters
    }
    current.push(filePath)
    characters += nextCharacters
  }
  if (current.length > 0) result.push(current)
  return result
}

function noFiles(pattern: string) {
  return {
    title: pattern,
    metadata: { matches: 0, truncated: false },
    output: "No files found",
  }
}

function clampLinePreview(rawLine: string, matchOffset = 0): string {
  let effectiveOffset = matchOffset
  const lineText = redactInlinePayloads(rawLine, (start, end, replacement) => {
    if (effectiveOffset >= end) effectiveOffset += replacement.length - (end - start)
    else if (effectiveOffset >= start) effectiveOffset = start
  })
  let start = lineText.length > MAX_LINE_LENGTH ? Math.max(0, effectiveOffset - MATCH_CONTEXT_BEFORE) : 0
  const first = lineText.charCodeAt(start)
  const previous = lineText.charCodeAt(start - 1)
  if (first >= 0xdc00 && first <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) start--
  let end = Math.min(lineText.length, start + MAX_LINE_LENGTH)
  const last = lineText.charCodeAt(end - 1)
  const next = lineText.charCodeAt(end)
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  const cropped = (start > 0 ? "..." : "") + lineText.slice(start, end) + (end < lineText.length ? "..." : "")
  return start > 0 || end < lineText.length ? redactInlinePayloads(cropped) : cropped
}

export const SearchCodeTool = Tool.define("search_code", {
  description: DESCRIPTION,
  parameters: z.object({
    pattern: z
      .string()
      .describe(
        'Required regex (or literal when fixed_strings=true) pattern to search for in file contents. This field is named "pattern"; do not use "query".',
      ),
    path: z.string().optional().describe("The file or directory to search. Defaults to the current working directory."),
    include: z.string().optional().describe('File pattern to include in the search (e.g. "*.js", "*.{ts,tsx}")'),
    fixed_strings: z.boolean().optional().describe("Treat `pattern` as a literal string instead of a regex (`-F`)"),
    case_insensitive: z.boolean().optional().describe("Perform case-insensitive matching (`-i`)"),
    context_lines: z.coerce
      .number()
      .int()
      .min(0)
      .max(MAX_CONTEXT_LINES)
      .optional()
      .describe(`Surrounding context lines before and after each match (0..${MAX_CONTEXT_LINES})`),
    output_mode: z
      .enum(["content", "files_with_matches", "count"])
      .optional()
      .describe('Result format: "content" (default matching lines), "files_with_matches", or "count"'),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_SEARCH_LIMIT)
      .optional()
      .describe(`Maximum items to return per page (default ${DEFAULT_SEARCH_LIMIT}, max ${MAX_SEARCH_LIMIT})`),
    offset: z.coerce
      .number()
      .int()
      .min(0)
      .optional()
      .describe("0-based item offset for pagination (default 0)"),
  }),
  async execute(params, ctx) {
    ctx.abort.throwIfAborted()
    if (!params.pattern) {
      throw new Error("pattern is required")
    }

    const outputMode = params.output_mode ?? "content"
    const contextLines = outputMode === "content" ? (params.context_lines ?? 0) : 0
    const limit = params.limit ?? DEFAULT_SEARCH_LIMIT
    const offset = params.offset ?? 0

    let searchPath = params.path ?? Instance.directory
    if (process.platform === "win32") searchPath = Filesystem.windowsPath(searchPath)
    searchPath = path.isAbsolute(searchPath) ? searchPath : path.resolve(Instance.directory, searchPath)
    await assertExternalDirectory(ctx, searchPath)
    const searchStat = await fs.stat(searchPath)
    const commandCwd = searchStat.isDirectory()
      ? searchPath
      : searchStat.isFile()
        ? path.dirname(searchPath)
        : undefined
    if (!commandCwd) throw new Error(`Search path is not a file or directory: ${searchPath}`)

    const executionAuthority = Tool.requireExecutionAuthority(ctx)
    const rgPath =
      executionAuthority.kind === "task"
        ? ((await activeExecutionCapsuleRuntimeFact())?.ripgrepPath ?? (await Ripgrep.filepath()))
        : await Ripgrep.filepath()
    const deadlineAt = Date.now() + SEARCH_CODE_TIMEOUT_MS
    const includeFilter = parseIncludeFilter(searchPath, searchStat.isFile(), params.include)
    const matchesInclude = includeFilter.match
    let remainingOutputBytes = SEARCH_CODE_MAX_OUTPUT_BYTES
    const run = async (args: string[], input?: AsyncIterable<Uint8Array>) => {
      const timeoutMs = deadlineAt - Date.now()
      if (timeoutMs <= 0) {
        throw executionError(new Error(`search_code exceeded its ${SEARCH_CODE_TIMEOUT_MS}ms deadline`))
      }
      if (remainingOutputBytes <= 0) {
        throw executionError(new Error(`search_code output exceeded ${SEARCH_CODE_MAX_OUTPUT_BYTES} bytes`))
      }
      const command = [rgPath, ...args]
      const options = {
        abort: ctx.abort,
        timeoutMs,
        maxOutputBytes: remainingOutputBytes,
        nothrow: true,
        owner: "search-code",
        input,
      }
      let result: Process.Result
      try {
        result =
          executionAuthority.kind === "task"
            ? await Process.runTask({ taskID: executionAuthority.taskID, cwd: commandCwd }, command, options)
            : await Process.runHost(command, { ...options, cwd: commandCwd })
        ctx.abort.throwIfAborted()
      } catch (cause) {
        ctx.abort.throwIfAborted()
        throw executionError(cause)
      }
      remainingOutputBytes -= result.stdout.byteLength + result.stderr.byteLength
      return result
    }
    const modeFlagArgs = [
      ...(params.fixed_strings ? ["--fixed-strings"] : []),
      ...(params.case_insensitive ? ["--ignore-case"] : []),
    ]
    const validatePattern = async () => {
      if (params.fixed_strings) return
      const result = await run(
        [...modeFlagArgs, "--regexp", params.pattern, "-"],
        (async function* () {
          return
        })(),
      )
      if (result.code === 0 || result.code === 1) return
      const detail = result.stderr.toString().trim()
      throw executionError(new Error(detail || `ripgrep pattern validation exited with code ${result.code}`))
    }

    const excludeRuntime = FileIgnore.shouldExcludeInternalRuntimePaths(
      searchPath,
      params.include ? [params.include] : undefined,
    )
    const runtimeGlobArgs = excludeRuntime
      ? FileIgnore.INTERNAL_RUNTIME_RIPGREP_GLOBS.flatMap((glob) => ["--glob", glob])
      : []

    const contextFlagArgs = contextLines > 0 ? ["--context", String(contextLines)] : []
    const baseArgEstimateList = [
      "--json",
      "--line-number",
      "--encoding=none",
      "--hidden",
      ...modeFlagArgs,
      ...contextFlagArgs,
      "--regexp",
      params.pattern,
      "--glob",
      "!**/.git/**",
      ...runtimeGlobArgs,
    ]
    const baseSearchArgChars =
      rgPath.length + baseArgEstimateList.reduce((total, value) => total + value.length + 3, 0)

    let searchTargets: string[][]
    let nativeTypeArgs: string[] = []
    let hasErrors = false
    let partialErrorDetail = ""
    if (searchStat.isFile()) {
      if (!matchesInclude(searchPath)) {
        await validatePattern()
        return noFiles(params.pattern)
      }
      searchTargets = [[searchPath]]
    } else if (includeFilter.nativeTypeGlobs) {
      // Ripgrep --type-add / -t filters strictly AFTER .gitignore/.ignore rules
      // without overriding repository ignores, avoiding two-phase enumeration and
      // multi-process CLI batching for basename globs like "*.ts" or "*.{ts,tsx}".
      nativeTypeArgs = [
        ...includeFilter.nativeTypeGlobs.flatMap((glob) => ["--type-add", `oc:${glob}`]),
        "-t",
        "oc",
      ]
      searchTargets = [[searchPath]]
    } else if (params.include) {
      const files = await run(["--files", "--null", "--hidden", "--glob", "!**/.git/**", ...runtimeGlobArgs, searchPath])
      let filePaths: string[]
      try {
        filePaths = Ripgrep.parseFileList(files.stdout)
      } catch (cause) {
        throw executionError(cause)
      }
      if (files.code === 2 && filePaths.length > 0) {
        hasErrors = true
        partialErrorDetail = files.stderr.toString().trim()
      } else if (files.code !== 0 && files.code !== 1) {
        const detail = files.stderr.toString().trim()
        throw executionError(new Error(detail || `ripgrep file enumeration exited with code ${files.code}`))
      }
      const candidates: string[] = []
      for (const filePath of filePaths) {
        ctx.abort.throwIfAborted()
        if (Date.now() >= deadlineAt) {
          throw executionError(new Error(`search_code exceeded its ${SEARCH_CODE_TIMEOUT_MS}ms deadline`))
        }
        if (matchesInclude(filePath)) candidates.push(filePath)
      }
      if (candidates.length === 0) {
        await validatePattern()
        if (hasErrors) {
          throw executionError(
            new Error(
              partialErrorDetail || "ripgrep file enumeration was incomplete and produced no included candidates",
            ),
          )
        }
        return noFiles(params.pattern)
      }
      searchTargets = batches(candidates, baseSearchArgChars)
    } else {
      searchTargets = [[searchPath]]
    }

    const searchArgs = [
      "--json",
      "--line-number",
      "--encoding=none",
      "--hidden",
      ...modeFlagArgs,
      ...contextFlagArgs,
      "--regexp",
      params.pattern,
      ...nativeTypeArgs,
      "--glob",
      "!**/.git/**",
      ...runtimeGlobArgs,
    ]
    const parsedRecords: Ripgrep.ParsedSearchRecord[] = []

    for (const targets of searchTargets) {
      const result = await run([...searchArgs, ...targets])
      const output = result.stdout.toString()
      const errorOutput = result.stderr.toString().trim()
      const exitCode = result.code

      // Exit codes: 0 = matches found, 1 = no matches, 2 = errors (but may still have matches)
      if (exitCode === 1) continue
      if (exitCode === 2 && !output.trim()) {
        throw executionError(new Error(errorOutput || "ripgrep exited with code 2"))
      }
      if (exitCode !== 0 && exitCode !== 2) {
        throw executionError(new Error(errorOutput || `ripgrep exited with code ${exitCode}`))
      }
      if (exitCode === 2) {
        hasErrors = true
        partialErrorDetail ||= errorOutput
      }

      try {
        parsedRecords.push(...Ripgrep.parseSearchRecords(output, { includeContext: contextLines > 0 }))
      } catch (cause) {
        throw executionError(cause)
      }
    }

    const records = parsedRecords.filter((rec) => rec.kind === "match")
    if (records.length === 0) {
      if (hasErrors) {
        throw executionError(new Error(partialErrorDetail || "ripgrep search was incomplete and produced no matches"))
      }
      return noFiles(params.pattern)
    }

    const uniqueMatchedPaths = [...new Set(records.map((record) => record.data.path.text))]
    const modTimeByPath = await statMtimesConcurrently(uniqueMatchedPaths, ctx.abort, deadlineAt)

    if (outputMode === "files_with_matches" || outputMode === "count") {
      const countsByFile = new Map<string, number>()
      for (const rec of records) {
        const filePath = rec.data.path.text
        if (!modTimeByPath.has(filePath)) continue
        const increment = Math.max(1, rec.data.submatches.length)
        countsByFile.set(filePath, (countsByFile.get(filePath) ?? 0) + increment)
      }
      const fileItems = [...countsByFile.entries()]
        .map(([filePath, count]) => ({ path: filePath, count, modTime: modTimeByPath.get(filePath) ?? 0 }))
        .sort((a, b) => b.modTime - a.modTime || a.path.localeCompare(b.path))
      if (fileItems.length === 0) {
        return noFiles(params.pattern)
      }
      const totalMatches = fileItems.reduce((sum, item) => sum + item.count, 0)
      const slicedFiles = fileItems.slice(offset, offset + limit)
      const hasMoreAfterPage = offset + slicedFiles.length < fileItems.length
      const truncated = hasMoreAfterPage

      const lines: string[] = [
        outputMode === "count"
          ? `Found ${totalMatches} matches across ${fileItems.length} files${
              truncated ? ` (showing files ${offset + 1}..${offset + slicedFiles.length})` : ""
            }`
          : `Found ${fileItems.length} matching files (${totalMatches} total matches)${
              truncated ? ` (showing ${offset + 1}..${offset + slicedFiles.length})` : ""
            }`,
      ]
      for (const item of slicedFiles) {
        const safePath = item.path.includes("data:") ? redactInlinePayloads(item.path) : item.path
        lines.push(outputMode === "count" ? `${safePath}: ${item.count}` : safePath)
      }
      if (truncated) {
        lines.push("")
        lines.push(
          `(Results truncated: showing ${offset + 1}..${offset + slicedFiles.length} of ${fileItems.length} files. Pass offset=${
            offset + slicedFiles.length
          } for the next page.)`,
        )
      }
      if (hasErrors) {
        lines.push("")
        lines.push("(Some paths were inaccessible and skipped)")
      }
      return {
        title: params.pattern,
        metadata: {
          matches: totalMatches,
          files: fileItems.length,
          offset,
          limit,
          outputMode,
          truncated,
        },
        output: lines.join("\n"),
        sources: slicedFiles.map((item) =>
          fileSource({
            path: item.path,
            provider: "opencorvus-search-code",
          }),
        ),
      }
    }

    // Build preliminary match entries sorted by mtime BEFORE running any bare-CR
    // line-offset scan, so we only scan the small subset of files actually displayed
    // in the requested `[offset, offset + limit)` page.
    const preliminary: Array<{
      record: Ripgrep.ParsedMatch
      path: string
      modTime: number
      rawLines: SearchCodeLine[]
    }> = []
    let totalMatches = 0
    for (const record of records) {
      ctx.abort.throwIfAborted()
      if (Date.now() >= deadlineAt) {
        throw executionError(new Error(`search_code exceeded its ${SEARCH_CODE_TIMEOUT_MS}ms deadline`))
      }
      const modTime = modTimeByPath.get(record.data.path.text)
      if (modTime === undefined) continue
      const rawLines = searchCodeLines(record, 0)
      totalMatches += rawLines.length
      preliminary.push({ record, path: record.data.path.text, modTime, rawLines })
    }

    if (totalMatches === 0) {
      if (hasErrors) {
        throw executionError(new Error(partialErrorDetail || "ripgrep search was incomplete and produced no matches"))
      }
      return noFiles(params.pattern)
    }

    preliminary.sort((a, b) => b.modTime - a.modTime)

    const pageEntries: Array<{ record: Ripgrep.ParsedMatch; path: string; modTime: number; spanIndex: number }> = []
    let seenCount = 0
    for (const entry of preliminary) {
      for (let spanIndex = 0; spanIndex < entry.rawLines.length; spanIndex++) {
        if (seenCount >= offset && pageEntries.length < limit) {
          pageEntries.push({ record: entry.record, path: entry.path, modTime: entry.modTime, spanIndex })
        }
        seenCount += 1
      }
    }

    const truncated = offset + pageEntries.length < totalMatches
    if (pageEntries.length === 0) {
      return {
        title: params.pattern,
        metadata: {
          matches: totalMatches,
          offset,
          limit,
          truncated: false,
        },
        output: `No matches at offset=${offset} (total matches: ${totalMatches})`,
      }
    }

    // Only scan displayed page files (with line_number > 1) for bare CR (`\r[^\n]`) line offsets.
    const displayedPrefixFiles = [
      ...new Set(pageEntries.filter((item) => item.record.data.line_number > 1).map((item) => item.path)),
    ]
    const prefixRecords: Ripgrep.ParsedMatch[] = []
    for (const targets of batches(displayedPrefixFiles, rgPath.length + 128)) {
      const result = await run(["--json", "--line-number", "--encoding=none", "--regexp", "\\r[^\\n]", ...targets])
      if (result.code === 1) continue
      if (result.code !== 0) {
        throw executionError(
          new Error(result.stderr.toString().trim() || `ripgrep line-boundary scan exited with code ${result.code}`),
        )
      }
      try {
        prefixRecords.push(...Ripgrep.parseSearchOutput(result.stdout.toString()))
      } catch (cause) {
        throw executionError(cause)
      }
    }
    const extraLines = searchCodeLineOffsets(prefixRecords)

    const contextByFileAndLine = new Map<string, Map<number, string>>()
    if (contextLines > 0) {
      const displayedSet = new Set(pageEntries.map((item) => item.path))
      for (const rec of parsedRecords) {
        if (rec.kind !== "context" || !displayedSet.has(rec.data.path.text)) continue
        const offsetCr = extraLines(rec.data.path.text, rec.data.line_number)
        const adjustedLine = rec.data.line_number + offsetCr
        let perFile = contextByFileAndLine.get(rec.data.path.text)
        if (!perFile) {
          perFile = new Map()
          contextByFileAndLine.set(rec.data.path.text, perFile)
        }
        perFile.set(adjustedLine, rec.data.lines.text.replace(/\r?\n$/, ""))
      }
    }

    const finalMatches: Array<SearchCodeLine & { path: string; modTime: number }> = pageEntries.map((item) => {
      const offsetCr = extraLines(item.path, item.record.data.line_number)
      const calibrated = searchCodeLines(item.record, offsetCr)[item.spanIndex]!
      return { ...calibrated, path: item.path, modTime: item.modTime }
    })

    const headerRange =
      offset === 0 ? `showing first ${finalMatches.length}` : `showing ${offset + 1}..${offset + finalMatches.length}`
    const outputLines: string[] = [`Found ${totalMatches} matches${truncated ? ` (${headerRange})` : ""}`]
    const presentedMatches = finalMatches.map((match) => ({
      ...match,
      snippet: clampLinePreview(match.lineText, match.matchOffset),
    }))

    let currentFile = ""
    const matchedLinesByFile = new Map<string, Set<number>>()
    if (contextLines > 0) {
      for (const m of presentedMatches) {
        let set = matchedLinesByFile.get(m.path)
        if (!set) {
          set = new Set()
          matchedLinesByFile.set(m.path, set)
        }
        for (let ln = m.lineNum; ln <= m.endLine; ln++) set.add(ln)
      }
    }
    const emittedContextLinesByFile = new Map<string, Set<number>>()

    for (const match of presentedMatches) {
      if (currentFile !== match.path) {
        if (currentFile !== "") {
          outputLines.push("")
        }
        currentFile = match.path
        const safePath = match.path.includes("data:") ? redactInlinePayloads(match.path) : match.path
        outputLines.push(`${safePath}:`)
      }
      const perFileCtx = contextLines > 0 ? contextByFileAndLine.get(match.path) : undefined
      let emittedCtx = emittedContextLinesByFile.get(match.path)
      if (!emittedCtx) {
        emittedCtx = new Set()
        emittedContextLinesByFile.set(match.path, emittedCtx)
      }
      const matchedSet = matchedLinesByFile.get(match.path)

      if (perFileCtx) {
        for (let ln = match.lineNum - contextLines; ln < match.lineNum; ln++) {
          if (ln < 1 || emittedCtx.has(ln) || matchedSet?.has(ln)) continue
          const ctxText = perFileCtx.get(ln)
          if (ctxText !== undefined) {
            emittedCtx.add(ln)
            outputLines.push(`    Line ${ln}: ${clampLinePreview(ctxText)}`)
          }
        }
      }

      const location = match.endLine === match.lineNum ? `Line ${match.lineNum}` : `Lines ${match.lineNum}-${match.endLine}`
      outputLines.push(`  ${location}: ${match.snippet}`)

      if (perFileCtx) {
        for (let ln = match.endLine + 1; ln <= match.endLine + contextLines; ln++) {
          if (emittedCtx.has(ln) || matchedSet?.has(ln)) continue
          const ctxText = perFileCtx.get(ln)
          if (ctxText !== undefined) {
            emittedCtx.add(ln)
            outputLines.push(`    Line ${ln}: ${clampLinePreview(ctxText)}`)
          }
        }
      }
    }

    if (truncated) {
      outputLines.push("")
      outputLines.push(
        `(Results truncated: showing ${finalMatches.length} of ${totalMatches} matches (${
          totalMatches - (offset + finalMatches.length)
        } remaining). Pass offset=${offset + finalMatches.length} for the next page, or narrow \`path\`/\`pattern\`.)`,
      )
    }

    if (hasErrors) {
      outputLines.push("")
      outputLines.push("(Some paths were inaccessible and skipped)")
    }

    return {
      title: params.pattern,
      metadata: {
        matches: totalMatches,
        ...(offset > 0 ? { offset } : {}),
        truncated,
      },
      output: outputLines.join("\n"),
      sources: presentedMatches.map((match) =>
        fileSource({
          path: match.path,
          range: {
            startLine: match.lineNum,
            endLine: match.endLine,
            ...(match.startColumn === undefined ? {} : { startColumn: match.startColumn }),
          },
          snippet: match.snippet,
          provider: "opencorvus-search-code",
        }),
      ),
    }
  },
})
