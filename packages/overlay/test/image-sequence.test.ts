import { expect, test } from "bun:test"
import { adjacentImage, imageSequence } from "../src/utils/image-sequence"

test("series identifies the selected occurrence and keeps message order across repeated sources", () => {
  const first = { messageID: "a", url: "/image/1", filename: "screen.jpg" }
  const second = { messageID: "a", url: "/image/2", filename: "screen.jpg", alt: "close-up" }
  const third = { ...first, filename: "copy.jpg" }
  const sequence = imageSequence([first, { ...second, messageID: "b" }, second, third], third)!
  expect(sequence.index).toBe(2)
  expect(sequence.items).toEqual([
    { src: "/image/1", filename: "screen.jpg", alt: "screen.jpg" },
    { src: "/image/2", filename: "screen.jpg", alt: "close-up" },
    { src: "/image/1", filename: "copy.jpg", alt: "copy.jpg" },
  ])
  const previous = adjacentImage(sequence, -1)
  expect(previous.items[previous.index]).toEqual({ src: second.url, filename: second.filename, alt: second.alt })
  expect(adjacentImage(previous, 1)).toEqual(sequence)
  const labeled = imageSequence([first, second], second, file => file === first ? "1 · screen.jpg" : "3 · screen.jpg")!
  expect(labeled.items[labeled.index]).toEqual({
    src: "/image/2", filename: "screen.jpg", label: "3 · screen.jpg", alt: "close-up",
  })
})

test("draft image traversal is bounded and a removal recomputes the selected position", () => {
  const files = [{ url: "data:image/png,1" }, { url: "blob:two" }, { url: "/image/3" }]
  const selection = imageSequence(files, files[1]!)!
  expect(selection.index).toBe(1)
  const reduced = imageSequence(files.slice(1), files[1]!)!
  expect(reduced.index).toBe(0)
  expect(adjacentImage(reduced, -1)).toBe(reduced)
  const last = adjacentImage(reduced, 1)
  expect(last.index).toBe(1)
  expect(adjacentImage(last, 1)).toBe(last)
})
