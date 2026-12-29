import fs from "node:fs/promises"
import { Ripgrep } from "../file/ripgrep"
import { Tool } from "./tool"

export async function collectSearchFiles(ctx: Tool.Context, cwd: string, glob: string[], cap: number) {
  const cwdStat = await fs.stat(cwd).catch((error: NodeJS.ErrnoException) => {
    if (error?.code === "ENOENT") return undefined
    throw error
  })
  if (cwdStat && !cwdStat.isDirectory()) {
    const err = new Error(`ENOTDIR: Path is not a directory: '${cwd}'`) as NodeJS.ErrnoException
    err.code = "ENOTDIR"
    throw err
  }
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
  const hasMore = end < total
  if (!total) return { hasMore, notice: "No files found" }
  const narrow = " Narrow the path or pattern."
  if (!shown) {
    const bound = capped ? `within the scan limit of ${total} files.${narrow}` : `(total ${unit}: ${total})`
    return { hasMore, notice: `No ${unit} at offset=${offset} ${bound}` }
  }
  if (!offset && !hasMore && !capped) return { hasMore, notice: "" }
  const hint = end < total ? ` Pass offset=${end} for the next page.` : capped ? narrow : ""
  const bound = capped ? `within the first ${total} files scanned` : `of ${total}`
  return { hasMore, notice: `Showing ${unit} ${offset + 1}..${end} ${bound}.${hint}` }
}
