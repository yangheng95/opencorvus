import type { Part, ToolPart } from "@opencorvus-ai/sdk"
import fs from "node:fs"
import path from "node:path"
import { channelRuntimePaths } from "./runtime-paths"

const MAX_LENGTH = 3000

interface ImageAttachment {
  buffer: Buffer
  filename: string
  title: string
}

function extractToolImages(part: ToolPart): ImageAttachment[] {
  if (part.state.status !== "completed") return []
  const images: ImageAttachment[] = []
  for (const att of part.state.attachments ?? []) {
    if (att.type === "file" && att.mime?.startsWith("image/")) {
      const buffer = dataUrlToBuffer(att.url)
      if (buffer) {
        const ext = att.mime === "image/png" ? "png" : att.mime === "image/jpeg" ? "jpg" : "png"
        images.push({
          buffer,
          filename: att.filename ?? `screenshot.${ext}`,
          title: part.state.title,
        })
      }
    }
  }
  return images
}

export function formatResponse(parts: Part[]): { text: string; images: ImageAttachment[] } {
  const textLines: string[] = []
  const toolLines: string[] = []
  const images: ImageAttachment[] = []

  for (const part of parts) {
    if (part.type === "text") {
      textLines.push(part.text)
    } else if (part.type === "tool" && part.state.status === "completed") {
      toolLines.push(`*${part.tool}* - ${part.state.title}`)
      images.push(...extractToolImages(part))
    }
  }

  let text = textLines.join("\n") || "I received your message but didn't have a response."

  if (toolLines.length > 0) {
    text += "\n\n" + toolLines.join("\n")
  }

  if (text.length > MAX_LENGTH) {
    text = text.slice(0, MAX_LENGTH - 3) + "..."
  }

  return { text, images }
}

export function formatToolUpdate(part: ToolPart): { text?: string; images: ImageAttachment[] } {
  if (part.state.status !== "completed") return { images: [] }
  return { text: `*${part.tool}* - ${part.state.title}`, images: extractToolImages(part) }
}

function dataUrlToBuffer(url: string): Buffer | null {
  // Handle opencorvus:// file-backed screenshots
  if (url.startsWith("opencorvus://screenshot/")) {
    try {
      const rel = url.slice("opencorvus://screenshot/".length)
      if (!rel || rel.includes("\0") || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith("\\")) {
        return null
      }
      const screenshotsDir = path.resolve(channelRuntimePaths().data, "screenshots")
      const filepath = path.resolve(screenshotsDir, rel)
      const relative = path.relative(screenshotsDir, filepath)
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return null
      }
      const realRoot = fs.realpathSync(screenshotsDir)
      const realFile = fs.realpathSync(filepath)
      const realRelative = path.relative(realRoot, realFile)
      if (
        !realRelative ||
        realRelative === ".." ||
        realRelative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(realRelative)
      ) {
        return null
      }
      return fs.readFileSync(realFile)
    } catch {
      // A missing or unreadable screenshot produces the attachment parser's null result.
      return null
    }
  }
  const match = url.match(/^data:[^;]+;base64,(.+)$/)
  if (!match) return null
  return Buffer.from(match[1], "base64")
}
