import { expect, test } from "bun:test"
import { resolveArtifactWheelBehavior, resolveEmbeddedSurfaceWheelBehavior } from "../src/components/interactive-artifact/wheel-zoom-guard"

test("plain inline wheel resolves to outer container scroll while modifier or immersive wheel resolves to artifact zoom", () => {
  expect(resolveArtifactWheelBehavior({ ctrlKey: false, metaKey: false }, false)).toBe("scroll-container")
  expect(resolveArtifactWheelBehavior({ ctrlKey: true, metaKey: false }, false)).toBe("zoom-artifact")
  expect(resolveArtifactWheelBehavior({ ctrlKey: false, metaKey: true }, false)).toBe("zoom-artifact")
  expect(resolveArtifactWheelBehavior({ ctrlKey: false, metaKey: false }, true)).toBe("zoom-artifact")
})

test("embedded wheel mapping depends on engagement and immersive mode", () => {
  expect(resolveEmbeddedSurfaceWheelBehavior(false, false)).toBe("scroll-container")
  expect(resolveEmbeddedSurfaceWheelBehavior(true, false)).toBe("scroll-surface")
  expect(resolveEmbeddedSurfaceWheelBehavior(false, true)).toBe("scroll-surface")
})
