import { CompactionHandoff } from "./compaction-handoff"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionRetainedUsers } from "./compaction-retained-users"
import { projectCheckpointLocators } from "./attachment-index"
import {
  type WithParts,
  type CompactionPart,
  acceptedInputMessageIDs,
  compactionContinuationTextParts,
  isOrdinaryAssistantInfo,
} from "./message-schema"

export function isPendingInput(message: WithParts): boolean {
  return message.info.role === "user" && message.info.pendingDelivery === true && message.info.copySources === undefined
}

export function isCompactionTailBoundary(message: WithParts): boolean {
  if (message.info.role === "user") return true
  return (
    message.info.role === "assistant" &&
    message.info.time.completed !== undefined &&
    message.parts.some((part) => part.type === "step-start") &&
    message.parts.every(
      (part) => part.type !== "tool" || part.state.status === "completed" || part.state.status === "error",
    )
  )
}

// A checkpoint cannot replace an input accepted later, including in copied
// history. Only isPendingInput decides whether it still needs delivery.
export function retainedUserInputs(input: {
  before: readonly WithParts[]
  after: readonly WithParts[]
  anchorID?: string
  cutoffMessageID: string
  included: Iterable<string>
}) {
  const existing = new Set(input.included)
  const deliveredAfter = new Set<string>()
  for (const { info } of input.after) {
    if (!isOrdinaryAssistantInfo(info)) continue
    for (const id of acceptedInputMessageIDs(info)) deliveredAfter.add(id)
  }
  const originals = input.before.filter(source => {
    if (source.info.role !== "user" || existing.has(source.info.id)) return false
    if (!isPendingInput(source) && !deliveredAfter.has(source.info.id)) return false
    existing.add(source.info.id)
    return true
  })
  return originals.concat(CompactionRetainedUsers.select({
    chronological: input.before,
    anchorID: input.anchorID,
    cutoffMessageID: input.cutoffMessageID,
    alreadyIncludedIDs: existing,
  }))
}

