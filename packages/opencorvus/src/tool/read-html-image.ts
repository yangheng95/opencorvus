import { base64ToUint8 } from "@opencorvus-ai/transport-protocol"
import { documentImageData, imageExtension, validateImageDimensions } from "@opencorvus-ai/util/document-image"
import { decodeText } from "@opencorvus-ai/util/text-decoding"
import { parse, type DefaultTreeAdapterMap } from "parse5"
import { openRegionImage } from "./read-image-region"

/** Visit static elements in document order. Images in comments, script text
 * and inert template contents are not part of the displayed document. */
function imageSource(html: string, position: number) {
  const stack: DefaultTreeAdapterMap["node"][] = [parse(html, { scriptingEnabled: false })]
  let count = 0
  while (stack.length) {
    const node = stack.pop()!
    if ("tagName" in node && node.tagName === "img" && ++count === position)
      return node.attrs.find(attr => attr.name === "src")?.value.trim() ?? ""
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!)
    }
  }
  throw new RangeError(`HTML image ${position} is outside the document's ${count} img elements`)
}

export async function embeddedHtmlImage(document: Buffer, mime: string, position: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const src = imageSource(decodeText(document, mime), position)
  try {
    const data = documentImageData(src)
    const bytes = Buffer.from(base64ToUint8(data.base64).buffer)
    const ext = imageExtension(data.mime, bytes.length, bytes)
    const { info } = await openRegionImage(bytes)
    validateImageDimensions(info.width, info.height)
    signal.throwIfAborted()
    return { bytes, ext, mime: data.mime }
  } catch (cause) {
    signal.throwIfAborted()
    throw new Error(`HTML image ${position} requires an embedded PNG, JPEG or WebP data URL within document limits`, { cause })
  }
}
