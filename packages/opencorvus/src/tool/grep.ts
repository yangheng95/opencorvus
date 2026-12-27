import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { Tool } from "./tool"
import { searchPage } from "./search-page"
import { Filesystem } from "../util/filesystem"
import { Ripgrep, SEARCH_CODE_MAX_OUTPUT_BYTES, SEARCH_CODE_TIMEOUT_MS } from "../file/ripgrep"
import { FileIgnore } from "../file/ignore"
import { Process } from "../util/process"
import { fileSource } from "./source"
import { clampLinePreview, projectSearchPage, searchCodeLines, type SearchCodeEntry } from "./search-code-lines"

import DESCRIPTION from "./grep.txt"
import { Instance } from "../project/instance"
import path from "path"
import fs from "node:fs/promises"
import { assertExternalDirectory } from "./external-directory"
import { redactInlinePayloads } from "../util/inline-base64"

const DEFAULT_SEARCH_LIMIT = 100
const MAX_SEARCH_LIMIT = 500
const MAX_CONTEXT_LINES = 20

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

function parseIncludeFilter(include: string | undefined) {
  try {
    return include ? FileIgnore.searchFilter([include]) : undefined
  } catch (cause) {
    throw executionError(cause)
  }
}

function normalizeBareCrBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength)
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i]!
    copy[i] = b === 13 && bytes[i + 1] !== 10 ? 10 : b
  }
  return copy
}

function noFiles(pattern: string) {
  return {
    title: pattern,
    metadata: { matches: 0, hasMore: false },
    output: "No files found",
  }
}

