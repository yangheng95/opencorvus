import { Message } from "./message"
import { appSourceArtifact, projectMcpAppContexts } from "@/interactive-artifact/mcp-app-interaction"
import {
  explicitSnapshotRead,
  indexedUserParts,
  recordedFileChanges,
  recordedReadEvidence,
  recordedReadSnapshots,
  projectedReadPath,
  toolImageBindings,
  typedFileLocator,
} from "./attachment-index"
import { projectAttachmentReceipt } from "./read-receipt"
import { Token } from "../util/token"
import { RequestBudget } from "./request-budget"
import { CompactionHandoff } from "./compaction-handoff"
import { CompactionCoverage } from "./compaction-coverage"
import { Snapshot } from "@/snapshot"
import { type ModelMessage } from "ai"
import { createHash } from "node:crypto"
import { materializedToolOutputPath } from "./tool-output-authority"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { sliceUtf16 } from "@/util/utf8"

export const DISPATCH_ANCHOR_REFERENCE_MAX_CHARS = 4_000
const TOOL_INPUT_STRING_MAX_CHARS = 1_000
const TOOL_INPUT_STRING_HEAD_CHARS = 240
const TOOL_INPUT_STRING_TAIL_CHARS = 160
const TOOL_INPUT_COLLECTION_MAX_ITEMS = 32
const TOOL_INPUT_OBJECT_MAX_KEYS = 80
const TOOL_INPUT_OBJECT_OMITTED_KEY_SAMPLE_MAX = 16
const TOOL_INPUT_OBJECT_KEY_MAX_CHARS = 160
const TOOL_INPUT_DEPTH_MAX = 8
const TOOL_INPUT_JSON_MAX_CHARS = 8_000

export type DispatchAnchorReference = {
  id: string
  text: string
}

export function userText(message: Message.WithParts) {
  return message.parts
    .filter((part): part is Message.TextPart => part.type === "text")
    .map((part) => part.text)
    .join("\n\n")
}

export function compactTranscriptField(
  text: string,
  budget: number,
  { sourceLength = text.length, cap = Infinity, encode }: {
    sourceLength?: number
    cap?: number
    encode?: (text: string) => string
  } = {},
) {
  const maxChars = Math.min(budget, cap)
  if (sourceLength <= maxChars) return text
  const head = Math.max(0, Math.floor(maxChars * 0.7))
  const tail = Math.max(0, maxChars - head)
  const headText = sliceUtf16(text, 0, head)
  const tailText = sliceUtf16(text, text.length - tail)
  const omitted = sourceLength - headText.length - tailText.length
  const marker = `\n[omitted ${omitted} chars from compaction transcript]\n`
  // Only reprice the gap. A short correction can cost less than its
  // omission notice, but a stored pair of edges is never the original.
  if (text.length === sourceLength && sourceLength <= cap) {
    const serialize = (s: string) => JSON.stringify(encode ? encode(s) : s)
    const notice = serialize(marker)
    // At most two UTF-16 units per code point. Skip unbounded gaps.
    if (omitted <= notice.length * 2) {
      const gap = serialize(text.slice(headText.length, sourceLength - tailText.length))
      if (Token.weightCounts(Token.countScripts(gap)) <= Token.weightCounts(Token.countScripts(notice))) return text
    }
  }
  return headText + marker + tailText
}

export function renderDispatchAnchorReference(input: DispatchAnchorReference, maxChars: number) {
  return [
    "This initial user message is retained for reference. Its position outside the compacted range says nothing about whether its request is pending.",
    "Reconcile it with the replies and subsequent user messages in chronological order.",
    "<dispatch-anchor-reference>",
    `message_id: ${input.id}`,
    `characters: ${input.text.length}`,
    "<dispatch-anchor-excerpt>",
    escapeTranscriptText(compactTranscriptField(input.text, maxChars, {
      cap: DISPATCH_ANCHOR_REFERENCE_MAX_CHARS, encode: escapeTranscriptText,
    })),
    "</dispatch-anchor-excerpt>",
    "</dispatch-anchor-reference>",
  ].join("\n")
}

function escapeTranscriptText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function escapeTranscriptAttribute(text: string) {
  return escapeTranscriptText(text).replaceAll('"', "&quot;")
}

