import { decodeText, TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { isZipArchive } from "@opencorvus-ai/util/zip-archive"
import { officeFormat } from "./office-file"

/** Viewing capabilities describe the original bytes. Only an editor receipt can grant writes. */
export function classifyResource(filename: string, mime?: string) {
  const type = mime?.split(";", 1)[0]?.trim().toLowerCase() ?? ""
  const generic = !type || type === "application/octet-stream"
  const office = officeFormat(filename, type)
  const pdf = type === "application/pdf" || (generic && /\.pdf(?:$|[?#])/i.test(filename))
  const image = type.startsWith("image/") || (generic && /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)(?:$|[?#])/i.test(filename))
  const media = type.startsWith("audio/") || (generic && /\.(mp3|wav|ogg|m4a|flac|aac|opus)(?:$|[?#])/i.test(filename))
    ? "audio" as const
    : type.startsWith("video/") || (generic && /\.(mp4|webm|mov|m4v|ogv)(?:$|[?#])/i.test(filename))
      ? "video" as const : undefined
  const kind = office ? "office" : isZipArchive(type, filename) ? "zip" : image ? "image" :
    !pdf && !media && isDecodableText(type || "application/octet-stream", filename) ? "text" : "binary"
  const svg = kind === "image" && (type === "image/svg+xml" || (generic && /\.svg(?:$|[?#])/i.test(filename)))
  return {
    kind, office, pdf: kind === "binary" && pdf, media: kind === "binary" ? media : undefined,
    canReadText: kind === "text" || svg,
    canPreview: kind !== "binary" || pdf || !!media,
  } as const
}

export function decodeResourceText(bytes: Uint8Array, mime?: string) {
  try {
    return { status: "decoded", text: decodeText(bytes, mime) } as const
  } catch (error) {
    if (!(error instanceof TextDecodingError)) throw error
    return { status: "decoding-error", encoding: error.encoding, error } as const
  }
}
