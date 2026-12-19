import { crc32, deflateRawSync, deflateSync } from "node:zlib"

// Small, fixed set of ASCII filenames. Store sizes in the local records as
// well as the central directory so readers can stream the archive.
export function extensionZip(files: Record<string, Buffer>) {
  const entries: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [name, data] of Object.entries(files)) {
    const filename = Buffer.from(name)
    const compressed = deflateRawSync(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(33, 12) // 1980-01-01
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(filename.length, 26)
    entries.push(local, filename, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(0x0314, 4)
    local.copy(central, 6, 4)
    central.writeUInt32LE(0o100600 * 65536, 38)
    central.writeUInt32LE(offset, 42)
    directory.push(central, filename)
    offset += local.length + filename.length + compressed.length
  }
  const index = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(directory.length / 2, 8)
  end.writeUInt16LE(directory.length / 2, 10)
  end.writeUInt32LE(index.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...entries, index, end])
}

function chunk(name: string, data: Buffer) {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(name, 4)
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

// Draw a raven in a rounded square. Supersample the same mark at each
// toolbar resolution, with unfiltered RGBA scanlines and standard PNG chunks.
export function extensionIcon(size: number) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size)
  header.writeUInt32BE(size, 4)
  header.set([8, 6], 8)
  const stride = 1 + 4 * size
  const pixels = Buffer.alloc(size * stride)
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const rgb = [0, 0, 0]
      let alpha = 0
      for (let i = 0; i < 16; i++) {
        const x = (col + ((i % 4) + 0.5) / 4) / size
        const y = (row + (Math.floor(i / 4) + 0.5) / 4) / size
        if (Math.hypot(Math.max(0, Math.abs(x - 0.5) - 0.25), Math.max(0, Math.abs(y - 0.5) - 0.25)) > 0.25) continue
        const eye = Math.hypot(x - 0.59, y - 0.365) < 0.052
        const head = Math.hypot(x - 0.48, y - 0.45) < 0.247
        const neck = y >= 0.4 && y + x * 0.45 < 0.925 && x > 0.37 - 0.32 * y && x < 0.78 - 0.23 * y
        const beak = x > 0.6 && y > 0.34 + (x - 0.6) * 0.45 && y < 0.54 - (x - 0.6) * 0.27
        const color = eye
          ? [18, 33, 55]
          : beak
            ? [112, 233, 208]
            : head || neck
              ? [245, 251, 255]
              : [19, 36 + 32 * y, 62 + 40 * x]
        for (let c = 0; c < 3; c++) rgb[c] += color[c]
        alpha++
      }
      if (alpha)
        pixels.set(
          [...rgb.map((v) => Math.round(v / alpha)), Math.round((alpha * 255) / 16)],
          row * stride + 1 + col * 4,
        )
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}
