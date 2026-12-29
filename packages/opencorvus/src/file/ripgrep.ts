import z from "zod"
import crypto from "node:crypto"
import path from "node:path"
import fs from "node:fs/promises"
import type { Readable } from "node:stream"
import { buffer as readStreamBuffer } from "node:stream/consumers"
import { lazy } from "@opencorvus-ai/util/lazy"
import { NamedError } from "@opencorvus-ai/util/error"
import { Filesystem } from "../util/filesystem"
import { PhysicalOperationScope } from "../util/physical-operation-scope"
import { resolveRipgrepRuntime } from "@/runtime/ripgrep"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { activeExecutionCapsuleRuntimeFact } from "@/execution-capsule/runtime"
import { toProjectWirePath } from "../project/vcs-porcelain"
import { FileIgnore } from "./ignore"

export const SEARCH_CODE_TIMEOUT_MS = 30_000
export const SEARCH_CODE_MAX_OUTPUT_BYTES = 2 * 1024 * 1024

export namespace Ripgrep {
  export const InvalidQueryError = NamedError.create(
    "RipgrepInvalidQueryError",
    z.object({
      kind: z.enum(["regex", "glob"]),
      message: z.string(),
    }),
  )

  const Stats = z.object({
    elapsed: z.object({
      secs: z.number(),
      nanos: z.number(),
      human: z.string(),
    }),
    searches: z.number(),
    searches_with_match: z.number(),
    bytes_searched: z.number(),
    bytes_printed: z.number(),
    matched_lines: z.number(),
    matches: z.number().int().nonnegative(),
  })

  const Begin = z.object({
    type: z.literal("begin"),
    data: z.object({
      path: z.object({
        text: z.string(),
      }),
    }),
  })

  export const Match = z.object({
    type: z.literal("match"),
    data: z.object({
      path: z.object({
        text: z.string(),
      }),
      lines: z.object({
        text: z.string(),
      }),
      line_number: z.number(),
      absolute_offset: z.number(),
      submatches: z.array(
        z.object({
          match: z.object({
            text: z.string(),
          }),
          start: z.number(),
          end: z.number(),
        }),
      ),
    }),
  })

  const End = z.object({
    type: z.literal("end"),
    data: z.object({
      path: z.object({
        text: z.string(),
      }),
      binary_offset: z.number().nullable(),
      stats: Stats,
    }),
  })

  const Summary = z.object({
    type: z.literal("summary"),
    data: z.object({
      elapsed_total: z.object({
        human: z.string(),
        nanos: z.number(),
        secs: z.number(),
      }),
      stats: Stats,
    }),
  })

  export type Result = Begin | Match | End | Summary
  export type Match = z.infer<typeof Match>
  export type Begin = z.infer<typeof Begin>
  export type End = z.infer<typeof End>
  export type Summary = z.infer<typeof Summary>
  const EncodedText = z.union([z.object({ text: z.string() }), z.object({ bytes: z.base64() })])
  const WireMatch = Match.extend({
    data: Match.shape.data.extend({
      path: EncodedText,
      lines: EncodedText,
      submatches: z.array(Match.shape.data.shape.submatches.element.extend({ match: EncodedText, replacement: EncodedText.optional() })),
    }),
  })
  const WireResult = z.union([
    Begin.extend({ data: Begin.shape.data.extend({ path: EncodedText.nullable() }) }),
    WireMatch,
    WireMatch.extend({ type: z.literal("context") }),
    End.extend({ data: End.shape.data.extend({ path: EncodedText.nullable() }) }),
    Summary,
  ])
  const pathDecoder = () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  function decodedText(value: z.infer<typeof EncodedText>, filePath = false): { text: string } {
    if ("text" in value) return value
    const bytes = Buffer.from(value.bytes, "base64")
    // Application file identities are Unicode strings. A lossy path decode
    // could address another file; content keeps the existing UTF-8 display.
    return { text: filePath ? pathDecoder().decode(bytes) : bytes.toString("utf8") }
  }

