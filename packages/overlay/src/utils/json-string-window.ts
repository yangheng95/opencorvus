// A live JSON argument is a prefix, not a document. Decode only complete
// escape tokens once. Never repair the document or manufacture a value.
const escapeToken = /\\(?:["\\/bfnrt]|u[\da-fA-F]{4})/g

export function jsonStringWindow(input: string, limit: number, end = input.length): { raw: string; readable: string } {
  // A fixed end refers to the received prefix, including any unfinished escape.
  const source = input.slice(0, end)
  const start = Math.max(0, source.length - limit)
  const raw = source.slice(start)
  // An escape spans at most six code units. If the cut intersects one,
  // skip its suffix instead of displaying its digits or decoding it twice.
  let offset = start
  if (start > 0) {
    let left = Math.max(0, start - 5)
    let first = left
    while (first > 0 && source[first - 1] === "\\") first--
    left += (left - first) % 2
    const edge = source.slice(left, start + 5)
    for (const match of edge.matchAll(escapeToken)) {
      const slash = left + match.index
      if (slash < start && slash + match[0].length > start) offset = slash + match[0].length
    }
  }
  const readable = source.slice(offset)
    .replace(escapeToken, (token) => JSON.parse('"' + token + '"'))
    .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "")
  return { raw, readable }
}
