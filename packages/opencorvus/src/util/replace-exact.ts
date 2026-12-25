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

/** A literal match wins even if another block has the same logical lines.
 * Translate normalized offsets back into original code units in one pass. */
export function replaceEditSpan(
  content: string,
  oldText: string,
  replacement: string,
  defaultEnding: string,
  all = false,
) {
  const literal = content.includes(oldText)
  const text = literal ? content : content.replaceAll("\r\n", "\n")
  const needle = literal ? oldText : oldText.replaceAll("\r\n", "\n")
  const first = matchOffset(text, needle, all)
  let logical = 0
  let physical = 0
  function originalOffset(offset: number) {
    if (literal) return offset
    while (logical < offset) {
      if (content.startsWith("\r\n", physical)) physical++
      physical++
      logical++
    }
    return physical
  }
  const parts: string[] = []
  let previous = 0
  let newline = -1
  let finalLine = false
  for (let cursor = first; cursor >= 0; cursor = text.indexOf(needle, cursor + needle.length)) {
    const start = originalOffset(cursor)
    const end = originalOffset(cursor + needle.length)
    if (newline < start && !finalLine) {
      newline = content.indexOf("\n", start)
      finalLine = newline < 0
      if (finalLine) newline = content.lastIndexOf("\n", start)
    }
    const ending = newline < 0 ? defaultEnding : content[newline - 1] === "\r" ? "\r\n" : "\n"
    parts.push(content.slice(previous, start), replacement.replace(/\r?\n/g, ending))
    previous = end
    if (!all) break
  }
  const result = parts.join("") + content.slice(previous)
  if (result === content) throw new Error("No changes to apply: oldString and newString are identical.")
  return result
}
