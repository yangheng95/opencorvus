import { expect, test } from "bun:test"
import { analyzeDecodedImage } from "../../src/vision-toolkit/measurement"

function measure(background: string, sample: string, size = 10) {
  const data = Buffer.alloc(size * size * 4, Buffer.from(background + "ff", "hex"))
  data.set(Buffer.from(sample + "ff", "hex"), 4 * (size + 2))
  return analyzeDecodedImage({ data, width: size, height: size }, 3)
}

test("nearby design colors retain their exact values and shares inside each background bucket", () => {
  const bands = [
    ["FFFFFF", 40], ["FAFAFB", 25], ["F2F4F7", 15],
    ["101112", 10], ["191A1C", 7], ["147BC1", 3],
  ] as const
  const data = Buffer.concat(bands.map(([hex, count]) => Buffer.alloc(count * 4, Buffer.from(hex + "ff", "hex"))))
  const result = analyzeDecodedImage({ data, width: 10, height: 10 }, 16)
  expect(result.uniqueColorBuckets).toBe(3)
  expect(result.background?.hex).toBe("#FBFBFC")
  expect(result.palette.map(({ hex, share }) => [hex, share])).toEqual(bands.map(([hex, n]) => ["#" + hex, n / 100]))
  expect(result.contentPixelRatio).toBe(0.2)
})

test("equal frequencies use stable RGBA order across visible alphas and opposite scan orders", () => {
  const samples = ["ffffff10", "20212580", "202124ff", "202123ff", "fffffffe", "202123f0", "20212410", "202125ff", "0000000f"]
  for (const order of [samples, samples.toReversed()]) {
    const data = Buffer.from(order.join(""), "hex")
    const result = analyzeDecodedImage({ data, width: 3, height: 3 }, 3)
    expect(result.palette.map(({ hex, share }) => [hex, share])).toEqual([
      ["#202123F0", 0.125], ["#202123", 0.125], ["#20212410", 0.125],
    ])
  }
})

test.each([255, 256, 257, 65537])("a run of %i visible samples shares an in-place tally with later runs", (n) => {
  const data = Buffer.concat([
    Buffer.alloc(4 * n, Buffer.from("fffefdff", "hex")),
    Buffer.from(["00000000", "fffefdff", "fffefeff", "ffffffff", "fffefdff"].join(""), "hex"),
  ])
  const decoded = { data, width: n + 5, height: 1 }
  const result = analyzeDecodedImage(decoded, 3, new Uint32Array(data.buffer, data.byteOffset, decoded.width))
  expect(result.palette.map(({ hex, share }) => [hex, share])).toEqual([
    ["#FFFEFD", (n + 2) / (n + 4)], ["#FFFEFE", 1 / (n + 4)], ["#FFFFFF", 1 / (n + 4)],
  ])
})

test.each([1, 2, 3, 5, 9, 17, 33, 65, 129, 240])("in-place runs keep exact counts for %i distinct alphas", n => {
  const bands = Array.from({ length: n }, (_, i) => Buffer.alloc(4 * (257 - i), Buffer.from([255, 250, 254, 255 - i])))
  const data = Buffer.concat(bands)
  const width = data.length / 4
  const { palette } = analyzeDecodedImage({ data, width, height: 1 }, 16, new Uint32Array(data.buffer, data.byteOffset, width))
  expect(palette.map(({ alpha, share }) => [alpha, share])).toEqual(
    Array.from({ length: Math.min(n, 16) }, (_, i) => [255 - i, (257 - i) / width]),
  )
})

test("a solid mark on a transparent canvas retains its complete footprint and its own palette", () => {
  const data = Buffer.alloc(12 * 10 * 4, Buffer.from([9, 9, 9, 0]))
  for (let y = 1; y < 9; y++) {
    for (let x = 1; x < 12; x++) data.set([255, 255, 255, x === 1 ? 128 : 255], (12 * y + x) * 4)
  }
  const analysis = analyzeDecodedImage({ data, width: 12, height: 10 }, 3)
  expect(analysis).toMatchObject({
    opaqueRatio: 80 / 120,
    visibleRatio: 88 / 120,
    contentPixelRatio: 88 / 120,
    background: null,
    contentBounds: { pixels: { x: 1, y: 1, width: 11, height: 8 } },
    palette: [{
      hex: "#FFFFFF", alpha: 255, share: 80 / 88, contrastVsWhite: 1, contrastVsBlack: 21, contrastVsBackground: null,
      wcagAA: { onWhite: false, onBlack: true, onBackground: null }, wcagAALarge: { onBackground: null },
    }, {
      hex: "#FFFFFF80", alpha: 128, share: 8 / 88, contrastVsWhite: 1, contrastVsBackground: null,
    }],
  })
  expect(analysis.palette[1]!.contrastVsBlack).toBeCloseTo(5.317210002277985, 10)
})

