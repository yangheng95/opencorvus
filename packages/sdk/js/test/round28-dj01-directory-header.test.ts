import { describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client"

describe("Round 28 DJ-01: JS SDK directory default respects explicit x-opencorvus-directory header", () => {
  test("per-call x-opencorvus-directory header suppresses default ?directory query injection while omitted header still defaults", async () => {
    const captured: Array<{ url: string; headerDir: string | null }> = []
    const client = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/workspace/project-a",
      fetch: async (input) => {
        const req = input instanceof Request ? input : new Request(input)
        captured.push({
          url: req.url,
          headerDir: req.headers.get("x-opencorvus-directory"),
        })
        return new Response(JSON.stringify({ id: "prj_test", worktree: req.headers.get("x-opencorvus-directory") ?? "/workspace/project-a" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      },
    })

    // 1. Explicit per-call x-opencorvus-directory header targets Project B -> URL must carry NO ?directory=A override
    await client.project.current({ "x-opencorvus-directory": "/workspace/project-b" })
    expect(captured.length).toBe(1)
    const explicitUrl = new URL(captured[0]!.url)
    expect(explicitUrl.searchParams.get("directory")).toBeNull()
    expect(captured[0]!.headerDir).toBe("/workspace/project-b")

    // 2. Same for a write call (quicknote.create) targeting Project B via explicit header
    await client.quicknote.create({
      "x-opencorvus-directory": "/workspace/project-b",
      createQuickNoteRequest: { content: "DJ-01 note for B" },
    })
    expect(captured.length).toBe(2)
    const writeUrl = new URL(captured[1]!.url)
    expect(writeUrl.searchParams.get("directory")).toBeNull()
    expect(captured[1]!.headerDir).toBe("/workspace/project-b")

    // 3. Call without explicit header still receives client default ?directory=/workspace/project-a
    await client.project.current()
    expect(captured.length).toBe(3)
    const defaultUrl = new URL(captured[2]!.url)
    expect(defaultUrl.searchParams.get("directory")).toBe("/workspace/project-a")
  })
})