function jsonForTranscript(value: unknown) {
  const serialized = JSON.stringify(value)
  if (typeof serialized !== "string") throw new Error("Compaction field is not JSON serializable")
  return escapeTranscriptText(serialized)
}

function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex")
}

function largeTextProjection(text: string) {
  return {
    kind: "compaction_large_text",
    chars: text.length,
    sha256: sha256(text),
    head: sliceUtf16(text, 0, TOOL_INPUT_STRING_HEAD_CHARS),
    tail: sliceUtf16(text, text.length - TOOL_INPUT_STRING_TAIL_CHARS),
  }
}

function compactObjectKeyForTranscript(key: string) {
  if (key.length <= TOOL_INPUT_OBJECT_KEY_MAX_CHARS) return key
  const head = sliceUtf16(key, 0, 96)
  const tail = sliceUtf16(key, key.length - 32)
  return `${head}...[${key.length} chars sha256:${sha256(key).slice(0, 12)}]...${tail}`
}

function projectToolInputValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") {
    if (value.length <= TOOL_INPUT_STRING_MAX_CHARS) return value
    return largeTextProjection(value)
  }
  if (typeof value === "bigint") {
    return value.toString()
  }
  if (typeof value === "symbol" || typeof value === "function") {
    return `[${typeof value}]`
  }
  if (value === null || typeof value !== "object") return value
  if (seen.has(value)) return { kind: "compaction_circular_reference" }
  if (depth >= TOOL_INPUT_DEPTH_MAX) {
    return {
      kind: "compaction_depth_limit",
      objectType: Object.prototype.toString.call(value),
    }
  }

  seen.add(value)
  if (Array.isArray(value)) {
    const items = value
      .slice(0, TOOL_INPUT_COLLECTION_MAX_ITEMS)
      .map((item) => projectToolInputValue(item, depth + 1, seen))
    if (value.length > TOOL_INPUT_COLLECTION_MAX_ITEMS) {
      items.push({
        kind: "compaction_omitted_array_items",
        omitted: value.length - TOOL_INPUT_COLLECTION_MAX_ITEMS,
      })
    }
    seen.delete(value)
    return items
  }

  const result: Record<string, unknown> = {}
  let ownKeyCount = 0
  let omittedKeyCount = 0
  const omittedKeySample: string[] = []
  const objectValue = value as Record<string, unknown>
  for (const key in objectValue) {
    if (!Object.prototype.hasOwnProperty.call(objectValue, key)) continue
    ownKeyCount++
    const compactKey = compactObjectKeyForTranscript(key)
    if (ownKeyCount <= TOOL_INPUT_OBJECT_MAX_KEYS) {
      result[compactKey] = projectToolInputValue(objectValue[key], depth + 1, seen)
      continue
    }
    omittedKeyCount++
    if (omittedKeySample.length < TOOL_INPUT_OBJECT_OMITTED_KEY_SAMPLE_MAX) {
      omittedKeySample.push(compactKey)
    }
  }
  if (omittedKeyCount > 0) {
    result.__compaction_omitted_key_count = omittedKeyCount
    result.__compaction_omitted_key_sample = omittedKeySample
  }
  seen.delete(value)
  return result
}

function sampleTopLevelObjectKeys(value: Record<string, unknown>) {
  const keys: string[] = []
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue
    keys.push(compactObjectKeyForTranscript(key))
    if (keys.length >= TOOL_INPUT_OBJECT_OMITTED_KEY_SAMPLE_MAX) break
  }
  return keys
}

function compactJsonProjection(value: unknown, maxChars = TOOL_INPUT_JSON_MAX_CHARS): unknown {
  const projected = projectToolInputValue(value, 0, new WeakSet())
  const serialized = JSON.stringify(projected)
  if (serialized.length <= maxChars) return projected

  const topLevel =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? { keys: sampleTopLevelObjectKeys(value as Record<string, unknown>) }
      : Array.isArray(value)
        ? { arrayLength: value.length }
        : {}
  return {
    kind: "compaction_tool_input_summary",
    chars: serialized.length,
    sha256: sha256(serialized),
    ...topLevel,
    excerpt: compactTranscriptField(
      serialized,
      Math.min(Math.floor(maxChars / 2), DISPATCH_ANCHOR_REFERENCE_MAX_CHARS),
    ),
  }
}

export function projectToolInputForCompaction(value: unknown): unknown {
  return compactJsonProjection(value)
}

