import { expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client.js"

test("BK-06: attachment.create preserves typed Blob media type instead of sending wildcard */*", async () => {
  const seenContentTypes: Array<string | null> = []
  const fetcher = (async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input)
    seenContentTypes.push(request.headers.get("content-type"))
    return new Response(
      JSON.stringify({
        sha: "4dcb64bc3c5000d6be7b0460dfb55bb7ace36ef7d67f162fc39d3fbc11ba20d2",
        url: "/attachment/prj_test/4dcb64bc3c5000d6be7b0460dfb55bb7ace36ef7d67f162fc39d3fbc11ba20d2.txt",
        mime: request.headers.get("content-type") ?? "application/octet-stream",
        size: 11,
        filename: "note.txt",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }) as typeof fetch

  const client = createOpenCorvusClient({
    baseUrl: "http://127.0.0.1:18415",
    directory: "/tmp/project-bk06",
    fetch: fetcher,
  })

  const typedBlob = new Blob(["BK-字🚀\n"], { type: "text/plain" })
  const first = await client.attachment.create({ filename: "note.txt", body: typedBlob })
  expect(first.error).toBeUndefined()
  expect(seenContentTypes[0]).toBe(typedBlob.type)

  const overridden = await client.attachment.create(
    { filename: "note.md", body: typedBlob },
    { headers: { "Content-Type": "text/markdown" } },
  )
  expect(overridden.error).toBeUndefined()
  expect(seenContentTypes[1]).toBe("text/markdown")

  const untypedBlob = new Blob([new Uint8Array([1, 2, 3])])
  const third = await client.attachment.create({ filename: "bin.dat", body: untypedBlob })
  expect(third.error).toBeUndefined()
  expect(seenContentTypes[2]).toBe("*/*")
})
