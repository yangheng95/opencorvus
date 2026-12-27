export const combinedHeader = /^@@@ -\d+(?:,\d+)? -\d+(?:,\d+)? \+\d+(?:,\d+)? @@@/m

/** Compare the first parent (ours) to the result for two-parent Git conflicts. */
export function reconstructUnifiedPatchSides(patch: string): { before: string; after: string } | null {
  if (!patch) return null
  const rawLines = patch.split(/\r?\n/)
  const beforeLines: string[] = []
  const afterLines: string[] = []
  let columns = 0
  let beforeNoNewline = false
  let afterNoNewline = false
  let lastSide: "context" | "del" | "add" | null = null

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!
    if (line.startsWith("@@ ") || combinedHeader.test(line)) {
      columns = line.startsWith("@@@") ? 2 : 1
      lastSide = null
      continue
    }
    if (!columns) continue
    if (line === "\\ No newline at end of file") {
      if (lastSide === "del") beforeNoNewline = true
      else if (lastSide === "add") afterNoNewline = true
      else if (lastSide === "context") {
        beforeNoNewline = true
        afterNoNewline = true
      }
      continue
    }
    if (line === "" && i === rawLines.length - 1) continue
    const prefix = line.slice(0, columns)
    // A deletion has no result line. A space beside '-' belongs only to the other parent.
    if (columns === 2 && prefix === " -") {
      lastSide = null
      continue
    }
    const marker = prefix[0]
    const body = line.slice(columns)
    if (marker === " ") {
      beforeLines.push(body)
      afterLines.push(body)
      lastSide = "context"
    } else if (marker === "-") {
      beforeLines.push(body)
      lastSide = "del"
    } else if (marker === "+") {
      afterLines.push(body)
      lastSide = "add"
    }
  }
  if (!columns) return null
  const format = (lines: string[], noNewline: boolean) =>
    lines.length === 0 ? "" : lines.join("\n") + (noNewline ? "" : "\n")
  return {
    before: format(beforeLines, beforeNoNewline),
    after: format(afterLines, afterNoNewline),
  }
}
