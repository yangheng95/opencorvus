import { expect, test } from "bun:test"
import { imageExtension, validateImageDimensions } from "@opencorvus-ai/util/document-image"
import { imageReferences, markdownImageTarget } from "../src/utils/markdown-image-target"

test("publishes one verified sibling path and inserts only its relative reference", () => {
  const ext = imageExtension("image/png", 16 * 1024 * 1024, Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10))
  const target = markdownImageTarget("notes/plan.md", "D:/project", "a1", ext)
  expect(target).toEqual({ parent: "notes", name: "image-a1.png", path: "notes/image-a1.png", directory: "D:/project" })
  expect(markdownImageTarget("plan.md", "/project", "a1", "jpg").parent).toBe("")
  const file = { ...target, bytes: 42 }
  expect(imageReferences([file], [file], 8, 8)).toEqual(["![image\\-a1\\.png](<image-a1.png>)"])
  expect(imageReferences([file], [{ ...file, path: "notes\\image-a1.png" }], 8, 8)).toEqual(["![image\\-a1\\.png](<image-a1.png>)"])
  const posixTarget = { ...markdownImageTarget("notes/plan.md", "/project", "a1", ext), bytes: 42 }
  expect(() => imageReferences([posixTarget], [{ ...posixTarget, path: "notes\\image-a1.png" }], 8, 8)).toThrow("invalid-receipt")
  expect(() => imageReferences([file], [{ ...file, path: "elsewhere" }], 8, 8)).toThrow("invalid-receipt")
  expect(() => imageReferences([file], [file], 8, 9)).toThrow("stale-revision")
})

test("reports invalid path, declared format, dimensions and byte limits", () => {
  expect(() => markdownImageTarget("a/%2e%2e/p.md", "/project", "a", "png")).toThrow("invalid-path")
  expect(() => markdownImageTarget("p.md", "/project", "a/b", "png")).toThrow("invalid-target")
  expect(() => imageExtension("image/jpeg", 12, Uint8Array.of(42))).toThrow("image-type")
  expect(() => imageExtension("image/webp", 16777217, Uint8Array.of(42))).toThrow("image-size")
  expect(() => validateImageDimensions(8000, 8000)).toThrow("image-dimensions")
  expect(imageExtension("image/jpeg", 100, Uint8Array.of(255, 216, 255))).toBe("jpg")
  expect(imageExtension("image/webp", 100, new TextEncoder().encode("RIFF1234WEBP"))).toBe("webp")
})
