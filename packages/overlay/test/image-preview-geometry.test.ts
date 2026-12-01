import { describe, expect, test } from "bun:test"
import {
  calculateImagePreviewFitScale,
  calculateImagePreviewOpenScale,
  calculateImagePreviewWidthScale,
  clampImagePreviewScale,
  orientedImagePreviewSize,
  type ImagePreviewRotation,
} from "../src/utils/image-preview-scale"

describe("original image geometry in orthogonal reading orientations", () => {
  const original = { width: 1050, height: 720 }
  for (const [angle, expected] of [
    [0, { width: 1050, height: 720 }],
    [90, { width: 720, height: 1050 }],
    [180, { width: 1050, height: 720 }],
    [270, { width: 720, height: 1050 }],
  ] as const) {
    test(`${angle} degrees occupies its complete rectangular dimensions`, () => {
      expect(orientedImagePreviewSize(original, angle)).toEqual(expected)
    })
  }

  test("a sideways receipt fits its full upright height after a left turn", () => {
    const upright = orientedImagePreviewSize(original, 270)
    const scale = calculateImagePreviewFitScale(upright, { width: 900, height: 630 })
    expect({ width: upright.width * scale, height: upright.height * scale, scale }).toEqual({
      width: 432, height: 630, scale: 0.6,
    })
  })

  test("fit width uses the oriented rectangle and allows native vertical scrolling", () => {
    const upright = orientedImagePreviewSize(original, 90)
    const scale = calculateImagePreviewWidthScale(upright, { width: 360, height: 300 })
    expect({ width: upright.width * scale, height: upright.height * scale, scale }).toEqual({
      width: 360, height: 525, scale: 0.5,
    })
  })

  test("one-to-one and manual zoom retain exact original pixel proportions in every direction", () => {
    for (const angle of [0, 90, 180, 270] satisfies ImagePreviewRotation[]) {
      const size = orientedImagePreviewSize(original, angle)
      expect(size.width * size.height).toBe(756000)
      expect(size.width * 1.25 * size.height * 1.25).toBe(1181250)
    }
  })

  test("a small rotated image fits at its original pixel size", () => {
    const size = orientedImagePreviewSize({ width: 120, height: 80 }, 270)
    expect(calculateImagePreviewFitScale(size, { width: 900, height: 630 })).toBe(1)
    expect(calculateImagePreviewWidthScale(size, { width: 900, height: 630 })).toBe(1)
  })

  test("opening a tall original keeps the current fit-width reading policy", () => {
    expect(calculateImagePreviewOpenScale({ width: 720, height: 4000 }, { width: 360, height: 630 })).toBe(0.5)
  })

  test("manual scale keeps the declared readable lower and upper limits", () => {
    expect([clampImagePreviewScale(0.001), clampImagePreviewScale(12), clampImagePreviewScale(1)]).toEqual([0.02, 8, 1])
  })
})