test("a translucent foreground keeps its code value and measures contrast on each backing", () => {
  const data = Buffer.from([
    "ffffffff", "ffffffff", "ffffffff", "ffffffff", "ffffffff",
    "00000040", "00000040", "00000080", "000000ff", "ffffff60",
  ].join(""), "hex")
  const { palette } = analyzeDecodedImage({ data, width: 5, height: 2 }, 8, new Uint32Array(data.buffer, data.byteOffset, 10))
  expect(palette.map(({ hex, alpha, share }) => [hex, alpha, share])).toEqual([
    ["#FFFFFF", 255, 0.5], ["#00000040", 64, 0.2], ["#00000080", 128, 0.1],
    ["#000000", 255, 0.1], ["#FFFFFF60", 96, 0.1],
  ])
  const [, faint, medium, solid, light] = palette
  expect(faint!.contrastVsWhite).toBeCloseTo(1.8388934157712187, 10)
  expect(faint!.contrastVsBackground).toEqual(faint!.contrastVsWhite)
  expect(medium!.contrastVsWhite).toBeCloseTo(4.0041069566148515, 10)
  expect(solid!.contrastVsWhite).toEqual(21)
  expect(light!.contrastVsBlack).toBeCloseTo(3.3394133551702163, 10)
  expect([faint, medium, solid].map(entry => [entry!.wcagAA.onWhite, entry!.wcagAALarge.onBackground]))
    .toEqual([[false, false], [false, true], [true, true]])
  expect([light!.wcagAA.onBlack, light!.wcagAALarge.onBlack]).toEqual([false, true])
})

test.each([[1, 5], [5, 1]] as const)("a %i by %i strip counts each outer sample once", (width, height) => {
  const data = Buffer.from([0, 15, 16, 128, 0].flatMap(alpha => [28, 60, 113, alpha]))
  const analysis = analyzeDecodedImage({ data, width, height }, 3)
  expect(analysis).toMatchObject({
    opaqueRatio: 0, visibleRatio: 0.4, contentPixelRatio: 0.4,
    contentBounds: { pixels: width === 1 ? { x: 0, y: 2, width: 1, height: 2 } : { x: 2, y: 0, width: 2, height: 1 } },
  })
})

test.each([[64, 255, "#FFFFFF40", null], [255, 32, "#FFFFFF", 1]] as const)(
  "a white mark on a white field with alpha %i is localized independently of the backing",
  (base, mark, hex, contrast) => {
    const data = Buffer.alloc(128 * 80 * 4, Buffer.from([255, 255, 255, base]))
    for (let y = 19; y < 45; y++) {
      for (let x = 52; x < 85; x++) data[4 * (128 * y + x) + 3] = mark
    }
    const result = analyzeDecodedImage({ data, width: 128, height: 80 }, 3)
    expect(result).toMatchObject({
      background: { hex, alpha: base },
      contentPixelRatio: 858 / (128 * 80),
      contentBounds: { pixels: { x: 52, y: 19, width: 33, height: 26 } },
      uniqueColorBuckets: 1,
    })
    expect(result.palette[1]).toMatchObject({
      alpha: mark, contrastVsBackground: contrast, wcagAA: { onBackground: contrast === null ? null : false },
    })
  },
)

test("a transparent center and corners keep the measured solid surround as background", () => {
  const data = Buffer.alloc(100 * 4, 255)
  for (const i of [0, 9, 90, 99, 44, 45, 54, 55]) data[i * 4 + 3] = 0
  data.set([11, 22, 33, 255], 24 * 4)
  expect(analyzeDecodedImage({ data, width: 10, height: 10 }, 3)).toMatchObject({
    opaqueRatio: 0.92, visibleRatio: 0.92, contentPixelRatio: 0.01,
    background: { hex: "#FFFFFF" }, contentBounds: { pixels: { x: 4, y: 2, width: 1, height: 1 } },
  })
})

test("a fully transparent image reports an empty visible area", () => {
  expect(analyzeDecodedImage({ data: Buffer.from([9, 8, 7, 0]), width: 1, height: 1 }, 3)).toMatchObject({
    background: null, palette: [], contentBounds: null, opaqueRatio: 0, visibleRatio: 0, contentPixelRatio: 0,
  })
})

test("a single sample contributes to both density and bounds against the measured background", () => {
  for (const [background, sample] of [["ffffff", "e3e3e3"], ["101010", "303030"]] as const) {
    const analysis = measure(background, sample, 200)
    expect(analysis).toMatchObject({
      contentPixelRatio: 1 / 40_000,
      contentBounds: { pixels: { x: 2, y: 1, width: 1, height: 1 } },
      uniqueColorBuckets: 2,
    })
    expect(analysis.palette.map(color => color.share)).toEqual([39_999 / 40_000, 1 / 40_000])
  }
  expect(measure("1f1f1f", "333333")).toMatchObject({ contentPixelRatio: 0, contentBounds: null, uniqueColorBuckets: 2 })
})

test.each([
  ["ffffff", "0e8671", 4.499522218669471, false, true],
  ["ffffff", "e70771", 4.50003797963932, true, true],
  ["000000", "936971", 4.499689808355016, false, true],
  ["000000", "398071", 4.500090899737562, true, true],
  ["ffffff", "989771", 2.999925271811938, false, false],
  ["ffffff", "09aa71", 3.000018676322018, false, true],
  ["000000", "8c3c71", 2.999884152209379, false, false],
  ["000000", "4b5a71", 3.0000877658545346, false, true],
] as const)("contrast of #%s and #%s uses the unrounded ratio", (base, color, expected, normal, large) => {
  const sample = measure(base, color).palette[1]!
  const onBase = base === "ffffff" ? "onWhite" : "onBlack"
  expect(sample.contrastVsBackground).toBeCloseTo(expected, 9)
  expect([sample.wcagAA.onBackground, sample.wcagAA[onBase]]).toEqual([normal, normal])
  expect([sample.wcagAALarge.onBackground, sample.wcagAALarge[onBase]]).toEqual([large, large])
})
