import { expect, test } from "bun:test"
import type { ToolPart } from "@opencorvus-ai/sdk"
import { readSourceImages } from "../src/utils/read-source-images"

const context = { sessionID: "session", messageID: "round" }
const source = {
  ...context, type: "source-file", provider: "opencorvus-read", sourceId: "receipt", toolPartID: "call",
  path: "/work/B #2/receipt.jpg",
} as const
const original = { url: "/attachment/project/original.jpg", mime: "image/jpeg" }
const replacement = { url: "/attachment/project/replacement.jpg", mime: "image/jpeg" }

function receipt(tool: string, metadata: Record<string, unknown>, output = ""): ToolPart {
  return {
    ...context, type: "tool", tool, id: "call", callID: "invocation",
    state: { status: "completed", input: {}, title: "receipt", output, metadata, time: { start: 1, end: 2 } },
  }
}

test("the same file in successive read receipts retains each saved original", () => {
  const views = [original, replacement].map((image, i) => {
    const messageID = "round-" + i
    const part = { ...receipt("read", { source: image }), messageID }
    return readSourceImages({ ...source, messageID }, part, "/work")
  })
  expect(views.map(view => view!.items[view!.index].url)).toEqual([original.url, replacement.url])
})

test("mixed read positions distinguish equal names, repeated bytes, and a cropped delivery", () => {
  const output = [
    "<path>/work/A/receipt.jpg</path>\n<type>binary</type>\nImage",
    "<path>/work/missing</path>\n<type>missing</type>\nMissing",
    "<path>/work/notes.pdf</path>\n<type>binary</type>\nPDF",
    "<path>/work/B #2/receipt.jpg</path>\n<type>binary</type>\nRegion",
    "<path>/work/C/receipt.jpg</path>\n<type>binary</type>\nImage",
  ].join("\n\n")
  const part = receipt("read", { batchCount: 5, snapshots: [
    { index: 0, attachmentIndex: 0, source: original },
    { index: 2, attachmentIndex: 1, source: { mime: "application/pdf", url: "/attachment/project/notes.pdf" } },
    { index: 3, attachmentIndex: 2, source: replacement, imageRegion: { detail: { url: "/attachment/project/part.png" } } },
    { index: 4, attachmentIndex: 3, source: original },
  ] }, output)
  expect(readSourceImages(source, part, "/work")).toEqual({
    index: 1,
    items: [
      { path: "/work/A/receipt.jpg", url: original.url, filename: "receipt.jpg" },
      { path: "/work/B #2/receipt.jpg", url: replacement.url, filename: "receipt.jpg" },
      { path: "/work/C/receipt.jpg", url: original.url, filename: "receipt.jpg" },
    ],
  })
})

test.each(["D:\\项目", "/work", "\\\\host\\share\\project"])("script read positions use the server path syntax for %s", directory => {
  const part = receipt("run_script", { snapshots: [
    { index: 2, filePath: "A/receipt.jpg", source: original },
    { index: 6, filePath: "./B #2/receipt.jpg", source: replacement },
  ] })
  const path = directory + (directory.startsWith("/") ? "/B #2/receipt.jpg" : "\\B #2\\receipt.jpg")
  const group = readSourceImages({ ...source, path }, part, directory)!
  expect(group.index).toBe(1)
  expect(group.items[group.index].url).toBe(replacement.url)
})
