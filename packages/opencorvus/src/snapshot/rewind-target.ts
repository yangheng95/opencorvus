import { lstat } from "node:fs/promises"
import path from "node:path"

/** A matching leaf under a replacement link can belong to a different project. */
export async function hasPlainParents(file: string, checked?: Set<string>) {
  let parent = path.parse(file).root
  for (const name of file.slice(parent.length).split(path.sep).slice(0, -1)) {
    parent = path.join(parent, name)
    if (checked?.has(parent)) continue
    try {
      if (!(await lstat(parent)).isDirectory()) return false
      checked?.add(parent)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") return true
      if (code === "ENOTDIR") return false
      throw error
    }
  }
  return true
}
