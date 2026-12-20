import path from "node:path"
import fs from "node:fs/promises"

export async function writeText(root: string, files: string[], relativePath: string, content: string): Promise<void> {
  const absolute = path.join(root, relativePath)
  await fs.mkdir(path.dirname(absolute), { recursive: true })
  await fs.writeFile(absolute, content, "utf8")
  files.push(relativePath.replaceAll(path.sep, "/"))
}

export async function readOptional(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""
    throw error
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

export async function hasAllFiles(root: string, files: string[]): Promise<boolean> {
  for (const file of files) {
    if (!(await exists(path.join(root, file)))) return false
  }
  return true
}
