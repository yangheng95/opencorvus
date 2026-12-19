import path from "node:path"
import { pathToFileURL } from "node:url"
import { readFile, stat } from "node:fs/promises"
import type { FilePartInput } from "@opencorvus-ai/sdk"
import { runFileMime } from "../cmd/run-file"
import { runRequest } from "../cmd/run-client"
import type { Target } from "./target"

export async function attachments(target: Target, files: string[], images: string[]): Promise<FilePartInput[]> {
  const parts: FilePartInput[] = []
  for (const name of [...files, ...images]) {
    const source = path.resolve(target.remote ? process.cwd() : target.directory, name)
    const entry = await stat(source).catch(() => undefined)
    if (!entry) throw new Error("File not found: " + name)
    const filename = path.basename(source)
    const mime = await runFileMime(source)
    if (images.includes(name) && !mime.startsWith("image/")) throw new Error("Expected an image: " + name)
    if (!target.remote) {
      parts.push({ type: "file", filename, mime, url: pathToFileURL(source).href })
      continue
    }
    if (!entry.isFile()) throw new Error("Remote uploads require a regular file: " + name)
    const body = new Blob([new Uint8Array(await readFile(source))], { type: mime })
    const stored = await runRequest(
      "attachment.create",
      target.sdk.attachment.create(
        { filename, body },
        {
          headers: { "Content-Type": mime },
        },
      ),
    )
    parts.push({ type: "file", filename: stored.filename, mime: stored.mime, url: stored.url })
  }
  return parts
}
