import { describe, expect, spyOn, test } from "bun:test"
import sharp, { type Metadata } from "sharp"
import { requireRuntimePackage } from "../src/runtime/package-require"
import { MODEL_IMAGE_BATCH_CONCURRENCY, prepareModelImageInput, prepareModelToolImage, readModelImageDimensions } from "../src/session/model-image-input"
import { withTimeout } from "../src/util/await-with-timeout"

const transparentTrackingPixelGif = Buffer.from(
  "R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICSAEAOw==",
  "base64",
)

describe("model image input preparation", () => {
  test("uses the decoded format for mislabeled pixels while retaining the source bytes", async () => {
    const bytes = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#a62f49" } }).png().toBuffer()
    const image = await prepareModelImageInput({ mime: "image/jpeg", bytes, source: "export.jpg" })
    expect({ mime: image.mime, bytes: image.bytes, format: image.dimensions?.format }).toEqual({
      mime: "image/png", bytes, format: "png",
    })
  })

  test("JPEG preserves adjacent red and blue rules through margin removal and rotation", async () => {
    const rules = Buffer.alloc(64 * 32 * 3, Buffer.from([239, 49, 51, 22, 128, 208]))
    const source = sharp(rules, { raw: { width: 64, height: 32, channels: 3 } })
    const jpeg = { quality: 98, chromaSubsampling: "4:4:4" }
    const padded = await source.clone().extend({ top: 16, bottom: 16, left: 16, right: 16, background: "white" })
      .jpeg(jpeg).toBuffer()
    const rotated = await source.clone().withMetadata({ orientation: 6 }).jpeg(jpeg).toBuffer()
    const crop = await prepareModelImageInput({ bytes: padded, mime: "image/jpeg", source: "legend.jpg" })
    const [tool] = await prepareModelToolImage({
      bytes: rotated, mime: "image/jpeg", source: "stripes.jpg", preserveFrame: true,
    })
    for (const [view, width, height] of [[crop, 64, 32], [tool!, 32, 64]] as const) {
      const { data, info } = await sharp(view.bytes).raw().toBuffer({ resolveWithObject: true })
      expect(info).toMatchObject({ width, height, channels: 3 })
      const colors = Array.from({ length: 64 }, (_, i) => {
        const offset = 3 * (width === 64 ? 16 * width + i : i * width + 16)
        return Math.sign(data[offset]! - data[offset + 2]!)
      })
      expect(colors).toEqual(Array.from({ length: 64 }, (_, i) => i % 2 ? -1 : 1))
    }
  })

  test.each(["4:4:4", "4:2:0"])("JPEG %s keeps its color sampling on resize and every long view", async chromaSubsampling => {
    const bytes = await sharp({ create: { width: 80, height: 800, channels: 3, background: "#167BD0" } })
      .jpeg({ chromaSubsampling }).toBuffer()
    const input = { bytes, mime: "image/jpeg", source: "guide.jpg", maxPixels: 4000 }
    const single = await prepareModelImageInput(input)
    const panels = await prepareModelToolImage(input)
    expect(panels).toHaveLength(4)
    const modes = await Promise.all([single, ...panels].map(async part => (await sharp(part.bytes).metadata()).chromaSubsampling))
    expect(modes).toEqual(Array(5).fill(chromaSubsampling))
  })

  test("lossless WebP keeps adjacent design colors through a crop and a metadata rotation", async () => {
    const pixels = Buffer.alloc(32 * 18 * 3, Buffer.from("06bb8ff25345235bd5facc68", "hex"))
    const artwork = sharp(pixels, { raw: { width: 32, height: 18, channels: 3 } })
    const padded = await artwork.clone().extend({ left: 4, right: 5, top: 6, bottom: 7, background: "white" })
      .webp({ lossless: true }).toBuffer()
    const cropped = await prepareModelImageInput({ mime: "image/webp", source: "palette.webp", bytes: padded })
    expect(cropped.dimensions).toEqual({ format: "webp", width: 32, height: 18 })
    expect(await sharp(cropped.bytes).raw().toBuffer()).toEqual(pixels)

    const rotated = await artwork.clone().withMetadata({ orientation: 6 }).webp({ lossless: true }).toBuffer()
    const [tool] = await prepareModelToolImage({ mime: "image/webp", source: "rotated.webp", bytes: rotated })
    expect(tool!.dimensions).toEqual({ format: "webp", width: 18, height: 32 })
    expect(await sharp(tool!.bytes).raw().toBuffer()).toEqual(await artwork.rotate(90).raw().toBuffer())
  })

  test("lossless WebP panels retain the exact solid color of each section after resizing", async () => {
    const colors = ["06bb8f", "f25345", "235bd5", "facc68"]
    const pixels = Buffer.concat(colors.map(color => Buffer.alloc(40 * 100 * 3, Buffer.from(color, "hex"))))
    const bytes = await sharp(pixels, { raw: { width: 40, height: 400, channels: 3 } }).webp({ lossless: true }).toBuffer()
    const panels = await prepareModelToolImage({ mime: "image/webp", source: "themes.webp", bytes, maxPixels: 1000 })
    const centers = await Promise.all(panels.map(async panel => {
      const { data, info } = await sharp(panel.bytes).raw().toBuffer({ resolveWithObject: true })
      const offset = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels
      return data.toString("hex", offset, offset + 3)
    }))
    expect(centers).toEqual(colors)
  })

  test("WebP resizing follows the first frame encoding for animated and lossy assets", async () => {
    const raw = { width: 40, height: 60, pageHeight: 30, channels: 3 as const }
    const frames = Buffer.concat(["06bb8f", "235bd5"].map(color => Buffer.alloc(40 * 30 * 3, Buffer.from(color, "hex"))))
    const input = { source: "sample.webp", mime: "image/webp", maxDimension: 20 }
    const animation = await sharp(frames, { raw }).webp({ lossless: true, delay: [100, 100] }).toBuffer()
    expect((await sharp(animation).metadata()).pages).toBe(2)
    const result = await prepareModelImageInput({ ...input, bytes: animation })
    expect(result.dimensions).toEqual({ format: "webp", width: 20, height: 15 })
    expect(await sharp(result.bytes).raw().toBuffer()).toEqual(Buffer.alloc(20 * 15 * 3, Buffer.from("06bb8f", "hex")))
    const photo = await sharp(frames, { raw: { width: 40, height: 60, channels: 3 } }).withMetadata().webp().toBuffer()
    const resized = await prepareModelImageInput({ ...input, bytes: photo })
    expect(resized.bytes.toString("latin1", 12, 16)).toBe("VP8 ")
  })

  test("checks pixel data even on tiny untrimmed images with intact metadata", async () => {
    const png = await sharp({ create: { width: 2, height: 1, channels: 3, background: "#24659f" } }).png().toBuffer()
    const broken = png.subarray(0, png.indexOf("IDAT") + 5)
    expect(await sharp(broken).metadata()).toMatchObject({ width: 2, height: 1 })
    await expect(prepareModelImageInput({ mime: "image/png", bytes: broken, source: "pair.png" }))
      .rejects.toMatchObject({ name: "ModelImagePreparationError", message: expect.stringContaining("pair.png") })
  })

  test("a full frame decodes directly into ordered panels and a broken final panel retains its source", async () => {
    const bytes = await sharp({ create: { width: 80, height: 800, channels: 3, background: "#2455B3" } })
      .png({ compressionLevel: 0 }).toBuffer()
    const input = { bytes, mime: "image/png", source: "layout.png", preserveFrame: true, maxPixels: 4000 }
    const damaged = bytes.subarray(0, Math.floor(bytes.length * 0.9))
    expect(await sharp(damaged).metadata()).toMatchObject({ width: 80, height: 800 })
    await expect(prepareModelToolImage({ ...input, bytes: damaged })).rejects.toMatchObject({
      name: "ModelImagePreparationError", message: expect.stringContaining("layout.png"),
    })

    const codec = requireRuntimePackage<typeof sharp>("sharp").prototype
    using encoded = spyOn(codec, "toBuffer")
    const panels = await prepareModelToolImage(input)
    const outputs = await Promise.all(encoded.mock.results.map(result => result.value))
    expect(outputs.map(({ info }) => [info.format, info.width, info.height])).toEqual([
      ["png", 39, 99], ["png", 39, 101], ["png", 39, 101], ["png", 39, 99],
    ])
    expect(panels.map(panel => panel.bytes)).toEqual(outputs.map(output => output.data))
  })

  test("preserves an original touched by thin marks between four white corners", async () => {
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="91" height="73"><rect width="91" height="73" fill="white"/><path fill="#142d44" d="M0 29h91v1H0zM46 0h1v73h-1z"/></svg>'
    const bytes = await sharp(Buffer.from(drawing)).png().toBuffer()
    const [prepared] = await prepareModelToolImage({ mime: "image/png", bytes, source: "lines.png" })
    expect(prepared!.bytes).toBe(bytes)
    expect(prepared!.dimensions).toEqual({ format: "png", width: 91, height: 73 })
  })

  test.each([0, 128, 254])("retains white features around a gap with alpha %i in single and tool views", async alpha => {
    const bytes = await sharp({ create: { width: 42, height: 19, channels: 4, background: { r: 20, g: 80, b: 180, alpha: alpha / 255 } } })
      .extend({ left: 22, right: 22, top: 0, bottom: 0, background: "white" }).png().toBuffer()
    const input = { mime: "image/png", bytes, source: "asset.png" }
    const single = await prepareModelImageInput(input)
    const [tool] = await prepareModelToolImage(input)
    expect(single.bytes).toBe(bytes)
    expect(tool!.bytes).toBe(bytes)
    expect(tool!.dimensions).toEqual({ format: "png", width: 86, height: 19 })
  })

  test("rotates the full white-on-transparent artwork and converts a vector with the same frame", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="86" height="19"><path d="M0 0h7v19H0zM79 0h7v19H79z" fill="white"/></svg>')
    const rotated = await sharp(svg).png().withMetadata({ orientation: 6 }).toBuffer()
    const user = await prepareModelImageInput({ bytes: rotated, mime: "image/png", source: "symbol.png" })
    const [tool] = await prepareModelToolImage({ bytes: svg, mime: "image/svg+xml", source: "symbol.svg" })
    expect(await sharp(user.bytes).metadata()).toMatchObject({ format: "png", width: 19, height: 86 })
    expect(await sharp(tool!.bytes).metadata()).toMatchObject({ format: "png", width: 86, height: 19 })
    for (const bytes of [user.bytes, tool!.bytes]) {
      const rgba = await sharp(bytes).ensureAlpha().raw().toBuffer()
      expect([rgba[3], rgba[4 * 800 + 3], rgba.at(-1)]).toEqual([255, 0, 255])
    }
  })

  test("panels and resizes use the full extent of oversized transparent artwork", async () => {
    const bytes = await sharp({ create: { width: 224, height: 4100, channels: 4, background: "#00000000" } })
      .extend({ left: 16, right: 16, top: 0, bottom: 0, background: "white" }).png().toBuffer()
    const input = { mime: "image/png", bytes, source: "strip.png", maxPixels: 16_000 }
    const single = await prepareModelImageInput(input)
    expect(single.resize).toMatchObject({ inputWidth: 256, inputHeight: 4100 })
    const panels = await prepareModelToolImage(input)
    expect(panels).toHaveLength(4)
    expect(panels[0]?.note).toContain("x[0,256) y[0,")
    expect(panels[0]?.note).toContain(",4100) ->")
  })

  test("a burst admits a bounded batch and withdraws queued decodes before the active images drain", async () => {
    const bytes = await sharp({ create: { width: 67, height: 24, channels: 3, background: "#226699" } }).png().toBuffer()
    const stop = new AbortController(), reason = new Error("stop this batch")
    const admitted = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const codec: { metadata(): Promise<Metadata> } = requireRuntimePackage<typeof sharp>("sharp").prototype
    const metadata = codec.metadata
    let count = 0
    using observer = spyOn(codec, "metadata").mockImplementation(async function (this: typeof codec) {
      const info = await metadata.call(this)
      if (++count === MODEL_IMAGE_BATCH_CONCURRENCY) admitted.resolve()
      await release.promise
      return info
    })
    const input = { mime: "image/png", source: "item.png", bytes }
    const launches = Array.from({ length: MODEL_IMAGE_BATCH_CONCURRENCY + 4 }, () =>
      prepareModelToolImage(input, stop.signal).catch(error => error))
    try {
      await withTimeout(admitted.promise, 5000, "admit model images")
      stop.abort(reason)
      const queued = Promise.all(launches.slice(MODEL_IMAGE_BATCH_CONCURRENCY))
      expect(await withTimeout(queued, 5000, "withdraw queued images")).toEqual(Array(4).fill(reason))
    } finally {
      stop.abort(reason)
      release.resolve()
      await Promise.allSettled(launches)
    }
    expect(count).toBe(MODEL_IMAGE_BATCH_CONCURRENCY)
    const [retry] = await prepareModelToolImage(input, new AbortController().signal)
    expect(retry!.dimensions).toEqual({ width: 67, height: 24, format: "png" })
  })

  test("inline preparation preserves the caller's stop reason and retries with the requested panels", async () => {
    const bytes = await sharp({ create: { width: 100, height: 1000, channels: 3, background: "#121212" } }).png().toBuffer()
    const input = { mime: "image/png", bytes, source: "inline.png", maxPixels: 16_000 }
    const stop = new AbortController(), reason = new Error("cancel the current image")
    const pending = prepareModelToolImage(input, stop.signal)
    stop.abort(reason)
    await expect(pending).rejects.toBe(reason)
    const retry = await prepareModelToolImage(input, new AbortController().signal)
    expect(retry).toHaveLength(4)
    expect(retry[0]?.note).toContain("4 overlapping panels, top to bottom")
  })

  test("checks the last source rows for transparency before orienting a large canvas", async () => {
    const raw = Buffer.alloc(1024 * 4101 * 4, 255)
    raw.set([30, 40, 50, 254], raw.length - 4)
    const bytes = await sharp(raw, { raw: { width: 1024, height: 4101, channels: 4 } })
      .png().withMetadata({ orientation: 6 }).toBuffer()
    const result = await prepareModelImageInput({ bytes, mime: "image/png", source: "rotated.png" })
    expect(result.resize).toMatchObject({ inputWidth: 4101, inputHeight: 1024 })
  })

  test.each(["left", "right", "top", "bottom"] as const)("trims a single %s margin while preserving density", async edge => {
    const border = { left: 0, right: 0, top: 0, bottom: 0, [edge]: 7 }
    const bytes = await sharp({ create: { width: 47, height: 31, channels: 3, background: "#28476b" } })
      .extend({ ...border, background: "white" }).withDensity(144).png().toBuffer()
    const image = await prepareModelImageInput({ mime: "image/png", bytes, source: "margin.png" })
    expect(await sharp(image.bytes).metadata()).toMatchObject({ format: "png", width: 47, height: 31, density: 144 })
    expect(image.crop).toMatchObject({ originalWidth: 47 + border.left + border.right, originalHeight: 31 + border.top + border.bottom })
  })

  test.each([
    [1, "x[7,47) y[11,31)"],
    [2, "x[33,73) y[11,31)"],
    [3, "x[33,73) y[29,49)"],
    [4, "x[7,47) y[29,49)"],
    [5, "x[11,31) y[7,47)"],
    [6, "x[29,49) y[7,47)"],
    [7, "x[29,49) y[33,73)"],
    [8, "x[11,31) y[33,73)"],
  ] as const)("maps a trimmed single image from upright orientation %i to the final encoded dimensions", async (orientation, bounds) => {
    const bytes = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#124d87" } })
      .extend({ left: 7, right: 33, top: 11, bottom: 29, background: "white" })
      .png().withMetadata({ orientation }).toBuffer()
    const image = await prepareModelImageInput({ mime: "image/png", bytes, source: "frame.png", maxDimension: 20 })
    const original = orientation < 5 ? "80x60" : "60x80"
    const sent = orientation < 5 ? "20x10" : "10x20"
    const encoded = await sharp(image.bytes).metadata()
    expect(`${encoded.width}x${encoded.height}`).toBe(sent)
    expect(image.note).toBe(
      `[model-image-input] Cropped blank margins for frame.png; upright ${original} px; upright bounds (zero-based) -> sent WxH: ${bounds} -> ${sent}`,
    )
  })

  test.each([
    [1, [40, 90, 140, 190]],
    [2, [90, 40, 190, 140]],
    [3, [190, 140, 90, 40]],
    [4, [140, 190, 40, 90]],
    [5, [40, 140, 90, 190]],
    [6, [140, 40, 190, 90]],
    [7, [190, 90, 140, 40]],
    [8, [90, 190, 40, 140]],
  ] as const)("projects the visible corners of a JPEG with EXIF orientation %i", async (orientation, expected) => {
    const width = orientation === 6 ? 64 : 96
    const pixels = Buffer.alloc(width * 64 * 3)
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < width; x++) {
        const red = 40 + (x >= width / 2 ? 50 : 0) + (y >= 32 ? 100 : 0)
        const offset = (y * width + x) * 3
        pixels.fill(red, offset, offset + 3)
      }
    }
    const bytes = await sharp(pixels, { raw: { width, height: 64, channels: 3 } })
      .jpeg({ quality: 100 }).withMetadata({ orientation }).toBuffer()
    const image = await prepareModelImageInput({ mime: "image/jpeg", bytes, source: "corners.jpg" })
    const { data, info } = await sharp(image.bytes).raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual(orientation >= 5 ? [64, width] : [width, 64])
    const sample = (x: number, y: number) => data[(y * info.width + x) * info.channels]
    expect([sample(8, 8), sample(info.width - 8, 8), sample(8, info.height - 8), sample(info.width - 8, info.height - 8)]).toEqual([...expected])
  })

  test("retains a one-pixel rule at the edge of a white page", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><rect width="80" height="120" fill="white"/><rect x="4" y="10" width="1" height="100" fill="black"/><rect x="45" y="20" width="28" height="80" fill="red"/></svg>'
    const bytes = await sharp(Buffer.from(svg)).png().toBuffer()
    const image = await prepareModelImageInput({ mime: "image/png", bytes, source: "ledger.png" })
    const { data, info } = await sharp(image.bytes).raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height, ...data.subarray(0, 3)]).toEqual([69, 100, 0, 0, 0])
  })

  test("applies orientation even when a tiny image cannot be trimmed", async () => {
    const bytes = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), { raw: { width: 2, height: 1, channels: 3 } })
      .png().withMetadata({ orientation: 2 }).toBuffer()
    const image = await prepareModelImageInput({ mime: "image/png", bytes, source: "pair.png" })
    expect([...await sharp(image.bytes).removeAlpha().raw().toBuffer()]).toEqual([0, 0, 255, 255, 0, 0])
  })

  test("maps asymmetrical margins to upright source intervals in every EXIF orientation", async () => {
    const pixels = Buffer.alloc(90 * 60 * 3, 255)
    for (let y = 6; y < 41; y++) pixels.fill(20, (90 * y + 11) * 3, (90 * y + 54) * 3)
    const origins = [[11, 6], [36, 6], [36, 19], [11, 19], [6, 11], [19, 11], [19, 36], [6, 36]] as const
    for (const [index, [x, y]] of origins.entries()) {
      const bytes = await sharp(pixels, { raw: { width: 90, height: 60, channels: 3 } })
        .png().withMetadata({ orientation: index + 1 }).toBuffer()
      const [image] = await prepareModelToolImage({ mime: "image/png", bytes, source: "trim.png" })
      const [width, height] = index < 4 ? [43, 35] : [35, 43]
      expect(await sharp(image!.bytes).metadata()).toMatchObject({ width, height })
      expect(image!.note).toContain(`upright ${index < 4 ? "90x60" : "60x90"} px`)
      expect(image!.note).toContain(`x[${x},${x + width}) y[${y},${y + height}) -> ${width}x${height}`)
    }
  })

  test.each([true, false])("keeps the source origin and actual encoded panel sizes after trimming (vertical=%s)", async (vertical) => {
    const width = vertical ? 100 : 1000
    const height = vertical ? 1000 : 100
    const bytes = await sharp({ create: { width, height, channels: 3, background: "#2545ab" } })
      .extend({ left: 7, top: 13, right: 13, bottom: 47, background: "white" }).png().toBuffer()
    const parts = await prepareModelToolImage({ mime: "image/png", bytes, source: "strip.png", maxPixels: 16_000 })
    const views = vertical
      ? ["x[7,107) y[13,268) -> 79x201", "x[7,107) y[258,518) -> 78x203",
        "x[7,107) y[508,768) -> 78x203", "x[7,107) y[758,1013) -> 79x201"]
      : ["x[7,262) y[13,113) -> 201x79", "x[252,512) y[13,113) -> 203x78",
        "x[502,762) y[13,113) -> 203x78", "x[752,1007) y[13,113) -> 201x79"]
    expect(parts[0]!.note).toContain(views.join(" | "))
    expect(parts.map(({ bytes }) => {
      const { width, height } = readModelImageDimensions(bytes)!
      return `${width}x${height}`
    })).toEqual(views.map((view) => view.split(" -> ")[1]))
  })

  test("keeps the visible order of a rotated long image from the first panel to the last", async () => {
    const bars = [40, 90, 140, 190].map((red, index) =>
      `<rect x="${index * 256}" width="256" height="128" fill="rgb(${red},30,20)"/>`,
    )
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="128">${bars.join("")}</svg>`
    const bytes = await sharp(Buffer.from(svg)).png().withMetadata({ orientation: 6 }).toBuffer()
    const parts = await prepareModelToolImage({ mime: "image/png", bytes, source: "long.png", maxPixels: 30_000 })
    expect(parts[0]?.note).toContain("top to bottom")
    const centers = await Promise.all(parts.map(async (part) => {
      const { data, info } = await sharp(part.bytes).raw().toBuffer({ resolveWithObject: true })
      return data[(Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels]
    }))
    expect(centers).toEqual([40, 90, 140, 190])
  })

  test.each(["IMAGE/PNG", "image/png; profile=srgb", "image/svg+xml", "Image/SVG+XML; charset=utf-8"])(
    "prepares the declared %s as actual provider PNG pixels",
    async (mime) => {
      const vector = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="#1f61b7"/></svg>')
      const original = mime.toLowerCase().startsWith("image/png") ? await sharp(vector).png().toBuffer() : vector
      const sourceBytes = Buffer.from(original)
      const prepared = await prepareModelImageInput({ mime, bytes: sourceBytes, source: "declared image" })
      const pixels = await sharp(prepared.bytes).removeAlpha().raw().toBuffer()
      expect({ mime: prepared.mime, dimensions: readModelImageDimensions(prepared.bytes), sourceBytes, pixels: [...pixels] }).toEqual({
        mime: "image/png",
        dimensions: { format: "png", width: 2, height: 2 },
        sourceBytes: original,
        pixels: [31, 97, 183, 31, 97, 183, 31, 97, 183, 31, 97, 183],
      })
    },
  )

  test("converts a real embedded GIF tracking pixel into provider-ready PNG bytes", async () => {
    const sourceBytes = Buffer.from(transparentTrackingPixelGif)
    const prepared = await prepareModelImageInput({
      mime: "image/gif",
      bytes: sourceBytes,
      source: "webfetch embedded tracking pixel",
    })

    expect({
      sourceBytes,
      mime: prepared.mime,
      dimensions: readModelImageDimensions(prepared.bytes),
      signature: prepared.bytes.subarray(0, 8),
      note: prepared.note,
    }).toEqual({
      sourceBytes: transparentTrackingPixelGif,
      mime: "image/png",
      dimensions: { format: "png", width: 1, height: 1 },
      signature: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      note:
        "[model-image-input] Converted webfetch embedded tracking pixel from image/gif to image/png " +
        "(1x1) for provider input. Original attachment remains unchanged.",
    })
  })

  test("preserves exact provider-ready image bytes and dimensions", async () => {
    const fixture = sharp({
      create: { width: 2, height: 2, channels: 4, background: { r: 31, g: 97, b: 183, alpha: 1 } },
    })
    const inputs = [
      { mime: "image/png", bytes: await fixture.clone().png().toBuffer(), format: "png" },
      { mime: "image/jpeg", bytes: await fixture.clone().jpeg().toBuffer(), format: "jpeg" },
      { mime: "image/webp", bytes: await fixture.clone().webp().toBuffer(), format: "webp" },
    ] as const

    const prepared = await Promise.all(
      inputs.map(async (input) => {
        const sourceBytes = Buffer.from(input.bytes)
        const result = await prepareModelImageInput({
          mime: input.mime,
          bytes: sourceBytes,
          source: `${input.format} fixture`,
        })
        return {
          mime: result.mime,
          dimensions: readModelImageDimensions(result.bytes),
          preparedBytes: result.bytes,
          sourceBytes,
        }
      }),
    )

    expect(prepared).toEqual(
      inputs.map((input) => ({
        mime: input.mime,
        dimensions: { format: input.format, width: 2, height: 2 },
        preparedBytes: input.bytes,
        sourceBytes: input.bytes,
      })),
    )
  })

  test("keeps blank-margin crop and model-budget resize in the normalized image pipeline", async () => {
    const croppedSource = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    })
      .composite([{
        input: Buffer.from(Array.from({ length: 4 * 4 }, () => [201, 37, 46, 255]).flat()),
        raw: { width: 4, height: 4, channels: 4 },
        left: 3,
        top: 3,
      }])
      .png()
      .toBuffer()
    const cropped = await prepareModelImageInput({
      mime: "image/png",
      bytes: croppedSource,
      source: "blank-margin fixture",
    })

    const checkerboard = Buffer.alloc(8 * 2 * 4)
    for (let pixel = 0; pixel < 8 * 2; pixel++) {
      const offset = pixel * 4
      const value = pixel % 2 === 0 ? 24 : 224
      checkerboard[offset] = value
      checkerboard[offset + 1] = 255 - value
      checkerboard[offset + 2] = 113
      checkerboard[offset + 3] = 255
    }
    const resizedSource = await sharp(checkerboard, { raw: { width: 8, height: 2, channels: 4 } }).png().toBuffer()
    const resized = await prepareModelImageInput({
      mime: "image/png",
      bytes: resizedSource,
      source: "model-budget fixture",
      maxDimension: 4,
      maxPixels: 8,
    })

    expect({
      cropped: {
        mime: cropped.mime,
        dimensions: readModelImageDimensions(cropped.bytes),
        crop: cropped.crop,
      },
      resized: {
        mime: resized.mime,
        dimensions: readModelImageDimensions(resized.bytes),
        resize: resized.resize,
      },
    }).toEqual({
      cropped: {
        mime: "image/png",
        dimensions: { format: "png", width: 4, height: 4 },
        crop: { originalWidth: 10, originalHeight: 10, width: 4, height: 4, trimOffsetLeft: -3, trimOffsetTop: -3 },
      },
      resized: {
        mime: "image/png",
        dimensions: { format: "png", width: 4, height: 1 },
        resize: { inputWidth: 8, inputHeight: 2, width: 4, height: 1, scale: 0.5, maxDimension: 4, maxPixels: 8 },
      },
    })
  })
})
