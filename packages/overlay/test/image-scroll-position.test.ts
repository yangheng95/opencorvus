import { expect, test } from "bun:test"
import { imageScrollProgress } from "../src/utils/image-preview-scale"

test("scroll progress keeps both ends aligned across different travel distances", () => {
  expect(imageScrollProgress(-8, 340)).toBe(0)
  expect(imageScrollProgress(390, 340)).toBe(1)
  expect(imageScrollProgress(1, 1)).toBe(1)
  expect(imageScrollProgress(255, 340) * 640).toBe(480)
  expect(imageScrollProgress(72, 240) * 240).toBe(72)
})

test("fitting an axis or rounding an offset retains the previous reading position", () => {
  expect(imageScrollProgress(0, 0)).toBe(0.5)
  const first = imageScrollProgress(100, 300)
  const fitted = imageScrollProgress(0, 0, first)
  const restored = imageScrollProgress(133, 400, fitted)
  expect(restored * 300).toBe(100)
  expect(imageScrollProgress(200, 400, restored)).toBe(0.5)
})

test("fractional offsets resolve to the same endpoints across display scales", () => {
  expect(imageScrollProgress(560.666687, 561)).toBe(1)
  expect(imageScrollProgress(561.333313, 562)).toBe(1)
  expect(imageScrollProgress(0.33333, 562)).toBe(0)
  expect(imageScrollProgress(0.5, 1)).toBe(0.5)
  expect(imageScrollProgress(120.3333, 400, 0.3)).toBe(0.3)
})