  // Byte offsets belong to the original line, including byte-encoded content
  // whose displayed UTF-8 text contains replacement characters.
  export type ParsedMatch = {
    data: Omit<Match["data"], "submatches"> & {
      submatches: (Match["data"]["submatches"][number] & { replacement?: string })[]
    }
    lineBytes: Buffer
  }
  export type ParsedSearchRecord = ParsedMatch & { kind: "match" | "context" }

  function parseSearchRecord(result: z.infer<typeof WireResult>, includeContext = false): ParsedSearchRecord | undefined {
    if (result.type !== "match" && !(includeContext && result.type === "context")) return
    const lineBytes = "text" in result.data.lines
      ? Buffer.from(result.data.lines.text, "utf8")
      : Buffer.from(result.data.lines.bytes, "base64")
    return {
      kind: result.type,
      data: {
        ...result.data,
        path: decodedText(result.data.path, true),
        lines: { text: lineBytes.toString("utf8") },
        submatches: result.data.submatches.map(({ replacement, ...match }) => ({
          ...match, match: decodedText(match.match),
          ...(replacement && { replacement: decodedText(replacement, true).text }),
        })),
      },
      lineBytes,
    }
  }

  export function parseSearchRecords(output: string, options?: { includeContext?: boolean }) {
    const records: ParsedSearchRecord[] = []
    let matches: number | undefined
    for (const line of output.split(/\r?\n/)) {
      if (!line) continue
      const result = WireResult.parse(JSON.parse(line))
      if (result.type === "summary") {
        matches = result.data.stats.matches
        continue
      }
      const record = parseSearchRecord(result, options?.includeContext)
      if (record) records.push(record)
    }
    return { records, matches }
  }

  export function parseSearchOutput(output: string): ParsedMatch[] {
    return parseSearchRecords(output).records.map(({ data, lineBytes }) => ({ data, lineBytes }))
  }

  export function parseFileList(output: Uint8Array): string[] {
    const text = pathDecoder().decode(output)
    if (text && !text.endsWith("\0")) throw new Error("ripgrep file list ended without a NUL terminator")
    return text.split("\0").filter(Boolean)
  }

  // --count-matches --with-filename --null emits path NUL count LF.
  // A path may itself contain newlines, colons and trailing whitespace.
  export function* parseMatchCounts(output: Uint8Array) {
    const text = pathDecoder().decode(output)
    let start = 0
    while (start < text.length) {
      const separator = text.indexOf("\0", start)
      if (separator <= start) throw new Error("ripgrep match count requires a NUL-terminated path")
      const end = text.indexOf("\n", separator + 1)
      if (end < 0) throw new Error("ripgrep match count ended without a line terminator")
      const digits = text.slice(separator + 1, end)
      const count = Number(digits)
      if (!/^[0-9]+\r?$/.test(digits) || !Number.isSafeInteger(count) || count < 1) {
        throw new Error("ripgrep returned an invalid match count")
      }
      yield { path: text.slice(start, separator), count }
      start = end + 1
    }
  }
  const state = lazy(async () => {
    const runtime = await resolveRipgrepRuntime()
    return { filepath: runtime.filepath }
  })

  function ripgrepFailure(action: string, code: number, stderr: Buffer) {
    const detail = stderr.toString().trim()
    return `ripgrep ${action} failed with code ${code}` + (detail ? `: ${detail}` : "")
  }

  export async function filepath(owner: "host" | "task" = "host") {
    const taskPath = owner === "task" ? (await activeExecutionCapsuleRuntimeFact())?.ripgrepPath : undefined
    return taskPath ?? (await state()).filepath
  }

  const STAT_CONCURRENCY = 32