function compactToolMetadata(
  part: Message.ToolPart,
  metadata: { part: unknown; state: Record<string, unknown> },
  inspection: Message.ToolStateCompleted | undefined,
  locations: ReturnType<typeof toolImageBindings>["locations"],
) {
  const { state } = part
  const { files, snapshots } = metadata.state
  if (state.status !== "completed" && state.status !== "error") return compactJsonProjection(metadata)
  const reads = state.status === "completed" && Array.isArray(snapshots) && snapshots.length > 0 &&
    (part.tool === "run_script" || part.tool === "read" || part.tool === "vision_inspect")
  const writes = part.tool === "run_script" && Array.isArray(files) ? Message.observedFileChanges(part) : undefined
  const changes = writes?.some(change => change.isText === false) ? writes : undefined
  if (!reads && !changes) return compactJsonProjection(metadata)

  // Preserve the original shape when generic projection keeps every row.
  if ((!reads || snapshots.length <= TOOL_INPUT_COLLECTION_MAX_ITEMS) &&
    (!changes || changes.length <= TOOL_INPUT_COLLECTION_MAX_ITEMS)) {
    const projected = projectToolInputValue(metadata, 0, new WeakSet())
    if (JSON.stringify(projected).length <= TOOL_INPUT_JSON_MAX_CHARS) return projected
  }
  // Deep paths can consume the entire measurement budget. Only a report
  // bound to its recorded originals can replace the repeated display paths.
  if (inspection && reads && inspection.input && typeof inspection.input === "object") {
    const input = inspection.input as Record<string, unknown>
    const report: Record<string, unknown> = { ...metadata.state }
    delete report.file
    for (const key of ["baseline", "candidate"]) {
      const dimensions = report[key]
      if (!dimensions || typeof dimensions !== "object" || Array.isArray(dimensions)) continue
      const { file, ...size } = dimensions as Record<string, unknown>
      report[key] = size
    }
    report.snapshots = snapshots.map(({ index, read, source, filePath }) => ({
      index, read, filename: source.filename,
      ...(filePath === input[index === 0 ? "filePath" : "comparePath"] ? {} : { filePath }),
    }))
    const compact = projectToolInputValue({ part: metadata.part, state: report }, 0, new WeakSet())
    if (JSON.stringify(compact).length <= TOOL_INPUT_JSON_MAX_CHARS) return compact
  }
  const rest = { ...metadata.state }
  if (reads) delete rest.snapshots
  if (changes) delete rest.files
  const lists = reads && changes ? 2 : 1
  const other = compactJsonProjection({ part: metadata.part, state: rest }, Math.floor(TOOL_INPUT_JSON_MAX_CHARS / (lists + 1)))
  // Let mixed scripts spend unused metadata space on complete records.
  // Keep the same per-list cap as a read-only or write-only script.
  const remaining = TOOL_INPUT_JSON_MAX_CHARS - JSON.stringify(other).length
  const budget = Math.floor(Math.min(TOOL_INPUT_JSON_MAX_CHARS / 2, remaining / lists))
  return {
    metadata: other,
    ...(reads ? { recordedReadSnapshots: recordedReadSnapshots(part, { ...state, metadata: metadata.state }, locations, budget) } : {}),
    ...(changes ? { recordedFileChanges: recordedFileChanges(part, state, changes, budget) } : {}),
  }
}

type TranscriptField = {
  full: string
  compact: string
  delta: ReturnType<typeof Token.countScripts>
  weight: number
  priority: number
}
type TranscriptSegment = string | TranscriptField

function field(full: string, compactPayload: unknown, priority = 2): TranscriptSegment {
  return encodedField(full, jsonForTranscript(compactPayload), priority)
}

function encodedField(full: string, compact: string, priority: number): TranscriptSegment {
  if (compact === full) return full
  const small = Token.countScripts(JSON.stringify(compact))
  const large = Token.countScripts(JSON.stringify(full))
  const delta = { dense: large.dense - small.dense, latin: large.latin - small.latin }
  const weight = Token.weightCounts(delta)
  return weight <= 0 ? full : { full, compact, delta, weight, priority }
}