export function createHistoryProjection(projectCompactionAnchor: (anchor: WithParts) => Promise<WithParts>) {
  /** Project newest-first durable input into chronological model history. */
  async function filterCompacted(stream: AsyncIterable<WithParts> | Iterable<WithParts>) {
    return (await compactedHistory(stream)).messages
  }

  async function compactedHistory(stream: AsyncIterable<WithParts> | Iterable<WithParts>) {
    let result: WithParts[] = []
    let inputHistory: WithParts[] | undefined
    const sources = new Map<string, WithParts>()
    const completed = new Map<string, { part: CompactionPart; summaryID: string }>()
    let projectedCheckpointID: string | undefined
    let retain:
      | {
          tailID?: string
          anchorID?: string
          afterCompactionIndex: number
          tailSatisfied: boolean
        }
      | undefined
    for await (const msg of stream) {
      sources.set(msg.info.id, msg)
      if (retain) {
        if (!retain.tailSatisfied) {
          result.push(msg)
          if (msg.info.id === retain.tailID) {
            if (!isCompactionTailBoundary(msg)) {
              result.splice(retain.afterCompactionIndex)
              retain = undefined
              break
            }
            retain.tailSatisfied = true
            if (!retain.anchorID || msg.info.id === retain.anchorID) {
              retain = undefined
              break
            }
          }
          continue
        }
        if (retain.anchorID && msg.info.id === retain.anchorID) {
          result.push(msg)
          retain = undefined
          break
        }
        continue
      }
      result.push(msg)
      if (msg.info.role === "user" && completed.has(msg.info.id)) {
        const checkpoint = completed.get(msg.info.id)!
        const part = checkpoint.part
        projectedCheckpointID = checkpoint.summaryID
        if (part.anchor_id === msg.info.id) {
          const markerIndex = result.length - 1
          const summaryIndex = result.findIndex(
            (candidate) =>
              candidate.info.role === "assistant" &&
              candidate.info.id === checkpoint.summaryID &&
              candidate.info.parentID === msg.info.id &&
              CompactionHandoff.isValidSummaryMessage(candidate.info),
          )
          if (summaryIndex < 0) break
          const newer = result.slice(0, summaryIndex)
          const summary = result[summaryIndex]!
          if (part.tail_start_id) {
            const tailIndex = result.findIndex((candidate) => candidate.info.id === part.tail_start_id)
            const tail = tailIndex >= 0 ? result[tailIndex] : undefined
            if (tail && isCompactionTailBoundary(tail) && tailIndex > summaryIndex && tailIndex < markerIndex) {
              const tailBlock = result.slice(summaryIndex + 1, tailIndex + 1)
              result.splice(0, result.length, ...newer, ...tailBlock, summary, msg)
              break
            }
          }
          result.splice(0, result.length, ...newer, summary, msg)
          break
        }
        if (!part.tail_start_id && !part.anchor_id) {
          const summaryIndex = result.findIndex((candidate) => candidate.info.id === checkpoint.summaryID)
          if (summaryIndex < 0) break
          const newer = result.slice(0, summaryIndex)
          result.splice(0, result.length, ...newer, result[summaryIndex]!, msg)
          break
        }
        // An assistant-step tail newer than the summary's source has already
        // been traversed. Continue toward the original anchor instead of
        // searching for that tail again in older history.
        const collectedTail = part.tail_start_id
          ? result.find((candidate) => candidate.info.id === part.tail_start_id)
          : undefined
        const tailSatisfied = !part.tail_start_id || (!!collectedTail && isCompactionTailBoundary(collectedTail))
        if (tailSatisfied) {
          const summaryIndex = result.findIndex((candidate) => candidate.info.id === checkpoint.summaryID)
          if (summaryIndex < 0) break
          const newer = result.slice(0, summaryIndex)
          const tailIndex = collectedTail ? result.indexOf(collectedTail) : -1
          const tailEnd = collectedTail?.info.id === msg.info.id ? tailIndex : tailIndex + 1
          const tailBlock = tailIndex > summaryIndex ? result.slice(summaryIndex + 1, tailEnd) : []
          result.splice(0, result.length, ...newer, ...tailBlock, result[summaryIndex]!, msg)
        }
        retain = {
          tailID: part.tail_start_id,
          anchorID: part.anchor_id,
          afterCompactionIndex: result.length,
          tailSatisfied,
        }
        continue
      }
      if (msg.info.role === "assistant" && CompactionHandoff.isCheckpoint(msg)) {
        const part = msg.parts.find((item): item is CompactionPart => item.type === "compaction")
        if (part && !completed.has(msg.info.parentID)) {
          completed.set(msg.info.parentID, { part, summaryID: msg.info.id })
        }
      }
    }
    if (retain && !retain.tailSatisfied) result.splice(retain.afterCompactionIndex)
    result.reverse()
    const markerIndex = projectedCheckpointID
      ? result.findIndex((msg) => msg.info.id === projectedCheckpointID)
      : -1
    if (markerIndex >= 0) {
      const marker = result[markerIndex]
      const part = marker.parts.find((item): item is CompactionPart => item.type === "compaction")
      const anchorIndex = part?.anchor_id ? result.findIndex((msg) => msg.info.id === part.anchor_id) : -1
      // The selected marker is already a validated summary. Keep any original
      // prefix through the anchor and move the remainder to the continuation.
      const prefixEnd = anchorIndex >= 0 && anchorIndex < markerIndex ? anchorIndex + 1 : markerIndex
      const coverage = part?.covered_parts ?? []
      const tail = coverage.map((entry) => CompactionCoverage.suffix(entry, sources.get(entry.messageID)))
      const coveredIDs = new Set(coverage.map((entry) => entry.messageID))
      const chronological = [...sources.values()].reverse()
      if (chronological.findLast(row => row.info.role === "assistant")?.info.id === marker.info.id) {
        // Only an ordinary assistant can close an input batch. Recover its receipt
        // and the outstanding inputs from the same read, before projecting the summary.
        const boundary = chronological.findLastIndex((row) => isOrdinaryAssistantInfo(row.info))
        inputHistory = chronological.filter((row, index) =>
          index === boundary || (row.info.role === "user" && (index > boundary || isPendingInput(row))),
        )
      }
      const positions = new Map(chronological.map((message, index) => [message.info.id, index]))
      const checkpointPosition = positions.get(marker.info.id)!
      const before = chronological.slice(0, checkpointPosition)
      const checkpoint = projectCheckpointLocators(marker, compactionContinuationTextParts(marker.parts), before)
      const retained = retainedUserInputs({
        before,
        after: chronological.slice(checkpointPosition + 1),
        anchorID: part?.anchor_id,
        cutoffMessageID: marker.info.role === "assistant" ? marker.info.parentID : marker.info.id,
        included: result.map(message => message.info.id),
      })
      // Original pending inputs and budgeted excerpts are selected separately.
      // Merge both by durable position, keeping covered users before the summary.
      const sourceEnd = marker.info.role === "assistant" ? (positions.get(marker.info.parentID) ?? -1) + 1 : 0
      const coveredEnd = part?.tail_start_id ? Math.min(sourceEnd, positions.get(part.tail_start_id) ?? 0) : sourceEnd
      const inputs = new Map<number, WithParts>()
      for (const row of retained) inputs.set(positions.get(row.info.id)!, row)
      const selected = result
      result = []
      for (const [index, row] of selected.entries()) {
        if (row === marker || coveredIDs.has(row.info.id)) continue
        const position = positions.get(row.info.id)!
        if (row.info.role === "user" && row.info.id !== part?.anchor_id && position < coveredEnd) {
          inputs.set(position, row)
        } else if (index < prefixEnd) result.push(row)
        else tail.push(row)
      }
      for (let position = 0; position < coveredEnd; position++) {
        const row = inputs.get(position)
        if (row) result.push(row)
      }
      result.push(checkpoint)
      // Preserve the declared order of open assistant suffixes and the selected
      // tail. Each newly retained input precedes the first newer tail row.
      let cursor = 0
      for (let position = coveredEnd; position < checkpointPosition; position++) {
        const row = inputs.get(position)
        if (!row) continue
        while (cursor < tail.length && positions.get(tail[cursor]!.info.id)! < position) result.push(tail[cursor++]!)
        result.push(row)
      }
      while (cursor < tail.length) result.push(tail[cursor++]!)
      const anchorID = part?.anchor_id
      const projectedAnchorIndex = anchorID ? result.findIndex((message) => message.info.id === anchorID) : -1
      if (projectedAnchorIndex >= 0) {
        result[projectedAnchorIndex] = await projectCompactionAnchor(result[projectedAnchorIndex]!)
      }
    }
    // The input stream is newest first. A checkpoint may move or cover its first row.
    return { messages: result, inputHistory: inputHistory ?? result, newest: sources.values().next().value?.info }
  }

  return { filterCompacted, compactedHistory }
}
