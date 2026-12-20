import { Ripgrep } from "../file/ripgrep"
import { Tool } from "./tool"

export async function collectSearchFiles(ctx: Tool.Context, cwd: string, glob: string[], cap: number) {
  const authority = Tool.requireExecutionAuthority(ctx)
  const input = { cwd, glob, signal: ctx.abort }
  const matches = authority.kind === "task"
    ? Ripgrep.filesForTask({ ...input, taskID: authority.taskID })
    : Ripgrep.filesForHost(input)
  const paths = new Set<string>()
  let capped = false
  for await (const file of matches) {
    if (paths.has(file)) continue
    if (paths.size === cap) {
      capped = true
      break
    }
    paths.add(file)
  }
  ctx.abort.throwIfAborted()
  return { files: [...paths], capped }
}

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
  const bound = capped ? `within the first ${total} files scanned` : `of ${total}`
  return { truncated, notice: `Showing ${unit} ${offset + 1}..${end} ${bound}.${hint}` }
}
