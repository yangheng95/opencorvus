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
    const snapshots = await Discovery.pull("https://skills.example.test/catalog/", (issue) => issues.push(issue.message))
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
    const snapshots = await Discovery.pull("https://skills.example.test/oversized-index/", (issue) => issues.push(issue.message))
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
    const snapshots = await Discovery.pull("https://skills.example.test/oversized-file/", (issue) => issues.push(issue.message))
    expect(snapshots).toEqual([])
    expect(skillBodyCancelled).toBe(true)
    expect(issues[0]).toContain("exceeds")
  })

  test("rejects remote skill name traversal and multi-segment names before fetching skill files", async () => {
    const requestedUrls: string[] = []
    const indexPayload = JSON.stringify({
      skills: [
        { name: "..", description: "escape parent", files: ["SKILL.md"] },
        { name: ".", description: "current dir", files: ["SKILL.md"] },
        { name: "nested/skill", description: "nested path", files: ["SKILL.md"] },
      ],
    })
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      return new Response(indexPayload, { status: 200, headers: { "content-type": "application/json" } })
    }) as unknown as typeof fetch

    const issues: string[] = []
    const snapshots = await Discovery.pull("https://skills.example.test/traversal/", (issue) => issues.push(issue.message))
    expect(snapshots).toEqual([])
    expect(requestedUrls).toEqual(["https://skills.example.test/traversal/index.json"])
    expect(issues).toHaveLength(3)
    for (const issue of issues) {
      expect(issue).toContain("Unsafe skill discovery path skill:")
    }
  })

  test("rejects non-HTTP/HTTPS discovery URL schemes", async () => {
    await expect(Discovery.pull("file:///etc/passwd")).rejects.toThrow(
      "Unsupported remote Skill discovery URL scheme: file:",
    )
    await expect(Discovery.pull("data:application/json,{}")).rejects.toThrow(
      "Unsupported remote Skill discovery URL scheme: data:",
    )
  })

  test("accepts normalized path casing variants in requirePublishedSnapshot", async () => {
    const skillName = `round38-case-${crypto.randomUUID()}`
    const source = `https://skills.example.test/case-${crypto.randomUUID()}/`
    const skillBody = `---\nname: ${skillName}\ndescription: round38 case check\n---\n# ${skillName}\n`
    const indexPayload = JSON.stringify({
      skills: [{ name: skillName, description: "round38 case check", files: ["SKILL.md"] }],
    })
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/index.json")) {
        return new Response(indexPayload, { status: 200, headers: { "content-type": "application/json" } })
      }
      return new Response(skillBody, { status: 200, headers: { "content-type": "text/markdown" } })
    }) as unknown as typeof fetch

    const issues: string[] = []
    const snapshots = await Discovery.pull(source, (issue) => issues.push(issue.message))
    expect(issues).toEqual([])
    expect(snapshots).toHaveLength(1)

    const publishedRoot = snapshots[0]!
    const variantRoot =
      process.platform === "win32" && /^[A-Za-z]:/.test(publishedRoot)
        ? `${publishedRoot[0] === publishedRoot[0]!.toUpperCase() ? publishedRoot[0]!.toLowerCase() : publishedRoot[0]!.toUpperCase()}${publishedRoot.slice(1)}`
        : `${publishedRoot}/`

    const manifest = await Discovery.requirePublishedSnapshot(variantRoot, { source, skill: skillName })
    expect(manifest.skill).toBe(skillName)
    expect(manifest.source).toBe(source)
  })
})
