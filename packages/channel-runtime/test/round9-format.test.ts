import { describe, expect, test } from "bun:test"
import { createOpenCorvusClient, type ToolPart } from "@opencorvus-ai/sdk"
import { formatResponse, formatToolUpdate } from "../src/format"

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

describe("stored screenshot formatting", () => {
  test("tool and response formatting read the same stored image", async () => {
    const client = createOpenCorvusClient({
      baseUrl: "http://localhost",
      fetch: (async (request: Request) => new Response(new URL(request.url).pathname)) as typeof fetch,
    })
    const url = "/attachment/project/image.png"
    const part = makeCompletedToolPart([{ url, mime: "image/png", filename: "screenshot.png" }])
    const update = await formatToolUpdate(part, client)
    const response = await formatResponse([part], client)
    expect(update.images).toEqual([{ buffer: Buffer.from(url), filename: "screenshot.png", title: "Capture screen" }])
    expect(response.images).toEqual(update.images)
  })

  test("malformed stored image paths report a contract error", async () => {
    const part = makeCompletedToolPart([{ url: "/attachment/project/..", mime: "image/png" }])
    await expect(formatToolUpdate(part, createOpenCorvusClient())).rejects.toThrow("canonical stored attachment URL")
  })
})
