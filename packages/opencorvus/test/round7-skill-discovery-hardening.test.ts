import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Discovery } from "../src/skill/discovery"

describe("Round 7 remote Skill Discovery hardening", () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test("attaches an AbortSignal timeout and cancels unread body on non-2xx index responses", async () => {
    let seenSignal: AbortSignal | null | undefined
    let bodyCancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("gateway error"))
      },
      cancel() {
        bodyCancelled = true
      },
    })
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignal = init?.signal
      return new Response(body, { status: 502, statusText: "Bad Gateway" })
    }) as unknown as typeof fetch

    const issues: string[] = []
    const snapshots = await Discovery.pull("https://skills.example.test/catalog/", (issue) => issues.push(issue))
    expect(snapshots).toEqual([])
    expect(seenSignal).toBeInstanceOf(AbortSignal)
    expect(bodyCancelled).toBe(true)
    expect(issues).toEqual(["Remote Skill index https://skills.example.test/catalog/index.json is unavailable or invalid."])
  })

  test("rejects oversized streamed index.json and cancels remaining chunks early", async () => {
    let chunksServed = 0
    let bodyCancelled = false
    const chunk = new Uint8Array(256 * 1024)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksServed += 1
        if (chunksServed > 16) {
          controller.close()
          return
        }
        controller.enqueue(chunk)
      },
      cancel() {
        bodyCancelled = true
      },
    })
    globalThis.fetch = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch

    const issues: string[] = []
    const snapshots = await Discovery.pull("https://skills.example.test/oversized-index/", (issue) => issues.push(issue))
    expect(snapshots).toEqual([])
    expect(bodyCancelled).toBe(true)
    expect(chunksServed).toBeLessThanOrEqual(6)
    expect(issues).toHaveLength(1)
  })

  test("rejects skill file exceeding declared Content-Length limit and cancels body", async () => {
    let skillBodyCancelled = false
    const indexPayload = JSON.stringify({
      skills: [{ name: "huge-skill", description: "test", files: ["SKILL.md"] }],
    })
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/index.json")) {
        return new Response(indexPayload, { status: 200, headers: { "content-type": "application/json" } })
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(16))
        },
        cancel() {
          skillBodyCancelled = true
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-length": String(20 * 1024 * 1024) },
      })
    }) as unknown as typeof fetch

    const issues: string[] = []
    const snapshots = await Discovery.pull("https://skills.example.test/oversized-file/", (issue) => issues.push(issue))
    expect(snapshots).toEqual([])
    expect(skillBodyCancelled).toBe(true)
    expect(issues[0]).toContain("exceeds")
  })
})
