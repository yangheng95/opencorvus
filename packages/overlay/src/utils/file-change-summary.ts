import type { PatchPart, ToolPart } from "@opencorvus-ai/sdk"
import { createMemo, createRoot } from "solid-js"
import { cardTreeStore, type CardNode } from "../store/card-tree"
import { selectedConversationDirectory } from "../store/board"
import type { FileChange, FileChangeReceipt, FileChangeIncompleteReason } from "./file-change"
import { changeGroupIdentity, summarizeFileChanges, type ChangeGroup } from "../services/diff"
import { textComparisonCounts } from "./text-comparison"
import { record, toolMetadata, text, displayPath, toolFileChangesFromState, type ToolFileChange, type ToolReceiptContext } from "./tool-file-changes"
import { relativePathFrom } from "./tool"
import { conversationFactsVersion, projectedConversationMessageFacts, type ProjectedMessageFacts } from "../services/tree-writer"
import { conversationDeferredToolState, conversationToolFileChanges } from "@opencorvus-ai/transport-protocol"
import { assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "../services/api"
import { readToolPart, retainedToolPart } from "../services/tool-part"
import { t } from "./i18n"
import { assistantMessageAuthorLabel } from "./message"

export interface ArtifactFileRow {
  group: ChangeGroup
  groupID: string
  targetPath: string
  file: string
  status?: FileChange["status"]
  previousPath?: string
  additions: number | null
  deletions: number | null
  isText?: boolean
  evidence: FileChange["evidence"]
}
type ChangePart = ToolPart | PatchPart

export interface FileChangeInput {
  part: ChangePart
  agentID: string
  sessionID?: string
}
function receiptsUnique(receipts: readonly FileChangeReceipt[]): FileChangeReceipt[] {
  return [...new Map(receipts.map((receipt) => [JSON.stringify(receipt), receipt])).values()]
}
function unavailable(
  change: ToolFileChange,
  reason: FileChangeIncompleteReason,
  receipts = change.evidence.receipts,
): ToolFileChange {
  return {
    file: change.file,
    openPath: change.openPath,
    previousPath: change.previousPath,
    displayPath: change.displayPath,
    status: change.status,
    additions: null,
    deletions: null,
    evidence: { kind: "incomplete", reason, receipts: receiptsUnique(receipts) },
  }
}
function context(part: ChangePart, base: string): ToolReceiptContext | undefined {
  const deferredState = conversationDeferredToolState(toolMetadata(part))
  return text(part.sessionID) && text(part.messageID) && text(part.id)
    ? {
        sessionID: part.sessionID,
        messageID: part.messageID,
        partID: part.id,
        directory: base,
        ...(deferredState ? { deferredState } : {}),
      }
    : undefined
}
function receiptKey(change: ToolFileChange): string | undefined {
  return change.evidence.receipts.length ? JSON.stringify(change.evidence.receipts) : undefined
}
function equalBatch(left: ProjectedMessageFacts, right: ProjectedMessageFacts): boolean {
  return (
    Array.isArray(left.acceptedInputMessageIDs) &&
    left.acceptedInputMessageIDs.length > 0 &&
    JSON.stringify(left.acceptedInputMessageIDs) === JSON.stringify(right.acceptedInputMessageIDs)
  )
}
function isFileUpdate(part: ToolPart, change: ToolFileChange): boolean {
  if (change.previousPath !== undefined || (change.status !== undefined && change.status !== "modified")) return false
  if (part.tool === "edit") return true
  if (part.tool !== "apply_patch") return false
  const receipt = change.evidence.receipts.find((source) => "partID" in source)
  if (!receipt || !("fileIndex" in receipt) || typeof receipt.fileIndex !== "number") return false
  const files = toolMetadata(part)?.files
  const file: unknown = Array.isArray(files) ? files[receipt.fileIndex] : undefined
  return record(file) && file.type === "update" && file.filePath === change.openPath && file.movePath === undefined
}
function isFileCreation(part: ChangePart, change: ToolFileChange): boolean {
  if (part.type !== "tool") return false
  if (change.previousPath !== undefined || change.status !== "added" || change.before !== "") return false
  if (part.tool === "write") return true
  if (part.tool !== "apply_patch") return false
  const receipt = change.evidence.receipts.find((source) => "partID" in source)
  if (!receipt || !("fileIndex" in receipt) || typeof receipt.fileIndex !== "number") return false
  const files = toolMetadata(part)?.files
  const file: unknown = Array.isArray(files) ? files[receipt.fileIndex] : undefined
  return record(file) && file.type === "add" && file.filePath === change.openPath && file.movePath === undefined
}
function normalRelation(
  left: ChangePart,
  right: ChangePart,
  timeline: readonly ProjectedMessageFacts[],
  positions: ReadonlyMap<string, number>,
  actor: string,
  startsWithCreation: boolean,
): FileChangeIncompleteReason | undefined {
  const a = positions.get(left.messageID) ?? -1
  const b = positions.get(right.messageID) ?? -1
  if (a < 0 || b < 0) return "missing_message_facts"
  if (a >= b) return "ambiguous_tool_step"
  const first = timeline[a],
    last = timeline[b]
  if (first.agentID !== actor || first.agentID !== last.agentID || first.sessionAgentID !== last.sessionAgentID)
    return "non_normal_step"
  if (!equalBatch(first, last)) return "changed_input_batch"
  let priorCompletion: number | undefined
  let interveningTool = false
  for (let index = a; index <= b; index++) {
    const fact = timeline[index]
    if (
      fact.role !== "assistant" ||
      fact.agentID !== first.agentID ||
      fact.sessionAgentID !== first.sessionAgentID ||
      fact.hasError !== false ||
      typeof fact.completed !== "number" ||
      fact.finish !== "tool-calls"
    )
      return "non_normal_step"
    if (!equalBatch(first, fact)) return "changed_input_batch"
    if (!fact.stepParts || !fact.toolParts) return "missing_message_facts"
    const starts = fact.stepParts.filter((part) => part.type === "step-start"),
      finishes = fact.stepParts.filter((part) => part.type === "step-finish")
    if (starts.length !== 1 || finishes.length !== 1 || finishes[0].reason !== "tool-calls") return "non_normal_step"
    if (fact.toolParts.length !== 1) return "ambiguous_tool_step"
    const tool = fact.toolParts[0]
    if (
      tool.status !== "completed" ||
      typeof tool.start !== "number" ||
      typeof tool.end !== "number" ||
      tool.start > tool.end ||
      tool.end > fact.completed ||
      (priorCompletion !== undefined && tool.start < priorCompletion)
    )
      return "non_normal_step"
    if (!(starts[0].orderKey < tool.orderKey && tool.orderKey < finishes[0].orderKey)) return "non_normal_step"
    if ((fact.id === left.messageID && tool.id !== left.id) || (fact.id === right.messageID && tool.id !== right.id))
      return "missing_message_facts"
    const endpointPart = fact.id === left.messageID ? left : fact.id === right.messageID ? right : undefined
    const time = endpointPart?.type === "tool" ? endpointPart.state?.time : undefined
    if (endpointPart && (tool.start !== time?.start || tool.end !== (time && "end" in time ? time.end : undefined)))
      return "non_normal_step"
    if (
      tool.tool !== "edit" && tool.tool !== "apply_patch" && tool.tool !== "read" &&
      !(startsWithCreation && fact.id === left.messageID && tool.tool === "write")
    ) {
      if (endpointPart || !text(tool.tool)) return "non_normal_step"
      // Keep checking the rest of the interval before describing it as ordered.
      interveningTool = true
    }
    priorCompletion = fact.completed
  }
  return interveningTool ? "intervening_tool" : undefined
}
export function reduceToolFileChangeGroups(
  inputs: readonly FileChangeInput[],
  facts: readonly ProjectedMessageFacts[],
  base: string,
): ChangeGroup[] {
  type Entry = {
    part: ChangePart
    agentID: string
    sessionID: string
    change: ToolFileChange
    update: boolean
    coverage: boolean
  }
  const entries: Entry[] = []
  const unavailableGroups = new Map<string, ChangeGroup>()
  for (const input of inputs) {
    const part = input.part
    if (!record(part)) continue
    const sessionID = text(part.sessionID) ?? input.sessionID ?? ""
    const actor = input.agentID
    const add = (change: ToolFileChange, update: boolean, coverage: boolean) =>
      entries.push({ part, sessionID, agentID: actor, change, update, coverage })
    if (part.type === "patch" && Array.isArray(part.files)) {
      for (const [fileIndex, file] of part.files.entries()) {
        if (!text(file)) continue
        const ctx = context(part, base)
        const receipts: FileChangeReceipt[] = ctx ? [{ ...ctx, fileIndex }] : []
        add(
          {
            file: displayPath(file, base),
            openPath: file,
            displayPath: displayPath(file, base),
            additions: null,
            deletions: null,
            evidence: { kind: "incomplete", reason: "path_only", receipts },
          },
          false,
          true,
        )
      }
    }
    if (part.type !== "tool") continue
    if (conversationDeferredToolState(toolMetadata(part))) {
      if (producesComparisons(part)) {
        const known = toolFileChangesFromState(part.state, base, context(part, base))
        if (conversationToolFileChanges(toolMetadata(part))) {
          for (const change of known) add(change, isFileUpdate(part, change), false)
          continue
        }
        const path = text(toolMetadata(part)?.filepath)
        if (part.tool === "write" && path) {
          const ctx = context(part, base)
          known.push({
            file: displayPath(path, base),
            openPath: path,
            displayPath: displayPath(path, base),
            additions: null,
            deletions: null,
            evidence: { kind: "incomplete", reason: "deferred", receipts: ctx ? [ctx] : [] },
          })
        }
        for (const change of known) add(unavailable(change, "deferred"), false, true)
        if (!known.length) {
          const ctx = context(part, base)
          if (ctx) {
            const id = `path_coverage:${sessionID}:${actor}:unavailable`
            const group = unavailableGroups.get(id) ?? {
              id,
              sessionID,
              agentID: actor,
              observationKind: "path_coverage",
              changes: [],
              additions: null,
              deletions: null,
            }
            group.unavailableReceipts = receiptsUnique([...(group.unavailableReceipts ?? []), ctx])
            unavailableGroups.set(id, group)
          }
        }
      }
      continue
    }
    for (const change of toolFileChangesFromState(part.state, base, context(part, base)))
      add(change, isFileUpdate(part, change), false)
  }
  const originalReceipts = new Map<string, Entry>()
  for (const entry of entries) {
    const key = receiptKey(entry.change)
    if (!key) continue
    const previous = originalReceipts.get(key)
    if (
      previous &&
      (JSON.stringify(previous.change) !== JSON.stringify(entry.change) || previous.agentID !== entry.agentID)
    ) {
      previous.change = unavailable(previous.change, "conflicting_receipt")
      entry.change = unavailable(entry.change, "conflicting_receipt")
    } else if (!previous) originalReceipts.set(key, entry)
  }
  const buckets = new Map<string, Entry[]>()
  for (const entry of entries) {
    const key = JSON.stringify([entry.coverage, entry.sessionID, entry.agentID, entry.change.openPath])
    const bucket = buckets.get(key)
    if (bucket) bucket.push(entry)
    else buckets.set(key, [entry])
  }
  const sessions = Map.groupBy(facts, fact => fact.sessionID)
  const indexes = new Map<string, Map<string, number>>()
  const groups = new Map<string, ChangeGroup>()
  for (const bucket of buckets.values()) {
    const replay = new Map<string, Entry>()
    const deduplicated: Entry[] = []
    let conflict = false
    for (const entry of bucket) {
      const key = receiptKey(entry.change)
      if (!key) {
        deduplicated.push(entry)
        continue
      }
      const old = replay.get(key)
      if (old) {
        if (JSON.stringify(old.change) !== JSON.stringify(entry.change)) conflict = true
        continue
      }
      replay.set(key, entry)
      deduplicated.push(entry)
    }
    const sessionID = bucket[0].sessionID
    const timeline = sessions.get(sessionID) ?? []
    let positions = indexes.get(sessionID)
    if (!positions) {
      timeline.sort((a, b) => a.orderKey.localeCompare(b.orderKey))
      positions = new Map(timeline.map((fact, index) => [fact.id, index]))
      indexes.set(sessionID, positions)
    }
    const located = (part: ChangePart) => positions.get(part.messageID) ?? -1
    if (deduplicated.every((entry) => located(entry.part) >= 0))
      deduplicated.sort((a, b) => located(a.part) - located(b.part))
    const first = deduplicated[0]
    let change = first.change
    const receipts = receiptsUnique(deduplicated.flatMap((entry) => entry.change.evidence.receipts))
    if (conflict) change = unavailable(change, "conflicting_receipt", receipts)
    else if (deduplicated.length > 1 && !first.coverage && deduplicated.every((entry) =>
      entry.change.evidence.kind === "complete" && entry.change.isText === false
    )) {
      // Each write owns its original files. Keep both sides on their
      // individual receipts, without inventing a single text interval.
      change = { ...unavailable(change, "binary_versions", receipts), isText: false }
    } else if (deduplicated.length > 1 && !first.coverage) {
      let reason: FileChangeIncompleteReason | undefined
      for (let index = 1; index < deduplicated.length; index++) {
        const previous = deduplicated[index - 1],
          next = deduplicated[index]
        if (previous.change.evidence.kind === "incomplete" || next.change.evidence.kind === "incomplete") {
          reason =
            previous.change.evidence.kind === "incomplete"
              ? previous.change.evidence.reason
              : next.change.evidence.kind === "incomplete"
                ? next.change.evidence.reason
                : "missing_endpoints"
          break
        }
        if (
          conversationDeferredToolState(toolMetadata(previous.part)) ||
          conversationDeferredToolState(toolMetadata(next.part))
        ) {
          reason = "deferred"
          break
        }
        if (previous.change.excerpt || next.change.excerpt) {
          reason = "excerpt"
          break
        }
        const initialCreation = index === 1 && isFileCreation(previous.part, previous.change)
        if (
          previous.change.previousPath !== undefined || next.change.previousPath !== undefined ||
          (!initialCreation && previous.change.status !== undefined && previous.change.status !== "modified") ||
          (next.change.status !== undefined && next.change.status !== "modified")
        ) {
          reason = "unsupported_lifecycle"
          break
        }
        if (
          [previous.change.before, previous.change.after, next.change.before, next.change.after].some(
            (endpoint) => typeof endpoint !== "string",
          )
        ) {
          reason = "missing_endpoints"
          break
        }
        if ((!previous.update && !initialCreation) || !next.update) {
          reason = "unsupported_lifecycle"
          break
        }
        reason = normalRelation(previous.part, next.part, timeline, positions, previous.agentID, initialCreation)
        if (reason) break
        if (previous.change.after !== next.change.before) {
          reason = "endpoint_discontinuity"
          break
        }
      }
      change = reason
        ? unavailable(change, reason, receipts)
        : {
            ...change,
            after: deduplicated.at(-1)!.change.after,
            ...textComparisonCounts(change.before!, deduplicated.at(-1)!.change.after!),
            evidence: { kind: "complete", receipts },
          }
    } else change = { ...change, evidence: { ...change.evidence, receipts } }
    const kind = first.coverage ? "path_coverage" : "tool_interval"
    const id = `${kind}:${first.sessionID}:${first.agentID}`
    const group = groups.get(id) ?? {
      id,
      observationKind: kind,
      sessionID: first.sessionID || undefined,
      agentID: first.agentID,
      additions: null,
      deletions: null,
      changes: [],
    }
    group.changes.push(change)
    groups.set(id, group)
  }
  return [
    ...[...groups.values()].map((group) => ({ ...group, ...summarizeFileChanges(group.changes) })),
    ...unavailableGroups.values(),
  ]
}
function treeInputs(nodes: readonly CardNode[]): FileChangeInput[] {
  const inputs: FileChangeInput[] = []
  const seen = new Set<string>()
  const visit = (node: CardNode) => {
    if (seen.has(node.id)) return
    seen.add(node.id)
    for (const part of [...(node.parts ?? []), ...(node.toolPart ? [node.toolPart] : [])]) {
      if (!record(part) || (part.type !== "tool" && part.type !== "patch")) continue
      if (!node.agentID)
        throw new Error(`File change Card ${node.id} lacks its actual agent owner`)
      inputs.push({ part, agentID: node.agentID ?? "", sessionID: node.sessionID })
    }
    for (const id of node.childIDs ?? []) {
      const child = cardTreeStore.cards[id]
      if (!child) throw new Error(`File change Card ${id} is missing`)
      visit(child)
    }
  }
  nodes.forEach(visit)
  return inputs
}

function normalizeComparisonFilePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "")
}