function transcriptMetadata(part: Message.ToolPart, input: unknown, output: string | undefined) {
  const state = "metadata" in part.state ? (part.state.metadata ?? {}) : {}
  const result = { ...state }
  if (part.state.status === "completed" && (part.tool === "read" || part.tool === "run_script")) {
    if (Array.isArray(state.snapshots)) {
      result.snapshots = state.snapshots.map(snapshot => {
        const evidence = recordedReadEvidence(part.tool, snapshot)
        if (!evidence) return snapshot
        const read = explicitSnapshotRead(part.id, snapshot.index, evidence)
        const filePath = typeof snapshot.filePath === "string"
          ? projectedReadPath(snapshot.filePath, part.id, snapshot.index, evidence.source.url) : snapshot.filePath
        if (!read && filePath === snapshot.filePath) return snapshot
        return { ...snapshot, filePath, ...(read && { read }) }
      })
    } else if (part.tool === "read" && state.imageRegion) {
      const read = explicitSnapshotRead(part.id, 0, recordedReadEvidence(part.tool, state))
      if (read) result.read = read
    }
  }
  const reference = (target: Record<string, unknown>, key: string, location: string) => {
    const marker = { kind: "compaction_repeated_tool_field", location }
    const value = target[key]
    if (typeof value === "string" && value.length > jsonForTranscript(marker).length) target[key] = marker
  }
  if (input && typeof input === "object") {
    if ("command" in input && input.command === state.command) reference(result, "command", "input.command")

    // A formatter or a partial edit can make the committed version differ
    // from the submitted text. Only reference an identical, complete version.
    const comparison = state.filediff
    if (comparison && typeof comparison === "object" &&
      "comparisonKind" in comparison && comparison.comparisonKind === "text") {
      const copy: Record<string, unknown> = { ...comparison }
      if ("oldString" in input && input.oldString === copy.before) reference(copy, "before", "input.oldString")
      if ("content" in input && input.content === copy.after) reference(copy, "after", "input.content")
      else if ("newString" in input && input.newString === copy.after) reference(copy, "after", "input.newString")
      result.filediff = copy
    }
  }
  if (output !== undefined && output === state.output) reference(result, "output", "output")

  // A patch's aggregate diff is each per-file diff followed by a newline.
  // Check the entire sequence without materializing a second aggregate.
  const { files, diff } = state
  if (typeof diff === "string" && Array.isArray(files) && files.length) {
    let offset = 0
    for (const file of files) {
      if (typeof file?.diff !== "string" || !diff.startsWith(file.diff, offset)) return result
      offset += file.diff.length
      if (diff[offset++] !== "\n") return result
    }
    if (offset === diff.length) reference(result, "diff", "metadata.state.files[*].diff + LF per file")
  }
  return result
}

function repeatedReport(state: Record<string, unknown>, output: string) {
  if (!output.startsWith("{") || state.truncated === true) return
  const indent = output.startsWith("{\n") ? 2 : 0
  const marker = { kind: "compaction_repeated_tool_field", location: "metadata.state", indent }
  if (output.length <= jsonForTranscript(marker).length) return
  if (JSON.stringify(state, null, indent) === output) return jsonForTranscript(marker)

  // Tool.define can add this flag after the tool serialized its report.
  if (state.truncated !== false) return
  const { truncated, ...report } = state
  const reference = jsonForTranscript({ ...marker, omit: ["truncated"] })
  if (reference.length < output.length && JSON.stringify(report, null, indent) === output) return reference
}

