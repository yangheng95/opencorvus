import { diffArrays } from "diff"

// Bound the search for a minimal edit script. Large reorders are better
// delivered as a fresh snapshot than computed on the shared input thread.
const MAX_EDIT_DISTANCE = 256

function treeLines(tree: string) {
  return tree.length ? tree.split(/\r?\n/) : []
}

export function computeAccessibilityDiff(
  previous: string | undefined,
  current: string,
  options: { forceFull?: boolean; maxChangeRatio?: number } = {},
) {
  const lines = treeLines(current)
  const totalLines = lines.length
  const full = (addedLines = totalLines, removedLines = 0) =>
    ({ kind: "full" as const, content: current, addedLines, removedLines, totalLines })
  if (options.forceFull || previous === undefined) return full()

  const before = treeLines(previous)
  if (!totalLines && before.length) return full(0, before.length)
  const changes = diffArrays(before, lines, { maxEditLength: MAX_EDIT_DISTANCE })
  if (!changes) return full()

  const removed = new Set<string>()
  let addedLines = 0
  let removedLines = 0
  for (const change of changes) {
    if (change.added) addedLines += change.value.length
    if (change.removed) {
      removedLines += change.value.length
      for (const line of change.value) removed.add(line)
    }
  }
  if (!addedLines && !removedLines) {
    return { kind: "diff" as const, content: "(no structural accessibility changes)", addedLines, removedLines, totalLines }
  }
  if (Math.max(addedLines, removedLines) / Math.max(before.length, totalLines) > (options.maxChangeRatio ?? 0.6)) {
    return full(addedLines, removedLines)
  }

  // Keep the intervening unchanged rows between the two ends of a move.
  // Without those anchors identical labels could be placed under the wrong parent.
  const moved = new Set<string>()
  for (const change of changes) {
    if (change.added) for (const line of change.value) if (removed.has(line)) moved.add(line)
  }
  const isMove = (change: (typeof changes)[number]) =>
    (change.added || change.removed) && change.value.some((line) => moved.has(line))
  const from = changes.findIndex(isMove)
  const to = changes.findLastIndex(isMove)
  const hunks: string[] = []
  let oldLine = 0
  let newLine = 0
  let oldStart = 0
  let newStart = 0
  let body: string[] = []
  function flush() {
    if (!body.length) return
    const oldCount = oldLine - oldStart
    const newCount = newLine - newStart
    hunks.push(`@@ -${oldStart + Number(oldCount > 0)},${oldCount} +${newStart + Number(newCount > 0)},${newCount} @@`, body.join("\n"))
    body = []
  }
  for (const [index, change] of changes.entries()) {
    if (change.added || change.removed || (from < index && index < to)) {
      if (!body.length) {
        oldStart = oldLine
        newStart = newLine
      }
      const prefix = change.added ? "+ " : change.removed ? "- " : "  "
      for (const line of change.value) body.push(prefix + line)
    } else {
      flush()
    }
    if (!change.added) oldLine += change.value.length
    if (!change.removed) newLine += change.value.length
  }
  flush()
  const content = hunks.join("\n")
  if (moved.size && content.length > current.length && totalLines > MAX_EDIT_DISTANCE) return full(addedLines, removedLines)
  return { kind: "diff" as const, content, addedLines, removedLines, totalLines }
}