function savedChangeCoveredByToolChange(saved: FileChange, tool: FileChange): boolean {
  if (saved.evidence.kind !== "complete" || tool.evidence.kind !== "complete") return false
  if (normalizeComparisonFilePath(saved.file) !== normalizeComparisonFilePath(tool.file)) return false
  if (saved.status !== tool.status || saved.isText !== tool.isText) return false
  if (saved.additions !== tool.additions || saved.deletions !== tool.deletions) return false
  if (typeof saved.before === "string" || typeof tool.before === "string") {
    if (saved.before !== tool.before) return false
  }
  if (typeof saved.after === "string" || typeof tool.after === "string") {
    if (saved.after !== tool.after) return false
  }
  return true
}

export function mergeChangeGroups(groups: ChangeGroup[]): ChangeGroup[] {
  const map = new Map<string, ChangeGroup>()
  for (const group of groups) {
    const key = changeGroupIdentity(group)
    const old = map.get(key)
    if (!old) {
      map.set(key, group)
      continue
    }
    const changes = new Map(old.changes.map((change) => [change.file, change]))
    for (const change of group.changes) {
      const previous = changes.get(change.file)
      if (!previous) {
        changes.set(change.file, change)
        continue
      }
      if (JSON.stringify(previous) === JSON.stringify(change)) continue
      changes.set(change.file, {
        file: change.file,
        openPath: change.openPath,
        previousPath: change.previousPath,
        status: change.status,
        additions: null,
        deletions: null,
        evidence: {
          kind: "incomplete",
          reason: "conflicting_receipt",
          receipts: receiptsUnique([...previous.evidence.receipts, ...change.evidence.receipts]),
        },
      })
    }
    const list = [...changes.values()],
      unavailableReceipts = receiptsUnique([...(old.unavailableReceipts ?? []), ...(group.unavailableReceipts ?? [])])
    map.set(key, {
      ...group,
      changes: list,
      ...summarizeFileChanges(list),
      ...(unavailableReceipts.length ? { unavailableReceipts, additions: null, deletions: null } : {}),
    })
  }
  const merged = [...map.values()]
  const toolChangesBySession = new Map<string, FileChange[]>()
  for (const group of merged) {
    if (group.observationKind !== "tool_interval" || !group.sessionID) continue
    const list = toolChangesBySession.get(group.sessionID) ?? []
    list.push(...group.changes)
    toolChangesBySession.set(group.sessionID, list)
  }
  if (!toolChangesBySession.size) return merged
  const deduplicated: ChangeGroup[] = []
  for (const group of merged) {
    if (group.observationKind !== "saved_session_interval" || !group.sessionID) {
      deduplicated.push(group)
      continue
    }
    const toolChanges = toolChangesBySession.get(group.sessionID)
    if (!toolChanges?.length) {
      deduplicated.push(group)
      continue
    }
    const remaining = group.changes.filter(
      (saved) => !toolChanges.some((tool) => savedChangeCoveredByToolChange(saved, tool)),
    )
    if (!remaining.length && !(group.unavailableReceipts?.length)) continue
    deduplicated.push(
      remaining.length === group.changes.length
        ? group
        : {
            ...group,
            changes: remaining,
            ...summarizeFileChanges(remaining),
            ...(group.unavailableReceipts?.length ? { additions: null, deletions: null } : {}),
          },
    )
  }
  return deduplicated
}

