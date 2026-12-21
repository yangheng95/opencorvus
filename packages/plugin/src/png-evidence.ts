import { crc32, inflateSync } from "node:zlib"

type RasterPass = readonly [x: number, y: number, dx: number, dy: number]

/** Verify the full Portable Network Graphics raster, including all Adam7 passes and palette indices. */
export function decodePngEvidence(bytes: Buffer) {
  if (!bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new Error("invalid signature")
  const chunks: Buffer[] = []
  let paletteSize = 0
  let end = false
  let closedData = false
  for (let at = 8; at < bytes.length; ) {
    if (at + 12 > bytes.length) throw new Error("incomplete PNG chunk header")
    const length = bytes.readUInt32BE(at)
    const name = bytes.toString("latin1", at + 4, at + 8)
    const next = at + 12 + length
    if (next > bytes.length || !/^[a-zA-Z]{4}$/.test(name)) throw new Error("incomplete chunk")
    if (crc32(bytes.subarray(at + 4, next - 4)) !== bytes.readUInt32BE(next - 4))
      throw new Error(`invalid ${name} checksum`)
    if (at === 8 && name !== "IHDR") throw new Error("missing image header")
    if (chunks.length && name !== "IDAT") closedData = true
    switch (name) {
      case "IHDR":
        if (at !== 8 || length !== 13) throw new Error("invalid image header")
        break
      case "PLTE":
        if (chunks.length || paletteSize || !length || length % 3 || length > 768) throw new Error("invalid palette")
        paletteSize = length / 3
        break
      case "IDAT":
        if (closedData) throw new Error("nonconsecutive image data")
        chunks.push(bytes.subarray(at + 8, next - 4))
        break
      case "IEND":
        if (length || next !== bytes.length) throw new Error("invalid end marker")
        end = true
        break
      default:
        if (name[0] === name[0]!.toUpperCase()) throw new Error(`unknown critical chunk ${name}`)
    }
    at = next
  }
  if (!end || !chunks.length) throw new Error("missing raster data or end marker")
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20)
  const depth = bytes[24]!,
    color = bytes[25]!,
    interlace = bytes[28]!
  const channels = [1, 0, 3, 1, 2, 0, 4][color]
  if (!channels || !width || !height || width * height > 100_000_000 || bytes[26] || bytes[27] || interlace > 1)
    throw new Error("unsupported raster geometry or encoding")
  if (
    ![1, 2, 4, 8, 16].includes(depth) ||
    (depth < 8 && color !== 0 && color !== 3) ||
    (color === 3 && (depth > 8 || !paletteSize || paletteSize > 2 ** depth)) ||
    (paletteSize && (color === 0 || color === 4))
  )
    throw new Error("invalid pixel encoding")

  const passes: readonly RasterPass[] = interlace
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]]
  const bits = channels * depth
  const stride = Math.ceil(bits / 8)
  const layouts = passes
    .map(([x, y, dx, dy]) => {
      const columns = Math.ceil((width - x) / dx),
        rows = Math.ceil((height - y) / dy)
      return { columns, rows, size: Math.ceil((columns * bits) / 8) }
    })
    .filter((pass) => pass.columns > 0 && pass.rows > 0)
  const expected = layouts.reduce((sum, pass) => sum + (pass.size + 1) * pass.rows, 0)
  const data = inflateSync(Buffer.concat(chunks), { maxOutputLength: expected })
  if (data.length !== expected) throw new Error("incomplete raster")
  let offset = 0,
    pixels = 0
  for (const { columns, rows, size } of layouts) {
    let previous: Uint8Array = Buffer.alloc(size)
    for (let y = 0; y < rows; y++) {
      const filter = data[offset++]!
      if (filter > 4) throw new Error("invalid scanline filter")
      const row = data.subarray(offset, offset + size)
      offset += size
      for (let i = 0; filter && i < size; i++) {
        const left = i >= stride ? row[i - stride]! : 0
        const above = previous[i]!
        const diagonal = i >= stride ? previous[i - stride]! : 0
        const predictor =
          filter === 1
            ? left
            : filter === 2
              ? above
              : filter === 3
                ? Math.floor((left + above) / 2)
                : paeth(left, above, diagonal)
        row[i] = (row[i]! + predictor) & 255
      }
      if (color === 3) {
        for (let x = 0; x < columns; x++) {
          const bit = x * depth
          const index = (row[bit >> 3]! >> (8 - depth - (bit % 8))) & ((1 << depth) - 1)
          if (index >= paletteSize) throw new Error("invalid palette index")
        }
      }
      previous = row
      pixels += columns
    }
  }
  if (pixels !== width * height) throw new Error("raster does not cover the declared image")
  return { width, height, pixels, interlaced: interlace === 1, indexed: color === 3 }
}

function paeth(left: number, above: number, diagonal: number) {
  const p = left + above - diagonal
  const a = Math.abs(p - left),
    b = Math.abs(p - above),
    c = Math.abs(p - diagonal)
  return a <= b && a <= c ? left : b <= c ? above : diagonal
}
