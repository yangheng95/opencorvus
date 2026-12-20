import path from "node:path"
import { pathToFileURL } from "node:url"
import { readFile, stat } from "node:fs/promises"
import type { FilePartInput } from "@opencorvus-ai/sdk"
import { runFileMime } from "../cmd/run-file"
import { runRequest } from "../cmd/run-client"
import type { Target } from "./target"
import { mentions } from "../interactive/composer"
import { t } from "../interactive/i18n"

/** Mentions name files on the target. Explicit -f/-i name files on the client. */
export async function references(target: Target, text: string): Promise<FilePartInput[]> {
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(target.directory)
  const paths = windows ? path.win32 : path.posix
  return Promise.all(
    mentions(text).map(async (ref) => {
      const full = paths.resolve(target.directory, ref.path)
      const relative = paths.relative(target.directory, full)
      if (
        paths.isAbsolute(ref.path) ||
        relative === ".." ||
        relative.startsWith(".." + paths.sep) ||
        paths.isAbsolute(relative) ||
        (ref.start !== undefined && (!ref.start || Number(ref.end) < Number(ref.start)))
      )
        throw new Error(t("badFile", { id: ref.path }))
      const url = pathToFileURL(full, { windows })
      if (ref.start) {
        url.searchParams.set("start", String(ref.start))
        url.searchParams.set("end", String(ref.end))
      }
      const mime = target.remote ? "text/plain" : await runFileMime(full)
      return {
        type: "file" as const,
        filename: paths.basename(full),
        url: url.href,
        mime,
        source: { type: "file" as const, path: full, text: ref.text },
      }
    }),
  )
}

export async function attachments(
  target: Target,
  files: string[],
  images: string[],
  signal: AbortSignal,
): Promise<FilePartInput[]> {
  const parts: FilePartInput[] = []
  for (const name of [...files, ...images]) {
    signal.throwIfAborted()
    const source = path.resolve(target.remote ? process.cwd() : target.directory, name)
    const entry = await stat(source).catch(() => undefined)
    if (!entry) throw new Error(t("noFile", { path: name }))
    const filename = path.basename(source)
    const mime = await runFileMime(source)
    if (images.includes(name) && !mime.startsWith("image/")) throw new Error(t("expectedImage", { path: name }))
    if (!target.remote) {
      parts.push({ type: "file", filename, mime, url: pathToFileURL(source).href })
      continue
    }
    if (!entry.isFile()) throw new Error(t("uploadFile", { path: name }))
    const body = new Blob([new Uint8Array(await readFile(source, { signal }))], { type: mime })
    const stored = await runRequest(
      "attachment.create",
      target.sdk.attachment.create(
        { filename, body },
        {
          signal,
          headers: { "Content-Type": mime },
        },
      ),
    )
    parts.push({ type: "file", filename: stored.filename, mime: stored.mime, url: stored.url })
  }
  return parts
}