export function currentConversationAgentChangeGroups(): ChangeGroup[] {
  const source = currentConversationFileChangeSource()
  const authority = captureApiAuthority()
  const inputs = source.inputs.map((input) => {
    const receipt = deferredFileChangeReceipt(input.part, source.directory)
    const loaded =
      receipt &&
      retainedToolPart({ ...receipt, directory: source.directory, authority, integrity: receipt.deferredState })
    return loaded ? { ...input, part: loaded } : input
  })
  return reduceToolFileChangeGroups(inputs, source.facts, source.directory)
}
let readChanges: (() => ReturnType<typeof collectFileChangeSource>) | undefined
export function currentConversationFileChangeSource() {
  readChanges ??= createRoot(() => createMemo(collectFileChangeSource))
  return readChanges()
}

function collectFileChangeSource() {
  conversationFactsVersion()
  const roots = cardTreeStore.order.map((id) => cardTreeStore.cards[id]).filter((node): node is CardNode => !!node)
  const inputs = treeInputs(roots)
  const sessionIDs = [
    ...new Set(
      inputs.flatMap((input) =>
        record(input.part) && text(input.part.sessionID)
          ? [input.part.sessionID]
          : input.sessionID
            ? [input.sessionID]
            : [],
      ),
    ),
  ]
  return { inputs, facts: projectedConversationMessageFacts(sessionIDs), directory: selectedConversationDirectory() }
}
function producesComparisons(part: ToolPart): boolean {
  if (part.tool !== "run_script") return ["edit", "apply_patch", "write"].includes(part.tool)
  const meta = toolMetadata(part)
  return Boolean(conversationToolFileChanges(meta)) || (typeof meta?.scriptFileChangeCount === "number" && meta.scriptFileChangeCount > 0)
}
function deferredFileChangeReceipt(part: ChangePart, directory: string): ToolReceiptContext | undefined {
  if (
    !record(part) ||
    part.type !== "tool" ||
    !producesComparisons(part) ||
    !conversationDeferredToolState(toolMetadata(part))
  )
    return undefined
  return context(part, directory)
}
/** Opening Review loads canonical comparisons omitted from the bounded transcript. */
export async function resolveConversationFileChangeSource(
  source: ReturnType<typeof currentConversationFileChangeSource>,
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<ChangeGroup[]> {
  const inputs = await Promise.all(
    source.inputs.map(async (input) => {
      const receipt = deferredFileChangeReceipt(input.part, source.directory)
      if (!receipt) return input
      const loaded = await readToolPart({
        ...receipt,
        directory: source.directory,
        authority, signal,
        integrity: receipt.deferredState,
      })
      return { ...input, part: loaded }
    }),
  )
  assertApiAuthorityCurrent(authority)
  return reduceToolFileChangeGroups(inputs, source.facts, source.directory)
}
export function changeGroupLabel(group: ChangeGroup): string {
  const owner = group.agentID
    ? assistantMessageAuthorLabel(group.agentID)
    : group.observationKind === "saved_session_interval"
      ? undefined
      : group.sessionID || group.artifactID
  const source = t(`diff.source.${group.observationKind}`)
  const ref =
    group.observationKind === "immutable_build_interval"
      ? (group.publishedCommitRef || group.commitRef || group.diffHeadRef)?.slice(0, 7)
      : undefined
  const parts = [source, owner, ref].filter(Boolean)
  return parts.join(" · ")
}

export interface ArtifactFileRowPresentation {
  name: string
  directory: string
}

function splitArtifactDisplayPath(path: string): ArtifactFileRowPresentation {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "")
  const idx = normalized.lastIndexOf("/")
  if (idx < 0) return { name: normalized, directory: "" }
  return {
    name: normalized.slice(idx + 1) || normalized,
    directory: normalized.slice(0, idx),
  }
}

