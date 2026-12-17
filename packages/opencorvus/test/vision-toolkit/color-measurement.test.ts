import { expect, test } from "bun:test"
import { analyzeDecodedImage } from "../../src/vision-toolkit/service"

function measure(background: string, sample: string, size = 10) {
  const data = Buffer.alloc(size * size * 4, Buffer.from(background + "ff", "hex"))
  data.set(Buffer.from(sample + "ff", "hex"), 4 * (size + 2))
  return analyzeDecodedImage({ data, width: size, height: size }, 3)
}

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
