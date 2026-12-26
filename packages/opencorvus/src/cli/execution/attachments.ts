import { LOCAL_DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { splitCommandArgs } from "../argv"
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
      if (!target.remote && !(await stat(full).catch(() => undefined))) throw new Error(t("noFile", { path: ref.path }))
      const directory = ref.path.endsWith("/")
      if (directory && ref.start) throw new Error(t("badFile", { id: ref.path }))
      const mime = target.remote ? (directory ? LOCAL_DIRECTORY_REFERENCE_MIME : "text/plain") : await runFileMime(full)
      if (directory && mime !== LOCAL_DIRECTORY_REFERENCE_MIME) throw new Error(t("badFile", { id: ref.path }))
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
  target: Target, files: string[], images: string[], signal: AbortSignal,
): Promise<FilePartInput[]> {
  const { parts, uploads } = await inspectAttachments(target, files, images, signal)
  return [...parts, ...await uploadBufferAttachments(target, uploads, signal)]
}

export async function inspectAttachments(
  target: Target,
  files: string[],
  images: string[],
  signal: AbortSignal,
) {
  const uploads: Upload[] = []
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
    uploads.push({ filename, mime, bytes: await readFile(source, { signal }) })
  }
  return { parts, uploads }
}

type Upload = { filename: string; mime: string; bytes: Uint8Array }

export async function uploadBufferAttachments(target: Target, items: readonly Upload[], signal: AbortSignal) {
  const parts: FilePartInput[] = []
  for (const { bytes, filename, mime } of items) {
    signal.throwIfAborted()
    const body = new Blob([new Uint8Array(bytes)], { type: mime })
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

/** Only a single existing absolute file can be interpreted as a local drop. */
export async function droppedFile(text: string) {
  if (/[\r\n\0]/.test(text)) return
  let file = text.trim()
  if (!path.isAbsolute(file) || file.includes("\\ ")) {
    try {
      const words = splitCommandArgs(file)
      if (words.length !== 1) return
      file = words[0]!
    } catch {
      return
    }
  }
  if (!path.isAbsolute(file) || (process.platform === "win32" && /^(?:\\\\|\/\/)/.test(file))) return
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile()) return
  return {
    kind: "file" as const,
    path: file,
    filename: path.basename(file),
    mime: await runFileMime(file),
    size: info.size,
  }
}

/** Only the positional text is parsed. The stdin suffix is always literal. */
export async function prepareInput(target: Target, prompt: string, extra: FilePartInput[], stdin = "") {
  return { text: [prompt, stdin].filter(Boolean).join("\n"), files: [...extra, ...(await references(target, prompt))] }
}
