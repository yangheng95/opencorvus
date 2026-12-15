import { createHash } from "node:crypto"
import { lstat } from "node:fs/promises"
import path from "node:path"

export const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** Nearest existing directory for staging. A linked parent can address another project. */
export async function existingRewindDirectory(file: string, checked?: Set<string>) {
  let parent = path.parse(file).root
  for (const name of file.slice(parent.length).split(path.sep).slice(0, -1)) {
    parent = path.join(parent, name)
    if (checked?.has(parent)) continue
    try {
      if (!(await lstat(parent)).isDirectory()) return
      checked?.add(parent)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") return path.dirname(parent)
      if (code === "ENOTDIR") return
      throw error
    }
  }
  return parent
}
