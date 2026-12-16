/** Keep file offsets separate from line hits and from a bounded scan. */
export function searchPage(unit: "files" | "matches", offset: number, shown: number, total: number, capped = false) {
  const end = offset + shown
  const truncated = end < total || capped
  if (!total) return { truncated, notice: "No files found" }
  const narrow = " Narrow the path or pattern."
  if (!shown) {
    const bound = capped ? `within the scan limit of ${total} files.${narrow}` : `(total ${unit}: ${total})`
    return { truncated, notice: `No ${unit} at offset=${offset} ${bound}` }
  }
  if (!offset && !truncated) return { truncated, notice: "" }
  const hint = end < total ? ` Pass offset=${end} for the next page.` : capped ? narrow : ""
  return { truncated, notice: `Showing ${unit} ${offset + 1}..${end} of ${total}${capped ? "+" : ""}.${hint}` }
}
