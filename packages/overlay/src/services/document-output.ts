import { base64ToUint8 } from "@opencorvus-ai/transport-protocol"
import { bytesToArrayBuffer } from "../utils/binary"
import { documentOutputTree, standaloneDocument } from "../utils/document-output-tree"
import { imageExtension, validateImageDimensions } from "../utils/markdown-image-target"
import { renderDocumentOutput } from "./markdown-render"
import { documentHtmlFilename } from "./artifact-export"
import { copyRichText } from "./clipboard"
import { downloadBlob } from "./file-download"

export type DocumentOutputSource = {
  title: string
  markdown: string
  revision: number
  readImage?: (reference: string, signal: AbortSignal) => Promise<string>
}
export type OutputAction = "copy-rich" | "export-html" | "print"
type ImageFailure = { number: number; name: string }
export class OutputImageError extends Error {
  constructor(readonly resources: ImageFailure[]) { super("images") }
}

async function raster(reference: string, source: DocumentOutputSource, signal: AbortSignal) {
  let data: string
  if (reference.startsWith("data:")) data = reference
  else {
    if (!source.readImage || !reference || /^(?:[a-z][a-z\d+.-]*:|[\\/#?])|[\u0000-\u001f]/i.test(reference))
      throw new Error("untrusted-image")
    data = await source.readImage(reference, signal)
  }
  signal.throwIfAborted()
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})(?:#.*)?$/.exec(data)
  if (!match || match[2].length > Math.ceil(16 * 1024 * 1024 / 3) * 4) throw new Error("invalid-image")
  const bytes = base64ToUint8(match[2])
  imageExtension(match[1], bytes.byteLength, bytes)
  const bitmap = await createImageBitmap(new Blob([bytesToArrayBuffer(bytes)], { type: match[1] }))
  try {
    validateImageDimensions(bitmap.width, bitmap.height)
    return "data:" + match[1] + ";base64," + match[2]
  } finally {
    bitmap.close()
  }
}

export async function outputDocument(source: DocumentOutputSource, action: OutputAction, altOnly: boolean,
  locale: string, localeSeq: number, signal: AbortSignal) {
  let preparationFailure: unknown
  const prepare = async () => {
    try {
      const blocks = await renderDocumentOutput(source.markdown, source.revision, localeSeq, signal)
      signal.throwIfAborted()
      const tree = documentOutputTree(blocks)
      const verified = new Map<string, string>()
      const failures: ImageFailure[] = []
      if (!altOnly) {
        let number = 0
        for (const [reference, alt] of tree.images) {
          number++
          signal.throwIfAborted()
          try {
            verified.set(reference, await raster(reference, source, signal))
          } catch {
            signal.throwIfAborted()
            // Never put data payloads, credentials or private paths in feedback.
            const file = /^[a-z][a-z\d+.-]*:|^[\\/]/i.test(reference)
              ? "" : reference.split(/[?#]/)[0].split(/[\\/]/).pop()
            failures.push({ number, name: [alt, file && file !== alt ? file : ""].filter(Boolean).join(" · ") })
          }
        }
      }
      if (failures.length) throw new OutputImageError(failures)
      signal.throwIfAborted()
      return tree.output(verified, altOnly)
    } catch (error) {
      preparationFailure = error
      throw error
    }
  }
  if (action === "copy-rich") {
    try {
      await copyRichText(prepare)
      return "artifact.actions.copied"
    } catch (error) {
      throw preparationFailure ?? error
    }
  }
  const html = standaloneDocument(source.title, locale, await prepare())
  signal.throwIfAborted()
  if (action === "export-html") {
    const saved = await downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), documentHtmlFilename(source.title))
    return saved ? "artifact.actions.download_started" : "output.cancelled"
  }
  await printDocument(html, signal)
  return "output.requested"
}

async function printDocument(html: string, signal: AbortSignal) {
  const frame = document.createElement("iframe")
  frame.setAttribute("sandbox", "allow-same-origin allow-modals")
  frame.setAttribute("aria-hidden", "true")
  frame.tabIndex = -1
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;pointer-events:none"
  const loaded = Promise.withResolvers<void>()
  const cleanup = () => {
    signal.removeEventListener("abort", cleanup)
    frame.onload = frame.onerror = null
    frame.contentWindow?.removeEventListener("afterprint", cleanup)
    frame.remove()
    loaded.reject(new Error("print-frame-closed"))
  }
  signal.addEventListener("abort", cleanup, { once: true })
  try {
    frame.onload = () => loaded.resolve()
    frame.onerror = () => loaded.reject(new Error("print-load"))
    frame.srcdoc = html
    document.body.append(frame)
    await loaded.promise
    const doc = frame.contentDocument
    const target = frame.contentWindow
    if (!doc || !target || doc.URL !== "about:srcdoc") throw new Error("print-document")
    await Promise.all([doc.fonts.ready, ...Array.from(doc.images, image => image.decode())])
    signal.throwIfAborted()
    if (!frame.isConnected || frame.contentDocument !== doc || frame.contentWindow !== target) throw new Error("print-owner")
    target.addEventListener("afterprint", cleanup, { once: true })
    target.print()
  } catch (error) {
    cleanup()
    throw error
  }
}
