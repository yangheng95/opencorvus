import { afterAll, describe, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { createStreamSocketDecoder, type ParsedStreamEvent } from "@opencorvus-ai/transport-protocol"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Instance } from "@/project/instance"
import { File } from "@/file"
import { InvalidPathError } from "@/file/contracts"
import { parseValidMimeType } from "@/storage/attachment-names"
import { UsageLedger, UsageStats } from "@/usage"
import { collectSnapshotAttachmentReferences } from "@/session/snapshot-transfer"
import { findMcpServerRuntimeNameCollision } from "@/mcp/identity"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { ChannelAttachment } from "@/channel/attachment"
import { memoryExcerptMarkers, memoryIndexTextV1, memorySourceExcerpt } from "@/memory/search-text"
import { Memory } from "@/memory"
import { MemorySearch } from "@/memory/search"
import { Server } from "@/server/server"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import type { Message } from "@/session/message"
import type { InteractiveArtifactRecord } from "@/interactive-artifact/schema"

afterAll(async () => {
  await resetMemoryDatabase()
})

describe("Round 9 Astra Slices AE & AF positive contract suite", () => {
  test("AE-02 & AE-05: file path validation rejects Windows colon drive prefixes and overlong filenames as FileInvalidPathError", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const overlong = `${"a".repeat(260)}.txt`
        await expect(File.create({ path: overlong, type: "file", content: "x" })).rejects.toBeInstanceOf(
          InvalidPathError,
        )
        if (process.platform === "win32") {
          await expect(File.create({ path: "a:b.txt", type: "file", content: "hello" })).rejects.toBeInstanceOf(
            InvalidPathError,
          )
          await expect(File.read("a:b.txt")).rejects.toBeInstanceOf(InvalidPathError)
        }
        const created = await File.create({ path: "valid-r9.txt", type: "file", content: "ok" })
        expect(created.name).toBe("valid-r9.txt")
        const loaded = await File.read("valid-r9.txt")
        expect(loaded.content).toBe("ok")
      },
    })
  }, 30_000)

  test("AE-04 & AE-07 (Y-13): harness stream rejects non-decimal cursors and Mission OpenAPI declares MissingModelConfigError", async () => {
    await using project = await memoryProject()
    const app = Server.App()
    const docRes = await app.request("http://localhost/doc")
    expect(docRes.status).toBe(200)
    const doc = (await docRes.json()) as {
      paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>>
    }
    const dispatch400 = JSON.stringify(doc.paths["/mission/{missionID}/dispatch"]?.post?.responses?.["400"] ?? {})
    const wake400 = JSON.stringify(doc.paths["/mission/wake"]?.post?.responses?.["400"] ?? {})
    expect(dispatch400).toContain("MissingModelConfigError")
    expect(wake400).toContain("MissingModelConfigError")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "AE-04 Cursor Session" })
        const dirParam = encodeURIComponent(project.path)
        for (const badCursor of ["0x2", "1.0", "1e0"]) {
          const res = await app.request(
            `http://localhost/session/${encodeURIComponent(session.id)}/harness/stream?directory=${dirParam}&afterSeq=${encodeURIComponent(badCursor)}&follow=false`,
          )
          expect(res.status).toBe(400)
        }
        const okRes = await app.request(
          `http://localhost/session/${encodeURIComponent(session.id)}/harness/stream?directory=${dirParam}&afterSeq=0&follow=false`,
        )
        expect(okRes.status).toBe(200)
        // follow=false is a finite stream. Join its project lease before disposing the fixture.
        await okRes.text()
      },
    })
  }, 30_000)

  test("AE-06: parseValidMimeType rejects duplicate conflicting media parameters case-insensitively", () => {
    expect(parseValidMimeType("text/plain; charset=utf-8")).toBe("text/plain; charset=utf-8")
    expect(parseValidMimeType("text/plain; charset=utf-8; charset=utf-16")).toBeUndefined()
    expect(parseValidMimeType("text/plain; Charset=utf-8; CHARSET=utf-8")).toBeUndefined()
  })

  test("AF-01: UsageLedger.record rejects negative/fractional/NaN metrics while UsageStats reads cleanly", async () => {
    await using project = await memoryProject()
    const baseTokens = { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 }, total: 15 }
    expect(() =>
      UsageLedger.record({
        providerID: "openai",
        modelID: "gpt-5",
        tokens: { ...baseTokens, input: -1, total: -1 },
        costUSD: 0,
        billing: { status: "priced" },
      }),
    ).toThrow(RangeError)
    expect(() =>
      UsageLedger.record({
        providerID: "openai",
        modelID: "gpt-5",
        tokens: { ...baseTokens, input: 1.5 },
        costUSD: 0,
        billing: { status: "priced" },
      }),
    ).toThrow(RangeError)
    expect(() =>
      UsageLedger.record({
        providerID: "openai",
        modelID: "gpt-5",
        tokens: baseTokens,
        costUSD: -0.01,
        billing: { status: "priced" },
      }),
    ).toThrow(RangeError)
    expect(() =>
      UsageLedger.record({
        providerID: "openai",
        modelID: "gpt-5",
        tokens: { ...baseTokens, input: Number.NaN },
        costUSD: 0,
        billing: { status: "priced" },
      }),
    ).toThrow(RangeError)

    const id = UsageLedger.record({
      providerID: "openai",
      modelID: "gpt-5",
      tokens: baseTokens,
      costUSD: 0.02,
      billing: { status: "priced" },
    })
    expect(Identifier.schema("provider_usage").safeParse(id).success).toBe(true)
    const stats = await UsageStats.read({ period: "day", timeZone: "Asia/Shanghai" })
    expect(stats.current.summary.tokens.total).toBeGreaterThanOrEqual(15)
    expect(stats.current.summary.averageTokensPerCall).toBeGreaterThanOrEqual(0)
    // Verify project fixture remains usable
    expect(project.path.length).toBeGreaterThan(0)
  }, 30_000)

  test("AF-02: collectSnapshotAttachmentReferences accepts one interactive artifact displayed multiple times in one message", () => {
    const message: Message.WithParts = {
      info: {
        id: "msg_01",
        sessionID: "ses_01",
        role: "assistant",
        author: "chat",
        parentID: "msg_00",
        time: { created: 1000, completed: 1005 },
        modelID: "gpt-5",
        providerID: "openai",
        agent: "chat",
        path: { cwd: "/p", root: "/p" },
        cost: 0,
        tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts: [
        { id: "prt_01", sessionID: "ses_01", messageID: "msg_01", type: "interactive-artifact", artifactID: "art_01" },
        { id: "prt_02", sessionID: "ses_01", messageID: "msg_01", type: "interactive-artifact", artifactID: "art_01" },
      ],
    }
    const artifact: InteractiveArtifactRecord = {
      id: "art_01",
      sessionID: "ses_01",
      messageID: "msg_01",
      payload: { schemaVersion: "1", renderer: "document@1", title: "Doc", markdown: "Hello" },
      timeCreated: 1001,
      timeUpdated: 1001,
    }
    expect(collectSnapshotAttachmentReferences([message], "prj_01", [artifact])).toEqual([])
    expect(() => collectSnapshotAttachmentReferences([message], "prj_01", [artifact, artifact])).toThrow(
      "Duplicate or unreferenced artifact",
    )
  })

  test("AF-03 & AF-08: config validation rejects colliding MCP sanitized server IDs and query-bearing publicUrl", async () => {
    const collision = findMcpServerRuntimeNameCollision({
      af_one: { type: "remote", transport: "streamable-http", url: "https://example.com/a" },
      "af.one": { type: "remote", transport: "streamable-http", url: "https://example.com/b" },
    })
    expect(collision).toEqual({ left: "af.one", right: "af_one", projected: "af_one" })

    await expect(
      validateConfigModelReferences({
        prompt_profile: { active: "base" },
        permission_mode: "full_access",
        mcp: {
          af_one: { type: "remote", transport: "streamable-http", url: "https://example.com/a" },
          "af.one": { type: "remote", transport: "streamable-http", url: "https://example.com/b" },
        },
      }),
    ).rejects.toBeInstanceOf(ConfigCandidateValidationError)

    await expect(
      validateConfigModelReferences({
        prompt_profile: { active: "base" },
        permission_mode: "full_access",
        server: { publicUrl: "http://127.0.0.1:18312/?tenant=af" },
      }),
    ).rejects.toBeInstanceOf(ConfigCandidateValidationError)

    const prev = process.env.OPENCORVUS_PUBLIC_URL
    try {
      process.env.OPENCORVUS_PUBLIC_URL = "http://127.0.0.1:18312/?tenant=af"
      await expect(
        ChannelAttachment.create({ filename: "note.txt", mime: "text/plain", data: "SGVsbG8=" }),
      ).rejects.toThrow("without credentials, query string, or fragment")

      process.env.OPENCORVUS_PUBLIC_URL = "http://127.0.0.1:18312/prefix/"
      const created = await ChannelAttachment.create({ filename: "note.txt", mime: "text/plain", data: "SGVsbG8=" })
      expect(created.url).toBe(`http://127.0.0.1:18312/prefix/channel/attachment/${created.id}`)
    } finally {
      if (prev === undefined) delete process.env.OPENCORVUS_PUBLIC_URL
      else process.env.OPENCORVUS_PUBLIC_URL = prev
    }
  })

  test("AF-10 & AF-11: memory FTS indexing and excerpts handle NUL bytes and decomposed Hangul (NFD)", async () => {
    const nulSource = "alphaonly\u0000betatail"
    const markers = memoryExcerptMarkers()
    using sqlite = new SQLite(":memory:")
    sqlite.exec("CREATE VIRTUAL TABLE passage USING fts5(text)")
    sqlite.run("INSERT INTO passage VALUES(?)", [memoryIndexTextV1(nulSource)])
    const stmt = sqlite.query<{ text: string }, [string, string, string]>(
      "SELECT highlight(passage, 0, ?, ?) AS text FROM passage WHERE passage MATCH ?",
    )
    const hitAlpha = stmt.get(markers.start, markers.end, '"alphaonly"')!.text
    const hitBeta = stmt.get(markers.start, markers.end, '"betatail"')!.text
    expect(memorySourceExcerpt(nulSource, hitAlpha, markers).text).toContain("alphaonly")
    expect(memorySourceExcerpt(nulSource, hitBeta, markers).text).toContain("betatail")

    const nfdHangul = "\u1107\u1161\u1103\u1161" // decomposed 바다
    const nfcHangul = "\uBC14\uB2E4"
    expect(memoryIndexTextV1(nfdHangul)).toBe(nfcHangul)

    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Memory.writeFile({
          projectId: Instance.project.id,
          title: "AF10-11 Note",
          kind: "note",
          source: "user",
          content: `Prefix ${nulSource} and Hangul ${nfdHangul} suffix.`,
        })
        const fileAlpha = MemorySearch.search({
          projectId: Instance.project.id,
          query: "alphaonly",
          resultUnit: "file",
        })
        expect(fileAlpha.length).toBe(1)
        expect(fileAlpha[0]!.excerpt).toContain("alphaonly")

        const fileBeta = MemorySearch.search({
          projectId: Instance.project.id,
          query: "betatail",
          resultUnit: "file",
        })
        expect(fileBeta.length).toBe(1)
        expect(fileBeta[0]!.excerpt).toContain("betatail")

        const byNfc = MemorySearch.search({
          projectId: Instance.project.id,
          query: nfcHangul,
          resultUnit: "file",
        })
        const byNfd = MemorySearch.search({
          projectId: Instance.project.id,
          query: nfdHangul,
          resultUnit: "file",
        })
        expect(byNfc.length).toBe(1)
        expect(byNfd.length).toBe(1)
        expect(byNfd[0]!.excerpt).toContain(nfdHangul)
      },
    })
  }, 30_000)

  test("AF-12: stream socket decoder folds SSE id and retry across metadata-only blocks like SDK parser", () => {
    const events: Array<{ data: string; parsed: ParsedStreamEvent }> = []
    const decode = createStreamSocketDecoder((data, parsed) => events.push({ data, parsed }))
    decode(JSON.stringify({ type: "response", status: 200, statusText: "OK", streaming: true }))
    const wire = new TextEncoder().encode("id: 7\r\nretry: 41\r\n\r\nevent: msg\r\ndata: 你好😀\r\n\r\n")
    decode(wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength))
    decode(JSON.stringify({ type: "end" }))
    expect(events).toEqual([
      {
        data: "你好😀",
        parsed: { data: "你好😀", event: "msg", id: "7", retry: 41 },
      },
    ])
  })
})
