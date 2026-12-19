/** Preserve Git quoting, mode, /dev/null and end-of-file markers verbatim. */
export interface UnifiedHunk {
  preamble: string
  header: string
  oldStart: number
  newStart: number
  lines: string[]
}

export function parseUnifiedHunks(patch: string): UnifiedHunk[] {
  const hunks: UnifiedHunk[] = []
  let preamble = ""
  let current: UnifiedHunk | undefined
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      preamble = ""
      current = undefined
    }
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (match) {
      current = { preamble, header: line, oldStart: Number(match[1]), newStart: Number(match[2]), lines: [] }
      hunks.push(current)
    } else if (!current) preamble += line + "\n"
    else if (line) current.lines.push(line)
  }
  return hunks
}

export function buildSingleHunkPatch(filePath: string, hunk: UnifiedHunk): string {
  const quote = (prefix: string) => JSON.stringify(prefix + "/" + filePath)
  const header = hunk.preamble.includes("--- ") ? hunk.preamble : "--- " + quote("a") + "\n+++ " + quote("b") + "\n"
  return header + [hunk.header, ...hunk.lines].join("\n") + "\n"
}