export function artifactFileRowPresentation(
  file: string,
  baseDirectories: readonly string[] = [],
): ArtifactFileRowPresentation {
  const relativize = (candidate: string): string => {
    for (const base of baseDirectories) {
      const rel = relativePathFrom(base, candidate)
      if (rel) return rel
    }
    return candidate
  }
  const renameParts = file.split(" -> ")
  if (renameParts.length === 2) {
    const source = splitArtifactDisplayPath(relativize(renameParts[0]!))
    const target = splitArtifactDisplayPath(relativize(renameParts[1]!))
    if (source.directory === target.directory) {
      return { name: `${source.name} -> ${target.name}`, directory: target.directory }
    }
    const sourceLabel = source.directory ? `${source.directory}/${source.name}` : source.name
    return {
      name: target.name,
      directory: [sourceLabel, target.directory].filter(Boolean).join(" -> "),
    }
  }
  return splitArtifactDisplayPath(relativize(file))
}

export function conversationArtifactFileRows(groups: readonly ChangeGroup[]): ArtifactFileRow[] {
  return groups
    .flatMap((group) =>
      group.changes.map((change) => ({
        group,
        groupID: group.id,
        targetPath: change.file,
        file: change.file.replaceAll("\\", "/").replace(/^\.\//, ""),
        status: change.status,
        previousPath: change.previousPath,
        additions: change.additions,
        deletions: change.deletions,
        isText: change.isText,
        evidence: change.evidence,
      })),
    )
    .sort((a, b) => a.file.localeCompare(b.file) || a.groupID.localeCompare(b.groupID))
}