  /** A page needs the same order even when ripgrep workers finish in a different order. */
  export async function filesByModificationTime(paths: readonly string[], check: () => void) {
    const files: { path: string; mtime: number | undefined }[] = []
    check()
    for (let i = 0; i < paths.length; i += STAT_CONCURRENCY) {
      const batch = await Promise.all(paths.slice(i, i + STAT_CONCURRENCY).map(async path => {
        const stat = await fs.stat(path).catch(() => undefined)
        return { path, mtime: stat?.mtime.getTime() }
      }))
      check()
      files.push(...batch)
    }
    return files.sort((a, b) =>
      (b.mtime ?? 0) - (a.mtime ?? 0) || a.path.localeCompare(b.path) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  type FilesInput = {
    cwd: string
    glob?: string[]
    hidden?: boolean
    follow?: boolean
    maxDepth?: number
    signal?: AbortSignal
  }

  type SearchBudget = { executable: string; deadlineAt: number; remaining: number; controller: AbortController }
  type FilesRequest = FilesInput & ({ owner: "host" } | { owner: "task"; taskID: string; budget?: SearchBudget })

  export function filesForHost(input: FilesInput) {
    return files({ ...input, owner: "host" })
  }

  export function filesForTask(input: FilesInput & { taskID: string }) {
    return files({ ...input, owner: "task" })
  }

  async function* files(input: FilesRequest) {
    input.signal?.throwIfAborted()
    if (input.maxDepth !== undefined && (!Number.isInteger(input.maxDepth) || input.maxDepth < 0)) {
      throw new RangeError(`Ripgrep maxDepth must be a non-negative integer, got ${input.maxDepth}`)
    }

    // Callers stop after a bounded prefix. Sort each directory during the
    // walk so worker scheduling cannot change which files enter that prefix.
    const args = ["--files", "--null", "--sort=path"]
    if (input.follow) args.push("--follow")
    if (input.hidden !== false) args.push("--hidden")
    if (input.maxDepth !== undefined) args.push(`--max-depth=${input.maxDepth}`)
    const ambient = FileIgnore.shouldExcludeInternalRuntimePaths(input.cwd, input.glob)
    const rawPatterns = input.glob ?? []
    for (const glob of rawPatterns) {
      if (glob.includes("\0")) {
        throw new InvalidQueryError({ kind: "glob", message: "Search glob must not contain null bytes" })
      }
      if (hasUnclosedGlobBracket(glob)) {
        throw new InvalidQueryError({ kind: "glob", message: `Error parsing glob '${glob}': unclosed character class` })
      }
    }
    const patterns = rawPatterns.map((pattern) => pattern.replaceAll("\\", "/"))
    // Trailing exclusions can prune entire directories during the walk.
    const split = ambient ? patterns.findLastIndex(pattern => !pattern.startsWith("!")) + 1 : 0
    let filter: ReturnType<typeof FileIgnore.searchFilter> | undefined
    if (split > 0) {
      try {
        filter = FileIgnore.searchFilter(patterns.slice(0, split))
      } catch (error) {
        throw new InvalidQueryError({
          kind: "glob",
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    if (filter?.typeArgs) args.push(...filter.typeArgs)
    for (const pattern of patterns.slice(split)) args.push(`--glob=${pattern}`)
    args.push("--glob=!.git/*", "--glob=!**/.git/**")
    if (ambient) for (const exclude of FileIgnore.INTERNAL_RUNTIME_RIPGREP_GLOBS) args.push(`--glob=${exclude}`)

    for await (const name of frames(input, args, "files")) {
      if (!filter || filter.typeArgs || filter.match(name)) yield toProjectWirePath(name)
    }
  }

  async function* frames(input: FilesRequest, args: string[], action: "files" | "search" | "raw", source?: string) {
    input.signal?.throwIfAborted()
    const budget = input.owner === "task" ? input.budget : undefined
    const executable = budget?.executable ?? await filepath(input.owner)
    await Filesystem.assertExistingDirectory(input.cwd)
    const physical = PhysicalOperationScope.current()
    const signals = input.signal ? [input.signal] : []
    if (physical) signals.push(physical.signal)
    const signal = signals.length ? AbortSignal.any(signals) : undefined
    signal?.throwIfAborted()
    const separator = action === "files" ? "\0" : "\n"
    const owner = budget ? "codebase-search" : `ripgrep-${action === "raw" ? "search" : action}`
    const options = { executable, args, owner, signal, deadlineAt: budget?.deadlineAt, stdin: source === undefined ? "ignore" as const : "pipe" as const }
    const proc = input.owner === "task"
      ? await ProcessSupervisor.spawnTaskCommand({ taskID: input.taskID, cwd: input.cwd }, options)
      : await ProcessSupervisor.spawnHostCommand({ ...options, cwd: input.cwd })
    physical?.own(proc.settled, () => proc.terminate())
    const abort = () => void proc.terminate().catch(() => undefined)
    signal?.addEventListener("abort", abort, { once: true })

    // Charge both pipes against the same raw byte limit, before decoding.
    let draining = false
    async function* chunks(stream: NodeJS.ReadableStream) {
      for await (const chunk of (stream as Readable).iterator({ destroyOnReturn: false })) {
        if (draining || signal?.aborted) continue
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk
        if (budget && (budget.remaining -= bytes.byteLength) < 0) {
          budget.controller.abort(new Error(`Process output exceeded ${SEARCH_CODE_MAX_OUTPUT_BYTES} bytes`))
          continue
        }
        if (bytes.byteLength) physical?.activity()
        yield bytes
      }
    }

    const stdout = proc.stdout && chunks(proc.stdout)
    const stderr = proc.stderr && readStreamBuffer(chunks(proc.stderr))
    void stderr?.catch(() => undefined)
    let buffer = ""
    const decoder = pathDecoder()
    let sawOutput = false
    let completed = false
    try {
      signal?.throwIfAborted()
      if (!stdout || !stderr) throw new Error("Process output not available")
      let inputError: Error | undefined
      if (source !== undefined) {
        if (!proc.stdin) throw new Error("ripgrep input not available")
        proc.stdin.on("error", (error) => { inputError = error })
        proc.stdin.end(Buffer.from(source))
      }
      // Keep ownership of the same iterator for draining on early return.
      while (true) {
        const { value: chunk, done } = await stdout.next()
        if (done) break
        signal?.throwIfAborted()
        const decoded = decoder.decode(chunk, { stream: true })
        if (action === "raw") {
          if (decoded) {
            sawOutput = true
            yield decoded
            signal?.throwIfAborted()
          }
          continue
        }
        buffer += decoded
        const lines = buffer.split(separator)
        buffer = lines.pop() || ""

        for (const line of lines) {
          if (line) {
            sawOutput = true
            yield line
            signal?.throwIfAborted()
          }
        }
      }

      signal?.throwIfAborted()
      const tail = decoder.decode()
      if (action === "raw") {
        if (tail) {
          sawOutput = true
          yield tail
        }
      } else {
        buffer += tail
        if (buffer) {
          if (action === "files") throw new Error("ripgrep file list ended without a NUL terminator")
          yield buffer
        }
      }
      const [code, stderrBuffer] = await Promise.all([proc.exited, stderr, proc.outputSettled])
      signal?.throwIfAborted()
      // A search with no matches still emits a JSON summary.
      const stderrText = stderrBuffer.toString().trim()
      const empty = code === 1 && (action === "search" || !sawOutput) && !stderrText
      if (code !== 0 && !empty) {
        const message = ripgrepFailure(action === "raw" ? "search" : action, code, stderrBuffer)
        if (code === 2 && stderrText) {
          const kind = /error parsing glob/i.test(stderrText)
            ? "glob"
            : /regex parse error|compiled regex(?:es)? exceeds? size limit|regex(?:es)? exceeds? size limit|the literal .* is not allowed|null byte/i.test(stderrText)
              ? "regex"
              : undefined
          if (kind) {
            const error = new InvalidQueryError({ kind, message })
            // Command consumers expose the native diagnostic verbatim.
            error.message = message
            throw error
          }
        }
        throw new ExitError(code, message)
      }
      if (inputError) throw inputError
      completed = true
    } catch (error) {
      signal?.throwIfAborted()
      throw error
    } finally {
      signal?.removeEventListener("abort", abort)
      if (!completed) {
        // Once draining, chunks discards all bytes through EOF without yielding.
        draining = true
        const drained = Promise.allSettled([stdout?.next(), stderr, proc.settled])
        await ProcessSupervisor.terminateAndWaitForExit(proc, `ripgrep ${action}`)
        await drained
      } else {
        await proc.dispose()
      }
    }
  }

  async function* search(input: FilesRequest, args: string[], source?: string) {
    for await (const line of frames(input, ["--json", "--line-number", ...args], "search", source)) {
      const record = parseSearchRecord(WireResult.parse(JSON.parse(line)))
      if (!record) continue
      record.data.path.text = toProjectWirePath(record.data.path.text)
      yield record
    }
  }

  class ExitError extends Error {
    constructor(
      readonly code: number,
      message: string,
    ) {
      super(message)
      this.name = "RipgrepExitError"
    }
  }

  export function batches(paths: string[], baseArgumentCharacters: number) {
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

  export function prefixReader(executable: string, read: (args: string[]) => Promise<ParsedMatch[]>) {
    return async (paths: string[]) => {
      const records: ParsedMatch[] = []
      for (const targets of batches(paths, executable.length + 128)) {
        records.push(...await read(["--regexp", "\\r[^\\n]", ...targets]))
      }
      return records
    }
  }

  export async function searchForTask(input: { taskID: string; cwd: string; target: string; pattern: string; signal?: AbortSignal }) {
    input.signal?.throwIfAborted()
    const executable = await filepath("task")
    const controller = new AbortController()
    const deadlineAt = Date.now() + SEARCH_CODE_TIMEOUT_MS
    const budget = { executable, deadlineAt, remaining: SEARCH_CODE_MAX_OUTPUT_BYTES, controller }
    const signals = [controller.signal, AbortSignal.timeout(SEARCH_CODE_TIMEOUT_MS)]
    if (input.signal) signals.push(input.signal)
    const request = { ...input, owner: "task" as const, signal: AbortSignal.any(signals), budget }
    return {
      matches: search(request, [
        "--sort=path", "--glob=!node_modules", "--glob=!.git", "--", input.pattern, input.target,
      ]),
      readPrefixes: prefixReader(executable, args => Array.fromAsync(search(request, args))),
    }
  }

  const MAX_BATCH_ARGUMENT_CHARACTERS = 12_000

  type HostQuery = {
    cwd: string
    pattern: string
    path?: string
    glob?: string[]
    limit?: number
    follow?: boolean
    caseSensitive?: boolean
    fixedStrings?: boolean
    wholeWord?: boolean
    signal?: AbortSignal
  }

  function validateHostQuery(input: Pick<HostQuery, "pattern" | "glob">, replacement?: string) {
    if (input.pattern.includes("\0")) {
      throw new InvalidQueryError({ kind: "regex", message: "Search pattern must not contain null bytes" })
    }
    if (input.pattern.includes("\n") || input.pattern.includes("\r")) {
      throw new InvalidQueryError({ kind: "regex", message: "Single-line search pattern must not contain line breaks" })
    }
    for (const glob of input.glob ?? []) {
      if (glob.includes("\0")) {
        throw new InvalidQueryError({ kind: "glob", message: "Search glob must not contain null bytes" })
      }
      if (hasUnclosedGlobBracket(glob)) {
        throw new InvalidQueryError({ kind: "glob", message: `Error parsing glob '${glob}': unclosed character class` })
      }
    }
    if (replacement !== undefined && replacement.includes("\0")) {
      throw new InvalidQueryError({ kind: "regex", message: "Replacement text must not contain null bytes" })
    }
  }

  function hasUnclosedGlobBracket(glob: string): boolean {
    let escaped = false
    let inBracket = false
    for (let i = 0; i < glob.length; i += 1) {
      const ch = glob[i]!
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === "\\") {
        escaped = true
        continue
      }
      if (ch === "[" && !inBracket) {
        inBracket = true
        continue
      }
      if (ch === "]" && inBracket) {
        inBracket = false
      }
    }
    return inBracket
  }

  function hostBaseArgs(input: HostQuery) {
    validateHostQuery(input)
    const args = ["--no-config", "--hidden", "--glob=!.git/*", "--crlf"]
    if (input.follow) args.push("--follow")
    if (input.caseSensitive === false) args.push("--ignore-case")
    if (input.fixedStrings === true) args.push("--fixed-strings")
    if (input.wholeWord === true) args.push("--word-regexp")
    return args
  }

  function hostWalkArgs(input: HostQuery) {
    const args = hostBaseArgs(input)
    const ambient = FileIgnore.shouldExcludeInternalRuntimePaths(path.resolve(input.cwd, input.path ?? "."), input.glob)
    const rawPatterns = input.glob ?? []
    const patterns = rawPatterns.map((pattern) => pattern.replaceAll("\\", "/"))
    // Share the ignore-aware filter used by Ripgrep.files(): positive includes narrow
    // the ignore-aware walk via --type-add or post-filtering rather than overriding .gitignore.
    const split = ambient ? patterns.findLastIndex((pattern) => !pattern.startsWith("!")) + 1 : 0
    let filter: ReturnType<typeof FileIgnore.searchFilter> | undefined
    if (split > 0) {
      try {
        filter = FileIgnore.searchFilter(patterns.slice(0, split))
      } catch (error) {
        throw new InvalidQueryError({
          kind: "glob",
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    if (filter?.typeArgs) args.push(...filter.typeArgs)
    for (const pattern of patterns.slice(split)) args.push(`--glob=${pattern}`)
    if (ambient) {
      for (const glob of FileIgnore.INTERNAL_RUNTIME_RIPGREP_GLOBS) args.push(`--glob=${glob}`)
    }
    return { args, filter }
  }

  function normalizeCandidateKey(rawPath: string): string {
    const normalized = path
      .normalize(rawPath)
      .replace(/\\/g, "/")
      .replace(/^\.\//, "")
      .replace(/^\/+|\/+$/g, "")
    return process.platform === "win32" ? normalized.toLowerCase() : normalized
  }

  /**
   * Ripgrep skips `--glob` filters on explicit file operands. When both an
   * explicit file `path` and `glob` are given, walk its immediate parent
   * directory with `--max-depth 1` through the same ripgrep glob engine and
   * intersect with the exact target file.
   */
  async function matchExplicitFileAgainstGlobs(
    input: HostQuery,
  ): Promise<{ isExplicitFile: false } | { isExplicitFile: true; matchedFile: string | undefined }> {
    if (!input.path || !input.glob || input.glob.length === 0) return { isExplicitFile: false }
    const resolved = path.resolve(input.cwd, input.path)
    const stat = await fs.stat(resolved).catch(() => undefined)
    if (!stat?.isFile()) return { isExplicitFile: false }
    const relFromCwd = path.relative(input.cwd, resolved)
    const targetKey = normalizeCandidateKey(relFromCwd)
    const parentRaw = path.dirname(relFromCwd)
    const parentArg = !parentRaw || parentRaw === "." ? "." : parentRaw
    const { args: walkArgs, filter } = hostWalkArgs(input)
    const args = ["--files", "--null", "--max-depth", "1", ...walkArgs, "--", parentArg]
    for await (const candidate of frames({ ...input, owner: "host" }, args, "files")) {
      if (filter && !filter.typeArgs && !filter.match(toProjectWirePath(candidate))) continue
      if (normalizeCandidateKey(candidate) === targetKey) {
        return { isExplicitFile: true, matchedFile: candidate }
      }
    }
    return { isExplicitFile: true, matchedFile: undefined }
  }

  // Use the same walk (including ignores and glob precedence), then match the
  // immutable text we actually read. Explicit path arguments bypass rg ignores.
  export async function* hostCandidates(input: HostQuery) {
    const explicit = await matchExplicitFileAgainstGlobs(input)
    if (explicit.isExplicitFile) {
      if (explicit.matchedFile) yield explicit.matchedFile
      return
    }
    const { args: walkArgs, filter } = hostWalkArgs(input)
    const args = ["--files", "--null", ...walkArgs]
    if (input.path) args.push("--", input.path)
    for await (const candidate of frames({ ...input, owner: "host" }, args, "files")) {
      if (!filter || filter.typeArgs || filter.match(toProjectWirePath(candidate))) yield candidate
    }
  }

  export async function* expandHost(input: HostQuery, source: string, replacement: string) {
    validateHostQuery(input, replacement)
    const request = { ...input, owner: "host" as const }
    const baseArgs = hostBaseArgs(input)
    const records: ParsedSearchRecord[] = []
    let totalMatches = 0
    for await (const record of search(request, [...baseArgs, "--", input.pattern, "-"], source)) {
      records.push(record)
      totalMatches += record.data.submatches.length
    }
    if (totalMatches === 0) return

    let expanded: string[] | undefined
    if (input.fixedStrings !== true) {
      let sentinel = `\u001eOC${crypto.randomUUID().replace(/-/g, "")}\u001f`
      while (source.includes(sentinel) || replacement.includes(sentinel)) {
        sentinel = `\u001eOC${crypto.randomUUID().replace(/-/g, "")}\u001f`
      }
      let raw = ""
      for await (const chunk of frames(
        request,
        ["--no-filename", "--no-line-number", "--only-matching", ...baseArgs, "--replace", `${sentinel}${replacement}${sentinel}`, "--", input.pattern, "-"],
        "raw",
        source,
      )) {
        raw += chunk
      }
      const parts = raw.split(sentinel)
      const values: string[] = []
      for (let i = 1; i < parts.length; i += 2) values.push(parts[i]!)
      if (values.length !== totalMatches) {
        throw new Error(`Ripgrep replacement expansion count (${values.length}) differed from match count (${totalMatches})`)
      }
      expanded = values
    }

    let cursor = 0
    for (const record of records) {
      yield {
        ...record,
        data: {
          ...record.data,
          submatches: record.data.submatches.map((match) => ({
            ...match,
            replacement: expanded ? expanded[cursor++]! : replacement,
          })),
        },
      }
    }
  }

  async function validateEmptyScopePattern(input: HostQuery): Promise<void> {
    if (input.fixedStrings === true) return
    const probeArgs = ["--no-config", "--crlf"]
    if (input.caseSensitive === false) probeArgs.push("--ignore-case")
    if (input.wholeWord === true) probeArgs.push("--word-regexp")
    probeArgs.push("--", input.pattern, "-")
    for await (const _record of search({ ...input, owner: "host" }, probeArgs, "")) {
      // Empty stdin has zero matches; this validates regex syntax and size limits via ripgrep itself.
    }
  }

  export async function searchHost(input: HostQuery) {
    if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit <= 0)) {
      throw new RangeError(`Ripgrep limit must be a positive integer, got ${input.limit}`)
    }
    const explicit = await matchExplicitFileAgainstGlobs(input)
    if (explicit.isExplicitFile && !explicit.matchedFile) {
      await validateEmptyScopePattern(input)
      input.signal?.throwIfAborted()
      return []
    }
    const { args, filter } = hostWalkArgs(input)
    if (input.limit !== undefined) args.push("--sort=path")
    args.push("--", input.pattern)
    if (input.path) args.push(input.path)

    // --max-count applies to each file. Stop the producer at the global limit.
    const matches: Match["data"][] = []
    try {
      for await (const record of search({ ...input, owner: "host" }, args)) {
        if (filter && !filter.typeArgs && !filter.match(record.data.path.text)) continue
        matches.push(record.data)
        if (matches.length === input.limit) break
      }
    } catch (error) {
      // Ripgrep exits with code 2 when an empty workspace or valid glob filter
      // leaves zero candidate files to search. Verify via the shared candidate
      // walk so real I/O errors still propagate while legitimate empty scopes
      // return [] cleanly.
      if (error instanceof ExitError && error.code === 2) {
        let hasCandidate = false
        for await (const _candidate of hostCandidates(input)) {
          hasCandidate = true
          break
        }
        if (!hasCandidate) {
          await validateEmptyScopePattern(input)
          return []
        }
      }
      throw error
    }
    input.signal?.throwIfAborted()
    return matches
  }
}