export const SearchCodeTool = Tool.define("search_code", {
  description: DESCRIPTION,
  parameters: z.object({
    pattern: z
      .string()
      .min(1, "pattern is required")
      .describe(
        'Required regex (or literal when fixed_strings=true) pattern to search for in file contents. This field is named "pattern"; do not use "query".',
      ),
    path: z.string().optional().describe("The file or directory to search. Defaults to the current working directory."),
    include: z.string().optional().describe('File pattern to include in the search (e.g. "*.js", "*.{ts,tsx}")'),
    fixed_strings: z.boolean().optional().describe("Treat `pattern` as a literal string instead of a regex (`-F`)"),
    case_insensitive: z.boolean().optional().describe("Perform case-insensitive matching (`-i`)"),
    context_lines: numericInput(z.number().int().min(0).max(MAX_CONTEXT_LINES))
      .optional()
      .describe(`Surrounding context lines before and after each match (0..${MAX_CONTEXT_LINES})`),
    output_mode: z
      .enum(["content", "files_with_matches", "count"])
      .optional()
      .describe('Result format: "content" (default matching lines), "files_with_matches", or "count"'),
    limit: numericInput(z.number().int().min(1).max(MAX_SEARCH_LIMIT))
      .optional()
      .describe(`Maximum items to return per page (default ${DEFAULT_SEARCH_LIMIT}, max ${MAX_SEARCH_LIMIT})`),
    offset: numericInput(z.number().int().min(0))
      .optional()
      .describe("0-based item offset for pagination (default 0)"),
  }).strict(),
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
    const rgPath = await Ripgrep.filepath(executionAuthority.kind === "task" ? "task" : "host")
    const deadlineAt = Date.now() + SEARCH_CODE_TIMEOUT_MS
    const check = () => {
      ctx.abort.throwIfAborted()
      if (Date.now() >= deadlineAt) {
        throw executionError(new Error(`search_code exceeded its ${SEARCH_CODE_TIMEOUT_MS}ms deadline`))
      }
    }
    const includeFilter = parseIncludeFilter(params.include)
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
      "--crlf",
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
    const searchArgs = [
      ...(outputMode === "content" ? ["--json", "--line-number"] : ["--count-matches", "--with-filename", "--null"]),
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
      rgPath.length + searchArgs.reduce((total, value) => total + value.length + 3, 0)

    let searchTargets: string[][]
    let nativeTypeArgs: string[] = []
    let hasErrors = false
    let partialErrorDetail = ""
    if (searchStat.isFile()) {
      if (includeFilter && !includeFilter.match(path.basename(searchPath))) {
        await validatePattern()
        return noFiles(params.pattern)
      }
      searchTargets = [[searchPath]]
    } else if (includeFilter?.typeArgs) {
      nativeTypeArgs = includeFilter.typeArgs
      searchTargets = [[searchPath]]
    } else if (includeFilter) {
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
        check()
        if (includeFilter.match(path.relative(searchPath, filePath))) candidates.push(filePath)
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
      searchTargets = Ripgrep.batches(candidates, baseSearchArgChars)
    } else {
      searchTargets = [[searchPath]]
    }

    const recordsByFile = new Map<string, Ripgrep.ParsedSearchRecord[]>()
    const countsByFile = new Map<string, number>()

    for (const targets of searchTargets) {
      const result = await run([...searchArgs, ...nativeTypeArgs, ...targets])
      const errorOutput = result.stderr.toString().trim()
      const exitCode = result.code

      // Exit codes: 0 = matches found, 1 = no matches, 2 = errors (but may still have matches)
      if (exitCode === 1) continue
      if (exitCode === 2 && !result.stdout.toString().trim()) {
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
        if (outputMode === "content") {
          for (const record of Ripgrep.parseSearchRecords(result.stdout.toString(), { includeContext: contextLines > 0 })) {
            const file = record.data.path.text
            const existing = recordsByFile.get(file)
            if (existing) existing.push(record)
            else recordsByFile.set(file, [record])
          }
        } else {
          for (const item of Ripgrep.parseMatchCounts(result.stdout)) {
            countsByFile.set(item.path, (countsByFile.get(item.path) ?? 0) + item.count)
          }
        }
      } catch (cause) {
        throw executionError(cause)
      }
    }

    // Ripgrep's --crlf handles LF and CRLF line boundaries natively, but standalone CR (\r not followed by \n)
    // is still treated as an ordinary byte. Scan only for files containing bare CR and re-evaluate them through
    // the exact same ripgrep engine over 1-to-1 bare-CR-normalized bytes so anchors and counts agree across LF/CRLF/CR.
    const bareCrFiles = new Set<string>()
    const bareCrScanArgs = [
      "--files-with-matches",
      "--null",
      "--crlf",
      "--encoding=none",
      "--hidden",
      "--regexp",
      "\\r",
      "--glob",
      "!**/.git/**",
      ...runtimeGlobArgs,
    ]
    for (const targets of searchTargets) {
      check()
      const bareResult = await run([...bareCrScanArgs, ...nativeTypeArgs, ...targets])
      if (bareResult.code === 1) continue
      if (bareResult.code !== 0 && bareResult.code !== 2) continue
      if (!bareResult.stdout.byteLength) continue
      try {
        for (const filePath of Ripgrep.parseFileList(bareResult.stdout)) {
          bareCrFiles.add(filePath)
        }
      } catch {
        continue
      }
    }

    for (const filePath of bareCrFiles) {
      check()
      const stat = await fs.stat(filePath).catch(() => undefined)
      if (!stat || !stat.isFile() || stat.size > SEARCH_CODE_MAX_OUTPUT_BYTES) continue
      const rawBytes = await fs.readFile(filePath).catch(() => undefined)
      if (!rawBytes) continue
      const normalized = normalizeBareCrBytes(rawBytes)
      const streamInput = async function* () {
        yield normalized
      }
      if (outputMode === "content") {
        const stdinResult = await run(
          [
            "--json",
            "--line-number",
            "--with-filename",
            "--encoding=none",
            ...modeFlagArgs,
            ...contextFlagArgs,
            "--regexp",
            params.pattern,
            "-",
          ],
          streamInput(),
        )
        if (stdinResult.code === 1) {
          recordsByFile.delete(filePath)
          continue
        }
        if (stdinResult.code !== 0 && stdinResult.code !== 2) {
          throw executionError(
            new Error(stdinResult.stderr.toString().trim() || `ripgrep exited with code ${stdinResult.code}`),
          )
        }
        const parsed = Ripgrep.parseSearchRecords(stdinResult.stdout.toString(), { includeContext: contextLines > 0 })
        for (const record of parsed) {
          record.data.path.text = filePath
        }
        if (parsed.length > 0) recordsByFile.set(filePath, parsed)
        else recordsByFile.delete(filePath)
      } else {
        const stdinResult = await run(
          ["--count-matches", "--encoding=none", ...modeFlagArgs, "--regexp", params.pattern, "-"],
          streamInput(),
        )
        if (stdinResult.code === 1) {
          countsByFile.delete(filePath)
          continue
        }
        if (stdinResult.code !== 0 && stdinResult.code !== 2) {
          throw executionError(
            new Error(stdinResult.stderr.toString().trim() || `ripgrep exited with code ${stdinResult.code}`),
          )
        }
        const count = Number(stdinResult.stdout.toString().trim())
        if (Number.isSafeInteger(count) && count > 0) countsByFile.set(filePath, count)
        else countsByFile.delete(filePath)
      }
    }

    const paths = outputMode === "content" ? recordsByFile.keys() : countsByFile.keys()
    const files = await Ripgrep.filesByModificationTime([...paths], check)
    const incomplete = files.filter(file => file.mtime === undefined).length
    if (!files.length) {
      if (hasErrors) {
        throw executionError(new Error(partialErrorDetail || "ripgrep search was incomplete and produced no matches"))
      }
      return noFiles(params.pattern)
    }

    const skipped = (hasErrors ? "\n\n(Some paths were inaccessible and skipped)" : "") +
      (incomplete ? `\n\n(Modification time unavailable for ${incomplete} matching files. Sorted with timestamp 0.)` : "")
    if (outputMode !== "content") {
      const totalMatches = files.reduce((sum, file) => sum + countsByFile.get(file.path)!, 0)
      const slicedFiles = files.slice(offset, offset + limit)
      const { hasMore, notice } = searchPage("files", offset, slicedFiles.length, files.length)
      const summary = outputMode === "count"
        ? `Found ${totalMatches} matches across ${files.length} files`
        : `Found ${files.length} matching files (${totalMatches} total matches)`
      const lines = notice ? [notice, `Total matches: ${totalMatches}`] : [summary]
      for (const item of slicedFiles) {
        const safePath = item.path.includes("data:") ? redactInlinePayloads(item.path) : item.path
        lines.push(outputMode === "count" ? `${safePath}: ${countsByFile.get(item.path)}` : safePath)
      }
      return {
        title: params.pattern,
        metadata: {
          matches: totalMatches,
          files: files.length,
          offset,
          limit,
          outputMode,
          hasMore,
        },
        output: lines.join("\n") + skipped,
        sources: slicedFiles.map((item) =>
          fileSource({
            path: item.path,
            provider: "opencorvus-search-code",
          }),
        ),
      }
    }

    // Project each record once. Prefix calibration changes only the line
    // numbers, so keep just the requested spans and their original LF row.
    const pageEntries: SearchCodeEntry[] = []
    let totalMatches = 0
    for (const { path } of files) {
      for (const record of recordsByFile.get(path)!) {
        check()
        if (record.kind === "context") continue
        const lines = searchCodeLines(record)
        const start = Math.max(0, offset - totalMatches)
        const end = Math.min(lines.length, start + limit - pageEntries.length)
        for (let i = start; i < end; i++) {
          pageEntries.push({ record, line: lines[i]! })
        }
        totalMatches += lines.length
      }
    }

    const { hasMore, notice } = searchPage("matches", offset, pageEntries.length, totalMatches)
    if (!pageEntries.length) {
      return {
        title: params.pattern,
        metadata: { matches: totalMatches, offset, limit, hasMore },
        output: notice + skipped,
      }
    }

    const readPrefixes = Ripgrep.prefixReader(rgPath, async args => {
      const result = await run(["--json", "--line-number", "--encoding=none", ...args])
      if (result.code === 1) return []
      if (result.code !== 0) {
        throw executionError(
          new Error(result.stderr.toString().trim() || `ripgrep line-boundary scan exited with code ${result.code}`),
        )
      }
      try {
        return Ripgrep.parseSearchOutput(result.stdout.toString())
      } catch (cause) {
        throw executionError(cause)
      }
    })
    const readNonNormalizedPrefixes = (targetPaths: string[]) => {
      const remaining = targetPaths.filter((p) => !bareCrFiles.has(p))
      return remaining.length ? readPrefixes(remaining) : Promise.resolve([])
    }
    const displayed = new Set(pageEntries.map(entry => entry.record.data.path.text))
    const records = [...displayed].flatMap(path => recordsByFile.get(path)!)
    const { matches: presentedMatches, extraLines } = await projectSearchPage(
      pageEntries,
      records,
      readNonNormalizedPrefixes,
    )
    check()
    const outputLines = [notice || `Found ${totalMatches} matches`]

    // Reserve only visible lines. Overlapping context windows share their
    // position and cannot replace an adjacent match or split a matched span.
    const pages = new Map<string, Map<number, string | undefined>>()
    for (const [index, match] of presentedMatches.entries()) {
      let rows = pages.get(match.path)
      if (!rows) {
        rows = new Map()
        pages.set(match.path, rows)
      }
      const prev = presentedMatches[index - 1]
      const next = presentedMatches[index + 1]
      const start = Math.max(match.lineNum - contextLines, prev?.path === match.path ? prev.endLine + 1 : 1)
      const end = Math.min(match.endLine + contextLines, next?.path === match.path ? next.lineNum - 1 : Infinity)
      for (let n = start; n < match.lineNum; n++) rows.set(n, undefined)
      const location = match.endLine === match.lineNum ? `Line ${match.lineNum}` : `Lines ${match.lineNum}-${match.endLine}`
      rows.set(match.lineNum, `  ${location}: ${match.snippet}`)
      for (let n = match.endLine + 1; n <= end; n++) rows.set(n, undefined)
    }

    for (const { data } of contextLines ? records : []) {
      const rows = pages.get(data.path.text)
      if (!rows) continue
      const start = data.line_number + extraLines(data.path.text, data.line_number)
      const lines = data.lines.text.replace(/\r?\n$|\r$/, "").split(/\r\n|\r|\n/)
      for (const [i, text] of lines.entries()) {
        const n = start + i
        if (rows.has(n) && rows.get(n) === undefined) rows.set(n, `    Line ${n}: ${clampLinePreview(text)}`)
      }
    }

    for (const [file, rows] of pages) {
      if (outputLines.length > 1) outputLines.push("")
      const safePath = file.includes("data:") ? redactInlinePayloads(file) : file
      outputLines.push(`${safePath}:`)
      for (const row of rows.values()) if (row !== undefined) outputLines.push(row)
    }

    return {
      title: params.pattern,
      metadata: {
        matches: totalMatches,
        ...(offset > 0 ? { offset } : {}),
        hasMore,
      },
      output: outputLines.join("\n") + skipped,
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
