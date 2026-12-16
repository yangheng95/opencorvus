import z from "zod"
import type { Readable } from "node:stream"
import { buffer as readStreamBuffer } from "node:stream/consumers"
import { lazy } from "../util/lazy"
import { Process } from "../util/process"
import { Filesystem } from "../util/filesystem"
import { resolveRipgrepRuntime } from "@/runtime/ripgrep"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { activeExecutionCapsuleRuntimeFact } from "@/execution-capsule/runtime"
import { FileIgnore } from "./ignore"

export namespace Ripgrep {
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
    matches: z.number(),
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
      submatches: z.array(Match.shape.data.shape.submatches.element.extend({ match: EncodedText })),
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
  export type ParsedMatch = { data: Match["data"]; lineBytes: Buffer }
  export type ParsedSearchRecord = ParsedMatch & { kind: "match" | "context" }

  export function parseSearchRecords(output: string, options?: { includeContext?: boolean }): ParsedSearchRecord[] {
    const includeContext = options?.includeContext === true
    return output
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap((line) => {
        const result = WireResult.parse(JSON.parse(line))
        if (result.type !== "match" && !(includeContext && result.type === "context")) return []
        const lineBytes =
          "text" in result.data.lines
            ? Buffer.from(result.data.lines.text, "utf8")
            : Buffer.from(result.data.lines.bytes, "base64")
        return [
          {
            kind: result.type,
            data: {
              ...result.data,
              path: decodedText(result.data.path, true),
              lines: { text: lineBytes.toString("utf8") },
              submatches: result.data.submatches.map((match) => ({ ...match, match: decodedText(match.match) })),
            },
            lineBytes,
          },
        ]
      })
  }

  export function parseSearchOutput(output: string): ParsedMatch[] {
    return parseSearchRecords(output, { includeContext: false }).map(({ data, lineBytes }) => ({ data, lineBytes }))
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

  function outputText(input: Buffer | Uint8Array | undefined) {
    return input ? new TextDecoder().decode(input).trim() : ""
  }

  function ripgrepFailure(action: string, code: number, stderr?: Buffer | Uint8Array, stdout?: Buffer | Uint8Array) {
    const detail = [outputText(stderr), outputText(stdout)].filter(Boolean).join("\n")
    return detail ? `ripgrep ${action} failed with code ${code}: ${detail}` : `ripgrep ${action} failed with code ${code}`
  }

  export async function filepath() {
    const { filepath } = await state()
    return filepath
  }

  type FilesInput = {
    cwd: string
    glob?: string[]
    hidden?: boolean
    follow?: boolean
    maxDepth?: number
    signal?: AbortSignal
  }

  type FilesRequest = FilesInput & ({ owner: "host" } | { owner: "task"; taskID: string })

  export function filesForHost(input: FilesInput) {
    return files({ ...input, owner: "host" })
  }

  export function filesForTask(input: FilesInput & { taskID: string }) {
    return files({ ...input, owner: "task" })
  }

  async function* files(input: FilesRequest) {
    const signal = input.signal && AbortSignal.any([input.signal])
    signal?.throwIfAborted()
    if (input.maxDepth !== undefined && (!Number.isInteger(input.maxDepth) || input.maxDepth < 0)) {
      throw new RangeError(`Ripgrep maxDepth must be a non-negative integer, got ${input.maxDepth}`)
    }

    const executable = input.owner === "task"
      ? (await activeExecutionCapsuleRuntimeFact())?.ripgrepPath ?? (await filepath())
      : await filepath()
    const args = ["--files", "--null"]
    if (input.follow) args.push("--follow")
    if (input.hidden !== false) args.push("--hidden")
    if (input.maxDepth !== undefined) args.push(`--max-depth=${input.maxDepth}`)
    if (input.glob) {
      for (const g of input.glob) {
        args.push(`--glob=${g}`)
      }
    }
    // Negative exclusions MUST come AFTER caller include globs (e.g. `**/*`) because
    // ripgrep evaluates `--glob` flags in order and later positive globs override earlier `!` globs.
    args.push("--glob=!.git/*", "--glob=!**/.git/**")
    if (FileIgnore.shouldExcludeInternalRuntimePaths(input.cwd, input.glob)) {
      for (const exclude of FileIgnore.INTERNAL_RUNTIME_RIPGREP_GLOBS) {
        args.push(`--glob=${exclude}`)
      }
    }

    await Filesystem.assertExistingDirectory(input.cwd)

    const options = {
      executable,
      args,
      owner: "ripgrep-files",
      signal,
    }
    const proc = input.owner === "task"
      ? await ProcessSupervisor.spawnTaskCommand({ taskID: input.taskID, cwd: input.cwd }, options)
      : await ProcessSupervisor.spawnHostCommand({ ...options, cwd: input.cwd })
    const abort = () => void proc.terminate().catch(() => undefined)
    signal?.addEventListener("abort", abort, { once: true })

    let stderr: Promise<Buffer> | undefined
    let buffer = ""
    const decoder = pathDecoder()
    let sawFile = false
    let completed = false
    try {
      signal?.throwIfAborted()
      if (!proc.stdout || !proc.stderr) {
        throw new Error("Process output not available")
      }
      stderr = readStreamBuffer(proc.stderr)
      void stderr.catch(() => undefined)
      // The supervisor owns the pipe. A bounded reader can return early
      // without destroying stdout and manufacturing a stream failure.
      const stream = proc.stdout as Readable
      for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
        signal?.throwIfAborted()

        buffer += decoder.decode(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk, { stream: true })
        const lines = buffer.split("\0")
        buffer = lines.pop() || ""

        for (const line of lines) {
          if (line) {
            sawFile = true
            yield line
            signal?.throwIfAborted()
          }
        }
      }

      buffer += decoder.decode()
      if (buffer) throw new Error("ripgrep file list ended without a NUL terminator")
      const [code, stderrBuffer] = await Promise.all([proc.exited, stderr, proc.outputSettled])
      signal?.throwIfAborted()
      if (code !== 0 && !(code === 1 && !sawFile && !stderrBuffer.toString().trim())) {
        throw new Error(ripgrepFailure("files", code, stderrBuffer))
      }
      completed = true
    } catch (error) {
      signal?.throwIfAborted()
      throw error
    } finally {
      signal?.removeEventListener("abort", abort)
      if (!completed) {
        proc.stdout?.resume()
        await ProcessSupervisor.terminateAndWaitForExit(proc, "ripgrep files")
        await Promise.allSettled([stderr, proc.settled])
      } else {
        await proc.dispose()
      }
    }
  }

  export async function searchHost(input: {
    cwd: string
    pattern: string
    glob?: string[]
    limit?: number
    follow?: boolean
  }) {
    if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit <= 0)) {
      throw new RangeError(`Ripgrep limit must be a positive integer, got ${input.limit}`)
    }
    const args = [`${await filepath()}`, "--json", "--line-number", "--hidden", "--glob=!.git/*"]
    if (input.follow) args.push("--follow")

    if (input.glob) {
      for (const g of input.glob) {
        args.push(`--glob=${g}`)
      }
    }

    if (input.limit !== undefined) {
      args.push(`--max-count=${input.limit}`)
    }

    args.push("--")
    args.push(input.pattern)

    const result = await Process.runHost(args, { cwd: input.cwd, nothrow: true })
    if (result.code === 1) {
      return []
    }
    if (result.code !== 0) {
      throw new Error(ripgrepFailure("search", result.code, result.stderr, result.stdout))
    }

    return parseSearchOutput(result.stdout.toString()).map((match) => match.data)
  }
}