function renderTranscriptPart(
  part: Message.Part,
  role: Message.Info["role"],
  prunedToolText?: string,
): TranscriptSegment[] | undefined {
  switch (part.type) {
    case "text": {
      const textPriority = role === "user" ? 0 : 2
      return [
        `<text part_id="${escapeTranscriptAttribute(part.id)}">\n`,
        field(escapeTranscriptText(part.text), largeTextProjection(part.text), textPriority),
        "\n</text>",
      ]
    }
    case "file":
      return [
        `<file mime="${escapeTranscriptAttribute(part.mime)}" filename="${escapeTranscriptAttribute(part.filename ?? "")}">`,
        jsonForTranscript({
          source: part.source?.type ?? "attachment",
          url: part.url.startsWith("data:") ? undefined : part.url,
          locator: role === "user" ? typedFileLocator(part) : undefined,
        }),
        "</file>",
      ]
    case "source-url":
      return [
        `<source-url id="${escapeTranscriptAttribute(part.sourceId)}" url="${escapeTranscriptAttribute(part.url)}">${escapeTranscriptText(part.title ?? part.url)}</source-url>`,
      ]
    case "source-document":
      return [
        `<source-document id="${escapeTranscriptAttribute(part.sourceId)}" media-type="${escapeTranscriptAttribute(part.mediaType)}">${escapeTranscriptText(part.title)}</source-document>`,
      ]
    case "source-file": {
      const range = part.range ? ` lines="${part.range.startLine}-${part.range.endLine}"` : ""
      return [
        `<source-file id="${escapeTranscriptAttribute(part.sourceId)}" path="${escapeTranscriptAttribute(part.path)}"${range}>${escapeTranscriptText(part.title)}</source-file>`,
      ]
    }
    case "patch":
      return [`<patch>${escapeTranscriptText(Snapshot.formatPatchEvidence(part))}</patch>`]
    case "tool": {
      const receipt = part.state.status === "completed" ? projectAttachmentReceipt(part.id, part.tool, part.state) : undefined
      if (receipt) part = { ...part, state: receipt }
      const input = Message.ToolInput.parse(part.state.input)
      const outputPath = part.state.status === "completed"
        ? materializedToolOutputPath({ id: part.id, state: part.state })
        : undefined
      // The metadata budget and the emitted media list must agree on
      // which occurrence supplies each original, even for equal bytes.
      const locations = part.state.status === "completed" && part.state.attachments?.length
        ? toolImageBindings(part.tool, part.state.attachments, part.state.metadata, part.id).locations
        : []
      const lines: TranscriptSegment[] = [
        `<tool part_id="${escapeTranscriptAttribute(part.id)}" call_id="${escapeTranscriptAttribute(part.callID)}" name="${escapeTranscriptAttribute(part.tool)}" status="${part.state.status}">\n<input>`,
        field(jsonForTranscript(input), projectToolInputForCompaction(input), 3),
        "</input>\n",
      ]
      let includedOutput = false
      if (part.metadata || ("metadata" in part.state && part.state.metadata)) {
        const visibleOutput = part.state.status === "completed" && !outputPath && prunedToolText === undefined
          ? part.state.output : undefined
        const metadata = {
          part: part.metadata ?? {},
          state: transcriptMetadata(part, input, visibleOutput),
        }
        const inspection = part.tool === "vision_inspect" ? receipt : undefined
        const segment = field(jsonForTranscript(metadata), compactToolMetadata(part, metadata, inspection, locations), 3)
        const reference = visibleOutput === undefined ? undefined : repeatedReport(metadata.state, visibleOutput)
        if (reference && visibleOutput !== undefined) {
          // Price both fields together. A reference is valid only alongside
          // the complete target, never alongside a partial measurement.
          const pair = (state: string, output: string) => state + "</metadata>\n<output>" + output
          const report = typeof segment === "string" ? pair(segment, reference) : encodedField(
            pair(segment.full, reference),
            pair(segment.compact, jsonForTranscript(largeTextProjection(visibleOutput))),
            2,
          )
          lines.push("<metadata>", report, "</output>\n")
          includedOutput = true
        } else {
          lines.push("<metadata>", segment, "</metadata>\n")
        }
      }
      const pruned = prunedToolText === undefined
        ? undefined
        : jsonForTranscript({ kind: "tool_context_pruned", text: prunedToolText })
      if (part.state.status === "completed") {
        // A page with more results may be the only copy of the returned text.
        const output = part.state.output
        if (!includedOutput) lines.push(
          "<output>",
          pruned ?? (outputPath
            ? jsonForTranscript({ ...largeTextProjection(output), kind: "truncated_tool_output", outputPath })
            : field(escapeTranscriptText(output), largeTextProjection(output))),
          "</output>\n",
        )
        if (part.state.attachments?.length) {
          const files = part.state.attachments
          // An occurrence is executable even after import or a path revision.
          // Expand redundant storage URLs together, keeping every slot in order.
          const list = (compact: boolean) => files.map((item, index) => jsonForTranscript({
            filename: item.filename,
            mime: item.mime,
            url: item.url.startsWith("data:") || (compact && locations[index]) ? undefined : item.url,
            ...locations[index],
          })).join(", ")
          const full = list(false)
          lines.push("<attachments>", locations.some(Boolean) ? encodedField(full, list(true), 3) : full, "</attachments>\n")
        }
      } else if (part.state.status === "error") {
        lines.push(
          "<error>",
          pruned ?? field(jsonForTranscript(part.state.failure), compactJsonProjection(part.state.failure), 0),
          "</error>\n",
        )
      } else {
        lines.push(
          `<state>${jsonForTranscript({
            ...part.state,
            input: { kind: "compaction_repeated_tool_input", location: "sibling_input_element" },
            ...("metadata" in part.state
              ? { metadata: { kind: "compaction_repeated_tool_metadata", location: "sibling_metadata_element" } }
              : {}),
          })}</state>\n`,
        )
      }
      lines.push("</tool>")
      return lines
    }
    case "compaction":
      return ["<compaction-checkpoint />"]
    case "snapshot":
      return [`<snapshot>${escapeTranscriptText(part.snapshot)}</snapshot>`]
    case "interactive-artifact":
      return [`<interactive-artifact id="${escapeTranscriptAttribute(part.artifactID)}" />`]
    case "reasoning":
    case "step-start":
    case "step-finish":
    case "retry":
      return undefined
  }
}

