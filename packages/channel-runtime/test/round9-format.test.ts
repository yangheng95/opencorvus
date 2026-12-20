import { describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { readStoredImage } from "../src/delivery"

describe("stored screenshot formatting", () => {
  test("the delivery owner reads the stored image bytes and identity", async () => {
    const client = createOpenCorvusClient({
      baseUrl: "http://localhost",
      fetch: (async (request: Request) => new Response(new URL(request.url).pathname)) as typeof fetch,
    })
    const url = "/attachment/project/image.png"
    const item = { url, mime: "image/png", filename: "screenshot.png" }
    expect(await readStoredImage(client, item)).toEqual({
      buffer: Buffer.from(url),
      filename: "screenshot.png",
      mime: item.mime,
    })
  })

  test("malformed stored image paths report a contract error", async () => {
    await expect(
      readStoredImage(createOpenCorvusClient(), { url: "/attachment/project/..", mime: "image/png" }),
    ).rejects.toThrow("canonical stored attachment URL")
  })
})
