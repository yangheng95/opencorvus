import { markdownResourceReference } from "../services/artifact-export"
import type { FileUploadResult } from "../services/file-workbench"
import { parentProjectPath, pathWithForwardSeparators } from "./server-path"
import { validateProjectReference } from "./markdown-edits"

export function imageExtension(type: string, bytes: number, header: Uint8Array) {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 16 * 1024 * 1024) throw new RangeError("image-size")
  const starts = (signature: number[], offset = 0) => signature.every((n, i) => n === header[i + offset])
  if (type === "image/png" && starts([137, 80, 78, 71, 13, 10, 26, 10])) return "png"
  if (type === "image/jpeg" && starts([255, 216, 255])) return "jpg"
  if (type === "image/webp" && starts([82, 73, 70, 70]) && starts([87, 69, 66, 80], 8)) return "webp"
  throw new TypeError("image-type")
}

export function validateImageDimensions(width: number, height: number) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) || width * height > 32_000_000)
    throw new RangeError("image-dimensions")
}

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