export type FoldedDigest = (maxChars?: number) => string

export function boundedDigest(text: string, cap: number): FoldedDigest {
  // Reprice against original edges, without retaining an unbounded segment.
  const length = text.length
  const edges = length > 2 * cap ? text.slice(0, cap) + text.slice(-cap) : text
  return (limit = cap) => compactTranscriptField(edges, limit, { cap, sourceLength: length })
}

export function priorDigestMessage(digest: FoldedDigest, limit?: number): ModelMessage {
  return {
    role: "user",
    content: [{ type: "text", text: `<prior-compaction-chunk-summary>\n${digest(limit)}\n</prior-compaction-chunk-summary>` }],
  }
}

export function segmentPrompt(text: string, index: number, total: number) {
  return total <= 1 ? text : `${text}\n(Chronological segment ${index + 1} of ${total})`
}

export function compactionPrompt(text: string): ModelMessage {
  return { role: "user", content: [{ type: "text", text }] }
}

export type TranscriptRow = { id: string; lines: TranscriptSegment[]; compact: ReturnType<typeof transcriptMessage> }

function transcriptMessage(role: Message.Info["role"], lines: TranscriptSegment[], expanded?: Set<TranscriptField>) {
  const text = lines.map(part => typeof part === "string"
    ? part
    : expanded?.has(part) ? part.full : part.compact).join("")
  return { role, content: [{ type: "text", text }] } satisfies ModelMessage
}

export function renderTranscript(rows: readonly TranscriptRow[], input: {
  system: string[]
  promptText: string
  maxTokens: number
  priorDigest?: FoldedDigest
  expandFields?: boolean
}): { messages: ModelMessage[]; totalTokens: number; fits: boolean } {
  const opening = input.priorDigest ? [priorDigestMessage(input.priorDigest)] : []
  const prompt = compactionPrompt(input.promptText)
  const measure = (rows: ModelMessage[]) => {
    const messages = [...opening, ...rows, prompt]
    const { totalTokensEst: totalTokens } = RequestBudget.estimate({ messages, system: input.system })
    return { messages, totalTokens, fits: totalTokens <= input.maxTokens }
  }
  const base = measure(rows.map(row => row.compact))
  if (!base.fits || input.expandFields === false) return base

  // Recency belongs to this segment. Evidence coverage belongs to the whole transcript.
  const fields: { field: TranscriptField; priority: number }[] = []
  for (const [index, row] of rows.entries()) {
    for (const field of row.lines) {
      if (typeof field === "string") continue
      const recent = index >= rows.length - 2 && field.priority === 2
      fields.push({ field, priority: recent ? 1 : field.priority })
    }
  }
  if (!fields.length) return base

  const overhead = RequestBudget.estimateSystemPayload(input.system).tokensEst
  const expanded = new Set<TranscriptField>()
  let counts = Token.countScripts(JSON.stringify(base.messages))
  for (const { field: candidate } of fields.sort((a, b) => a.priority - b.priority || a.field.weight - b.field.weight)) {
    const next = { dense: counts.dense + candidate.delta.dense, latin: counts.latin + candidate.delta.latin }
    if (Token.estimateCounts(next) + overhead > input.maxTokens) continue
    expanded.add(candidate)
    counts = next
  }
  return expanded.size ? measure(rows.map(row => transcriptMessage(row.compact.role, row.lines, expanded))) : base
}

