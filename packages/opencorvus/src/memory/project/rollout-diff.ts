import * as SessionRolloutMemory from "../rollout-summary-facts"
import type { ConsolidatedRolloutRef } from "./contracts"

export interface RolloutConsolidationDiff {
  added: SessionRolloutMemory.ConsolidationSnapshotItem[]
  updated: SessionRolloutMemory.ConsolidationSnapshotItem[]
  removed: ConsolidatedRolloutRef[]
  hasChanges: boolean
}

export function computeRolloutDiff(
  previous: readonly ConsolidatedRolloutRef[],
  current: readonly SessionRolloutMemory.ConsolidationSnapshotItem[],
): RolloutConsolidationDiff {
  const prevMap = new Map(previous.map((item) => [item.sessionID, item]))
  const currMap = new Map(current.map((item) => [item.sessionID, item]))
  const added: SessionRolloutMemory.ConsolidationSnapshotItem[] = []
  const updated: SessionRolloutMemory.ConsolidationSnapshotItem[] = []
  const removed: ConsolidatedRolloutRef[] = []

  for (const item of current) {
    const old = prevMap.get(item.sessionID)
    if (!old) added.push(item)
    else if (old.digest !== item.digest) updated.push(item)
  }
  for (const old of previous) {
    if (!currMap.has(old.sessionID)) removed.push(old)
  }

  return {
    added,
    updated,
    removed,
    hasChanges: added.length > 0 || updated.length > 0 || removed.length > 0,
  }
}
