const MAX_IMAGE_BYTES = 16 * 1024 * 1024

/** Data URLs shared by standalone document export and attachment reads. */
export function documentImageData(data: string) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})(?:#.*)?$/.exec(data)
  if (!match || match[2]!.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new Error("invalid-image")
  return { mime: match[1]!, base64: match[2]! }
}

export function imageExtension(type: string, bytes: number, header: Uint8Array) {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_IMAGE_BYTES) throw new RangeError("image-size")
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
