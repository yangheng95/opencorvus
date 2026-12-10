import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ToolPart } from "@opencorvus-ai/sdk"
import { formatResponse, formatToolUpdate } from "../src/format"
import { channelRuntimePaths } from "../src/runtime-paths"

function makeCompletedToolPart(attachments: Array<{ url: string; mime: string; filename?: string }>): ToolPart {
  return {
    id: "part_1",
    sessionID: "ses_1",
    messageID: "msg_1",
    type: "tool",
    callID: "call_1",
    tool: "screenshot",
    state: {
      status: "completed",
      input: {},
      output: "ok",
      title: "Capture screen",
      metadata: {},
      time: { start: 1, end: 2 },
      attachments: attachments.map((att, index) => ({
        id: `att_${index}`,
        sessionID: "ses_1",
        messageID: "msg_1",
        type: "file" as const,
        mime: att.mime,
        filename: att.filename,
        url: att.url,
      })),
    },
  }
}

describe("Round 9 format screenshot containment and shared tool image extraction", () => {
  test("extracts contained opencorvus://screenshot files and data URLs identically while dropping escaping paths", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "opencorvus-format-r9-"))
    const previousHome = process.env.OPENCORVUS_HOME
    process.env.OPENCORVUS_HOME = root

    try {
      const screenshotsDir = path.join(channelRuntimePaths().data, "screenshots")
      const nestedDir = path.join(screenshotsDir, "nested")
      await mkdir(nestedDir, { recursive: true })
      const validFile = path.join(nestedDir, "ok.png")
      const outsideFile = path.join(channelRuntimePaths().data, "outside.png")
      await writeFile(validFile, Buffer.from("valid-png-bytes"))
      await writeFile(outsideFile, Buffer.from("secret-outside-bytes"))

      const inlineBytes = Buffer.from("inline-jpg-bytes")
      const toolPart = makeCompletedToolPart([
        { url: "opencorvus://screenshot/nested/ok.png", mime: "image/png", filename: "ok.png" },
        { url: "opencorvus://screenshot/../outside.png", mime: "image/png", filename: "dotdot.png" },
        { url: `opencorvus://screenshot/${outsideFile}`, mime: "image/png", filename: "abs.png" },
        { url: "opencorvus://screenshot/nested/ok.png\0.png", mime: "image/png", filename: "nul.png" },
        {
          url: `data:image/jpeg;base64,${inlineBytes.toString("base64")}`,
          mime: "image/jpeg",
        },
      ])

      const update = formatToolUpdate(toolPart)
      const response = formatResponse([
        {
          id: "part_text",
          sessionID: "ses_1",
          messageID: "msg_1",
          type: "text",
          text: "Captured",
        },
        toolPart,
      ])

      expect(update.text).toBe("*screenshot* - Capture screen")
      expect(response.text).toBe("Captured\n\n*screenshot* - Capture screen")

      const expectedImages = [
        { filename: "ok.png", title: "Capture screen", content: "valid-png-bytes" },
        { filename: "screenshot.jpg", title: "Capture screen", content: "inline-jpg-bytes" },
      ]
      expect(update.images.map((img) => ({ filename: img.filename, title: img.title, content: img.buffer.toString() }))).toEqual(
        expectedImages,
      )
      expect(
        response.images.map((img) => ({ filename: img.filename, title: img.title, content: img.buffer.toString() })),
      ).toEqual(expectedImages)
    } finally {
      if (previousHome === undefined) delete process.env.OPENCORVUS_HOME
      else process.env.OPENCORVUS_HOME = previousHome
      await rm(root, { recursive: true, force: true })
    }
  })
})
