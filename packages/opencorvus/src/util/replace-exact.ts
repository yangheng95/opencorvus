function matchOffset(content: string, oldString: string, replaceAll: boolean) {
  const index = content.indexOf(oldString)
  if (index === -1 || !oldString) {
    throw new Error(
      "Could not find oldString in the file. Read the file to verify the exact lines and surrounding context.",
    )
  }
  if (!replaceAll && content.lastIndexOf(oldString) !== index) {
    throw new Error("Found multiple matches for oldString. Provide more surrounding context to make the match unique.")
  }
  return index
}

export function replaceExact(content: string, oldString: string, newString: string, replaceAll = false): string {
  if (oldString === newString) {
    throw new Error("No changes to apply: oldString and newString are identical.")
  }

  const index = matchOffset(content, oldString, replaceAll)
  // A string replacement template would interpret $&, $$ and related sequences.
  if (replaceAll) return content.replaceAll(oldString, () => newString)
  return content.substring(0, index) + newString + content.substring(index + oldString.length)
}

function isSplitCrlfBoundary(content: string, start: number, needle: string): boolean {
  if (needle.startsWith("\n") && start > 0 && content[start - 1] === "\r") return true
  if (needle.endsWith("\r") && content[start + needle.length] === "\n") return true
  return false
}

function findWholeLiteralMatches(content: string, needle: string, all: boolean): number[] {
  if (!needle) return []
  const matches: number[] = []
  let from = 0
  while (from <= content.length - needle.length) {
    const index = content.indexOf(needle, from)
    if (index === -1) break
    if (isSplitCrlfBoundary(content, index, needle)) {
      from = index + 1
      continue
    }
    matches.push(index)
    if (!all && matches.length === 2) {
      throw new Error("Found multiple matches for oldString. Provide more surrounding context to make the match unique.")
    }
    from = index + (all ? needle.length : 1)
  }
  return matches
}

/** A literal match wins even if another block has the same logical lines,
 * while keeping CRLF sequences indivisible at match boundaries. */
export function replaceEditSpan(
  content: string,
  oldText: string,
  replacement: string,
  defaultEnding: string,
  all = false,
) {
  const literalMatches = findWholeLiteralMatches(content, oldText, all)
  const literal = literalMatches.length > 0
  let spans: Array<{ start: number; end: number }>
  if (literal) {
    spans = literalMatches.map((start) => ({ start, end: start + oldText.length }))
  } else {
    const text = content.replace(/\r\n|\r/g, "\n")
    const needle = oldText.replace(/\r\n|\r/g, "\n")
    const matches = findWholeLiteralMatches(text, needle, all)
    if (!matches.length) throw new Error(
      "Could not find oldString in the file. Read the file to verify the exact lines and surrounding context.",
    )
    let logical = 0
    let physical = 0
    const originalOffset = (offset: number) => {
      while (logical < offset) {
        if (content.startsWith("\r\n", physical)) physical++
        physical++
        logical++
      }
      return physical
    }
    spans = matches.map((cursor) => ({ start: originalOffset(cursor), end: originalOffset(cursor + needle.length) }))
  }
  const parts: string[] = []
  let previous = 0
  let ending = defaultEnding
  let lineEnd = -1
  const breaks = /\r\n|\r|\n/g
  for (const { start, end } of spans) {
    // Spans are ordered. Keep the last physical terminator for an
    // unterminated final line, including when a span crossed several lines.
    while (lineEnd < start) {
      const next = breaks.exec(content)
      lineEnd = next?.index ?? content.length
      if (next) ending = next[0]
    }
    parts.push(content.slice(previous, start), replacement.replace(/\r\n|\r|\n/g, ending))
    previous = end
  }
  const result = parts.join("") + content.slice(previous)
  if (result === content) throw new Error("No changes to apply: oldString and newString are identical.")
  return result
}