export function createCompactionTranscript(
  messages: Message.WithParts[],
  prunedToolText: ReadonlyMap<string, string> = new Map(),
) {
  const coveredDiagnostics = CompactionCoverage.coveredDiagnostics(messages)
  const entries = projectMcpAppContexts(messages).map((msg): TranscriptRow => {
    const info = msg.info
    const replyTo = info.role === "assistant" ? ` parent_id="${escapeTranscriptAttribute(info.parentID)}"` : ""
    const app = appSourceArtifact(info)
    const source = app ? ` source_artifact_id="${escapeTranscriptAttribute(app)}"` : ""
    const header = `<message id="${escapeTranscriptAttribute(info.id)}" role="${info.role}" agent="${escapeTranscriptAttribute(info.agent)}" author="${escapeTranscriptAttribute(info.author)}"${replyTo}${source}>\n`
    const lines: TranscriptSegment[] = [header]
    const diagnostics =
      info.role === "assistant" && !coveredDiagnostics.has(info.id) ? AssistantDiagnostics.project(info) : undefined
    if (diagnostics) {
      const serialized = JSON.stringify(diagnostics)
      lines.push(
        "<assistant-diagnostics>",
        field(jsonForTranscript(diagnostics), largeTextProjection(serialized), 0),
        "</assistant-diagnostics>\n",
      )
    }
    const parts =
      CompactionHandoff.isCheckpoint(msg)
        ? Message.compactionContinuationTextParts(msg.parts)
        : info.role === "assistant" && CompactionHandoff.isRejectedAttemptMessage(info)
          ? []
          : msg.parts
    for (const { part, index } of indexedUserParts(parts)) {
      // A content URL alone cannot distinguish repeated uploads in a folded turn.
      if (info.role === "user" && index !== undefined) {
        lines.push("<file>", escapeTranscriptText(index), "</file>\n")
        continue
      }
      const rendered = renderTranscriptPart(part, info.role, prunedToolText.get(part.id))
      if (rendered) lines.push(...rendered, "\n")
    }
    lines.push("</message>")
    return { id: info.id, lines, compact: transcriptMessage(info.role, lines) }
  })

  return {
    partition(input: { system: string[]; promptText: string; checkpointPrompt?: string; maxTokens: number }): TranscriptRow[][] {
      if (entries.length <= 1) return [entries]
      const system = RequestBudget.estimateSystemPayload(input.system).tokensEst
      // Each text-only row precedes another row or the trailing prompt in the same array.
      const rows = entries.map(row => Token.countScripts(JSON.stringify(row.compact) + ","))
      let segments = 1
      for (;;) {
        const chunks: TranscriptRow[][] = []
        const overhead = () => Token.countScripts(JSON.stringify([
          compactionPrompt(segmentPrompt(input.promptText, chunks.length, segments)),
        ]))
        let start = 0
        let counts = overhead()
        for (const [index, row] of rows.entries()) {
          const next = { dense: counts.dense + row.dense, latin: counts.latin + row.latin }
          if (index > start && system + Token.estimateCounts(next) > input.maxTokens) {
            chunks.push(entries.slice(start, index))
            start = index
            const base = overhead()
            counts = { dense: base.dense + row.dense, latin: base.latin + row.latin }
          } else counts = next
        }
        // The checkpoint carries more context than a segment prompt. Move
        // overflow into the fold before assigning any segment ordinals.
        if (input.checkpointPrompt && start < entries.length - 1) {
          const tail = [...entries.slice(start).map(row => row.compact), compactionPrompt(input.checkpointPrompt)]
          if (RequestBudget.estimate({ messages: tail, system: input.system }).totalTokensEst > input.maxTokens) {
            chunks.push(entries.slice(start, -1))
            start = entries.length - 1
          }
        }
        chunks.push(entries.slice(start))
        // The last chunk goes to the final checkpoint. Only a new segment
        // label or an extra digit in its total can change the partition.
        const total = chunks.length - 1
        if (total <= segments || (segments > 1 && String(total).length === String(segments).length)) return chunks
        segments = total
      }
    },
    render: (input: Parameters<typeof renderTranscript>[1]) => renderTranscript(entries, input),
  }
}
