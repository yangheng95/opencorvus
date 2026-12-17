import { statSync, unlinkSync } from "node:fs"
import { stat as statAsync } from "node:fs/promises"
import { setImmediate } from "node:timers/promises"
import path from "path"
import { Identifier } from "../id/id"
import { CapabilityRules } from "../capability/rules"
import { Scheduler } from "../scheduler"
import { Filesystem } from "../util/filesystem"
import { Glob } from "../util/glob"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { sessionToolOutputLocation } from "@/project/task-runtime-root"
import { toolOutputRecoveryHint } from "@/session/tool-output-authority"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import type { ToolExecutionSurface } from "./execution-surface"
import { Database, sql } from "@/storage/db"
import { ToolPartOutcomeTable, ToolPartProgressTable, ToolPartRequestTable } from "@/session/session.sql"
import { PermissionExecutionResultTable } from "@/permission/permission.sql"
import { decodeUtf8Prefix } from "@/util/utf8"

export namespace Truncate {
  export const MAX_LINES = 2000
  export const MAX_BYTES = 50 * 1024
  const RETENTION_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
  const HOUR_MS = 60 * 60 * 1000
  const CLEANUP_BATCH_SIZE = 64

  export type Result = { content: string; truncated: false } | { content: string; truncated: true; outputPath?: string }

  export interface Options {
    maxLines?: number
    maxBytes?: number
    direction?: "head" | "tail" | "both"
    /** Ordered sample in a JSON header separated from the observed body by a blank line. */
    samplePath?: readonly [string, ...string[]]
    summarize?: (outputPath?: string) => string
    sessionID?: string
    executionAuthority?: SessionExecutionAuthority
  }

  export function init() {
    Scheduler.register({
      id: "tool.truncation.cleanup",
      interval: HOUR_MS,
      runAtStart: true,
      run: async (signal) => {
        await cleanup(signal)
      },
    })
  }

  function isMissingFile(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
  }

  async function statExistingFileAsync(filepath: string) {
    try {
      return await statAsync(filepath)
    } catch (error) {
      if (isMissingFile(error)) return undefined
      throw error
    }
  }

