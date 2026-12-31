import type { imageExtension } from "@opencorvus-ai/util/document-image"
import { markdownResourceReference } from "../services/artifact-export"
import type { FileUploadResult } from "../services/file-workbench"
import { parentProjectPath, pathWithForwardSeparators } from "./server-path"
import { validateProjectReference } from "./markdown-edits"

export function markdownImageTarget(path: string, directory: string, id: string, ext: ReturnType<typeof imageExtension>) {
  validateProjectReference(path)
  if (!directory.trim() || !/^[a-z0-9-]+$/i.test(id) || !/^(png|jpg|webp)$/.test(ext)) throw new RangeError("invalid-target")
  const parent = parentProjectPath(path, directory)
  const name = "image-" + id + "." + ext
  return { parent, name, path: parent ? parent + "/" + name : name, directory }
}

export function imageReferences(targets: readonly { name: string; path: string; bytes: number; directory?: string }[],
  receipts: readonly FileUploadResult[], revision: number, current: number) {
  if (!Array.isArray(receipts) || !targets.length || targets.length !== receipts.length ||
      receipts.some(file => !file || typeof file.name !== "string") || new Set(receipts.map(file => file.name)).size !== targets.length ||
      new Set(targets.map(file => file.name)).size !== targets.length) throw new Error("invalid-receipt")
  const references = targets.map(target => {
    const file = receipts.find(item => item.name === target.name)
    const receivedPath = file ? (target.directory ? pathWithForwardSeparators(file.path, target.directory) : file.path) : ""
    if (!file || receivedPath !== target.path || file.bytes !== target.bytes) throw new Error("invalid-receipt")
    return "!" + markdownResourceReference(file.name, encodeURIComponent(file.name))
  })
  if (revision !== current) throw new Error("stale-revision")
  return references
}