  function exceedsLineLimit(text: string, maxLines: number): boolean {
    let lines = 1
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        lines += 1
        if (lines > maxLines) return true
      }
    }
    return false
  }

  function statExistingFile(filepath: string) {
    try {
      return statSync(filepath)
    } catch (error) {
      if (isMissingFile(error)) return undefined
      throw error
    }
  }

  function unlinkExistingFile(filepath: string) {
    try {
      unlinkSync(filepath)
    } catch (error) {
      if (isMissingFile(error)) return
      throw error
    }
  }

  function registeredRuntimeRoots() {
    return [...new Set(Project.list().map((project) => ProjectRuntimePaths.projectRuntimeRoot(project.worktree)))]
  }

  function referencedOutputPaths(db: Database.TxOrDb) {
    const requests = db
      .select({ path: sql<string>`json_extract(${ToolPartRequestTable.data}, '$.metadata.outputPath')` })
      .from(ToolPartRequestTable)
      .where(sql`json_type(${ToolPartRequestTable.data}, '$.metadata.outputPath') = 'text'`)
      .all()
    const outcomes = db
      .select({ path: sql<string>`json_extract(${ToolPartOutcomeTable.data}, '$.metadata.outputPath')` })
      .from(ToolPartOutcomeTable)
      .where(sql`json_type(${ToolPartOutcomeTable.data}, '$.metadata.outputPath') = 'text'`)
      .all()
    const progress = db
      .select({ path: sql<string>`json_extract(${ToolPartProgressTable.metadata}, '$.outputPath')` })
      .from(ToolPartProgressTable)
      .where(sql`json_type(${ToolPartProgressTable.metadata}, '$.outputPath') = 'text'`)
      .all()
    const results = db
      .select({
        path: sql<string>`json_extract(${PermissionExecutionResultTable.result}, '$.value.metadata.outputPath')`,
      })
      .from(PermissionExecutionResultTable)
      .where(sql`json_type(${PermissionExecutionResultTable.result}, '$.value.metadata.outputPath') = 'text'`)
      .all()
    return new Set(
      [...requests, ...outcomes, ...progress, ...results]
        .filter((row) => row.path.length > 0)
        .map((row) => Filesystem.normalizeForCompare(row.path)),
    )
  }

  async function cleanupRoot(
    root: string,
    cutoff: number,
    getInitiallyReferenced: () => ReadonlySet<string>,
    signal?: AbortSignal,
  ): Promise<{ scanned: number; removed: string[]; retained: string[] }> {
    signal?.throwIfAborted()
    const entries = (
      await Promise.all(
        ProjectRuntimePaths.toolOutputFilePatterns().map((pattern) =>
          Glob.scan(pattern, { cwd: root, include: "file" }),
        ),
      )
    ).flat()
    const removed: string[] = []
    const retained: string[] = []
    for (let start = 0; start < entries.length; start += CLEANUP_BATCH_SIZE) {
      signal?.throwIfAborted()
      const batch = entries.slice(start, start + CLEANUP_BATCH_SIZE)
      const candidates: string[] = []
      const inspected = await Promise.all(
        batch.map(async (entry) => {
          const filepath = path.join(root, entry)
          if (!Filesystem.contains(root, filepath))
            throw new Error(`Tool output cleanup escaped its runtime root: ${filepath}`)
          const stat = await statExistingFileAsync(filepath)
          return { filepath, stat }
        }),
      )
      for (const { filepath, stat } of inspected) {
        if (!stat || stat.mtimeMs >= cutoff) continue
        if (getInitiallyReferenced().has(Filesystem.normalizeForCompare(filepath))) retained.push(filepath)
        else candidates.push(filepath)
      }
      // Keep the reference read and physical reclamation under the same writer
      // reservation. Bounded synchronous batches let other processes publish
      // references between batches, which each read fresh canonical facts.
      if (candidates.length)
        Database.immediateTransaction((db) => {
          const referenced = referencedOutputPaths(db)
          for (const filepath of candidates) {
            signal?.throwIfAborted()
            const stat = statExistingFile(filepath)
            if (!stat || stat.mtimeMs >= cutoff) continue
            if (referenced.has(Filesystem.normalizeForCompare(filepath))) {
              retained.push(filepath)
              continue
            }
            unlinkExistingFile(filepath)
            removed.push(filepath)
          }
        })
      await setImmediate()
    }
    return { scanned: entries.length, removed, retained }
  }

  export async function cleanup(signal?: AbortSignal) {
    signal?.throwIfAborted()
    const cutoff = Date.now() - RETENTION_MS
    const receipt = { scanned: 0, removed: [] as string[], retained: [] as string[] }
    // Defer the 4-table SQLite reference scan until at least one expired file
    // is actually observed on disk, avoiding full-table JSON scans on clean ticks.
    let cachedInitiallyReferenced: ReadonlySet<string> | undefined
    const getInitiallyReferenced = () => {
      cachedInitiallyReferenced ??= Database.use(referencedOutputPaths)
      return cachedInitiallyReferenced
    }
    for (const root of registeredRuntimeRoots()) {
      signal?.throwIfAborted()
      const rootReceipt = await cleanupRoot(root, cutoff, getInitiallyReferenced, signal)
      receipt.scanned += rootReceipt.scanned
      receipt.removed.push(...rootReceipt.removed)
      receipt.retained.push(...rootReceipt.retained)
    }
    return receipt
  }

  function hasRecoveryTool(surface?: ToolExecutionSurface): boolean {
    return surface?.toolIDs.includes("read") === true
  }

  function decodeUtf8Suffix(encoded: Buffer, budget: number): string {
    if (budget <= 0) return ""
    if (encoded.length <= budget) return encoded.toString("utf8")
    let start = encoded.length - budget
    while (start < encoded.length && (encoded[start]! & 0xc0) === 0x80) start++
    return encoded.subarray(start).toString("utf8")
  }

  // Reserve the opening boundary as well as the receipt. Only contract the
  // producer-declared sample, never the tree, control indices or saved file.
  function fitReceiptSample(
    lines: readonly string[],
    path: NonNullable<Options["samplePath"]>,
    maxLines: number,
    maxBytes: number,
  ) {
    const end = lines.indexOf("")
    if (end <= 0 || end + 1 >= lines.length) return lines
    const header = lines.slice(0, end).join("\n")
    const available = maxBytes - Buffer.byteLength(lines[end + 1]!) - 2
    if (end + 2 <= maxLines && Buffer.byteLength(header) <= available) return lines
    let receipt: unknown
    try {
      receipt = JSON.parse(header)
    } catch {
      return lines
    }
    let parent = receipt
    for (const field of path.slice(0, -1)) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, field)) return lines
      parent = (parent as Record<string, unknown>)[field]
    }
    if (!parent || typeof parent !== "object") return lines
    const record = parent as Record<string, unknown>
    const key = path.at(-1)!
    const sample = record[key]
    if (!Array.isArray(sample) || !sample.length) return lines

    // Keep the receipt on one line, as emitted by the producer. Fit the largest
    // complete prefix by encoded byte length including the omitted count.
    let low = 0
    let high = sample.length - 1
    let best: string | undefined
    while (low <= high) {
      const count = Math.floor((low + high) / 2)
      record[key] = sample.slice(0, count)
      record[`${key}_omitted`] = sample.length - count
      const candidate = JSON.stringify(receipt)
      if (Buffer.byteLength(candidate) <= available) {
        best = candidate
        low = count + 1
      } else {
        high = count - 1
      }
    }
    return best ? [best, ...lines.slice(end)] : lines
  }

  export function structuredOutput(result: object, preview: (recoverable: boolean) => object) {
    return {
      output: JSON.stringify(result),
      summarize: (file?: string) => JSON.stringify({ ...preview(!!file), truncated: true, full_output_path: file ?? null }),
    }
  }

  export async function modelResult<M extends Record<string, unknown>>(
    result: { output: string; metadata: M; summarize?: Options["summarize"] },
    options: Omit<Options, "summarize">,
    surface: ToolExecutionSurface,
  ) {
    const preview = await output(result.output, { ...options, summarize: result.summarize }, surface)
    return {
      output: preview.content,
      metadata: {
        ...result.metadata,
        truncated: preview.truncated,
        ...(preview.truncated && preview.outputPath ? { outputPath: preview.outputPath } : {}),
      },
    }
  }

  export function headTailPreview(text: string, input: {
    recoverable?: boolean
    samplePath?: Options["samplePath"]
    maxLines?: number
    maxBytes: number
  }): string {
    const { maxLines = MAX_LINES, maxBytes } = input
    const totalBytes = Buffer.byteLength(text)
    const original = text.split("\n")
    if (totalBytes <= maxBytes && original.length <= maxLines) return text
    const headByteBudget = Math.floor(maxBytes * 0.4)
    const headLineBudget = maxLines === 1 ? 0 : Math.max(1, Math.floor(maxLines * 0.4))
    const lines = input.samplePath && headLineBudget > 2
      ? fitReceiptSample(original, input.samplePath, headLineBudget, headByteBudget)
      : original
    let headText = ""
    let tailText = ""
    let headConsumedLines = 0
    let tailConsumedLines = 0

    // If reducing the sample was sufficient, keep the entire observation
    // together and put the omission notice after its closing boundary.
    const reduced = lines !== original && lines.length <= maxLines ? lines.join("\n") : undefined
    if (reduced !== undefined && Buffer.byteLength(reduced) <= maxBytes) {
      headText = reduced
      headConsumedLines = lines.length
    } else if (lines.length === 1) {
      const encoded = Buffer.from(lines[0]!, "utf8")
      headText = headByteBudget > 0 ? decodeUtf8Prefix(encoded, headByteBudget) : ""
      const headKeptBytes = Buffer.byteLength(headText, "utf8")
      const tailByteBudget = Math.max(0, Math.min(maxBytes - headKeptBytes, encoded.length - headKeptBytes))
      tailText = tailByteBudget > 0 ? decodeUtf8Suffix(encoded, tailByteBudget) : ""
      if (headText.length > 0 || tailText.length > 0) headConsumedLines = 1
    } else {
      const tailLineBudget = maxLines - headLineBudget
      const headOut: string[] = []
      let headBytes = 0
      // Reserve the final line for tail so multi-line outputs never lose their trailing context.
      const headMaxIndex = lines.length - 1
      for (let i = 0; i < headMaxIndex && headOut.length < headLineBudget && headByteBudget > 0; i++) {
        const line = lines[i]!
        const separatorBytes = headOut.length > 0 ? 1 : 0
        const size = Buffer.byteLength(line, "utf8") + separatorBytes
        if (headBytes + size > headByteBudget) {
          const budget = Math.max(0, headByteBudget - headBytes - separatorBytes)
          if (budget > 0) {
            const fragment = decodeUtf8Prefix(Buffer.from(line, "utf8"), budget)
            if (fragment.length > 0) {
              headOut.push(fragment)
              headBytes += Buffer.byteLength(fragment, "utf8") + separatorBytes
              headConsumedLines = i + 1
            }
          }
          break
        }
        headOut.push(line)
        headBytes += size
        headConsumedLines = i + 1
      }

      const tailByteBudget = Math.max(0, maxBytes - headBytes)
      const tailOut: string[] = []
      let tailBytes = 0
      for (let i = lines.length - 1; i >= headConsumedLines && tailOut.length < tailLineBudget && tailByteBudget > 0; i--) {
        const line = lines[i]!
        const separatorBytes = tailOut.length > 0 ? 1 : 0
        const size = Buffer.byteLength(line, "utf8") + separatorBytes
        if (tailBytes + size > tailByteBudget) {
          const budget = Math.max(0, tailByteBudget - tailBytes - separatorBytes)
          if (budget > 0) {
            const fragment = decodeUtf8Suffix(Buffer.from(line, "utf8"), budget)
            if (fragment.length > 0) {
              tailOut.push(fragment)
              tailBytes += Buffer.byteLength(fragment, "utf8") + separatorBytes
              tailConsumedLines += 1
            }
          }
          break
        }
        tailOut.push(line)
        tailBytes += size
        tailConsumedLines += 1
      }

      headText = headOut.join("\n")
      tailText = tailOut.reverse().join("\n")
    }

    const keptBytes = Buffer.byteLength(headText, "utf8") + Buffer.byteLength(tailText, "utf8")
    const omittedBytes = Math.max(0, totalBytes - keptBytes)
    const omittedLines = Math.max(0, original.length - (headConsumedLines + tailConsumedLines))
    const counts = `${omittedBytes} bytes / ${omittedLines} lines omitted from ${totalBytes} bytes / ${original.length} lines`
    const notice = input.recoverable
      ? `...truncated (${counts})...`
      : `...truncated (${counts}; active execution surface cannot read a saved copy — narrow your query, filter, or range if you need the omitted middle)...`

    return [headText, notice, tailText].filter((section) => section.length > 0).join("\n\n")
  }

  /**
   * Tool output too large for the prompt is shipped to disk and replaced with
   * a preview + recovery hint whenever the active execution surface has Read
   * access to the saved copy. When the execution surface lacks Read (or denies
   * reading the saved path), return a deterministic 40% head + 60% tail
   * UTF-8-safe preview with explicit omitted byte/line counts instead of
   * rejecting the tool result and losing 100% of the output.
   *
   * `direction` defaults to "tail" because the most useful piece of a long
   * tool output (build log, test failure, error trace) is almost always at
   * the END. Structured tools can retain the receipt and closing boundary with "both".
   */
  export async function output(text: string, options: Options = {}, surface?: ToolExecutionSurface): Promise<Result> {
    const maxLines = options.maxLines ?? MAX_LINES
    const maxBytes = options.maxBytes ?? MAX_BYTES
    if (!Number.isInteger(maxLines) || maxLines <= 0) {
      throw new RangeError(`Truncate.output: maxLines must be a positive integer, got ${maxLines}`)
    }
    if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
      throw new RangeError(`Truncate.output: maxBytes must be a positive integer, got ${maxBytes}`)
    }
    const direction = options.direction ?? "tail"
    const totalBytes = Buffer.byteLength(text, "utf-8")

    if (totalBytes <= maxBytes && !exceedsLineLimit(text, maxLines)) {
      return { content: text, truncated: false }
    }

    const both = (recoverable: boolean) =>
      headTailPreview(text, { maxLines, maxBytes, recoverable, samplePath: options.samplePath })
    const unsaved = (): Result => ({ content: options.summarize ? options.summarize() : both(false), truncated: true })

    if (!surface || !hasRecoveryTool(surface)) {
      return unsaved()
    }

    const id = Identifier.ascending("tool")
    const sessionID = options.sessionID
    if (!sessionID) {
      throw new Error("Truncate.output: sessionID is required for runtime-scoped tool output")
    }
    const executionAuthority = options.executionAuthority
    if (!executionAuthority) {
      throw new Error("Truncate.output: executionAuthority is required before persisted output can be selected")
    }
    if (executionAuthority.sessionID !== sessionID) {
      throw new Error("Truncate.output: execution authority does not own the requested Session output")
    }
    const taskID = executionAuthority.kind === "task" ? executionAuthority.taskID : undefined
    const { directory } = sessionToolOutputLocation({
      projectID: Instance.project.id, worktree: Instance.project.worktree, taskID, sessionID,
    })
    const filepath = path.join(directory, id)
    if (CapabilityRules.evaluate("read", filepath, surface.permission).action === "deny") {
      return unsaved()
    }

    await Filesystem.write(filepath, text)
    if (options.summarize) return { content: options.summarize(filepath), truncated: true, outputPath: filepath }

    const hint = toolOutputRecoveryHint(filepath)
    if (direction === "both") {
      return { content: `${both(true)}\n\n${hint}`, truncated: true, outputPath: filepath }
    }

    const lines = text.split("\n")
    const out: string[] = []
    let i = 0
    let bytes = 0
    let hitBytes = false
    const addPartialLine = (line: string) => {
      const separatorBytes = out.length > 0 ? 1 : 0
      const budget = Math.max(0, Math.floor(maxBytes - bytes - separatorBytes))
      if (budget === 0) return
      const encoded = Buffer.from(line, "utf8")
      const fragment = direction === "head" ? decodeUtf8Prefix(encoded, budget) : decodeUtf8Suffix(encoded, budget)
      if (fragment.length === 0) return
      bytes += Buffer.byteLength(fragment, "utf8") + separatorBytes
      out.push(fragment)
    }

    if (direction === "head") {
      for (i = 0; i < lines.length && i < maxLines; i++) {
        const size = Buffer.byteLength(lines[i], "utf-8") + (i > 0 ? 1 : 0)
        if (bytes + size > maxBytes) {
          hitBytes = true
          addPartialLine(lines[i])
          break
        }
        out.push(lines[i])
        bytes += size
      }
    } else {
      for (i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
        const size = Buffer.byteLength(lines[i], "utf-8") + (out.length > 0 ? 1 : 0)
        if (bytes + size > maxBytes) {
          hitBytes = true
          addPartialLine(lines[i])
          break
        }
        out.push(lines[i])
        bytes += size
      }
      out.reverse()
    }

    const removed = hitBytes ? totalBytes - bytes : lines.length - out.length
    const unit = hitBytes ? "bytes" : "lines"
    const preview = out.join("\n")

    const message =
      direction === "head"
        ? `${preview}\n\n...${removed} ${unit} truncated...\n\n${hint}`
        : `...${removed} ${unit} truncated...\n\n${hint}\n\n${preview}`

    return { content: message, truncated: true, outputPath: filepath }
  }
}
