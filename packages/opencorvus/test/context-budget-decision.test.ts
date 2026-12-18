import { RequestBudget } from "@/session/request-budget"
import type { ModelMessage } from "ai"
import { describe, expect, test } from "bun:test"
import { Token } from "../src/util/token"
import { SessionLoop } from "../src/session/loop"

describe("token estimate", () => {
  test("incremental script counts retain the exact escaped whole-payload estimate", () => {
    const before = JSON.stringify({ content: "前缀😀" + "REFERENCE" + "suffix" })
    const replacement = '中文<"&😀\\\n'.repeat(130)
    const old = Token.countScripts("REFERENCE")
    const next = Token.countScripts(JSON.stringify(replacement).slice(1, -1))
    const base = Token.countScripts(before)
    expect(
      Token.estimateCounts({ dense: base.dense + next.dense - old.dense, latin: base.latin + next.latin - old.latin }),
    ).toBe(Token.estimate(JSON.stringify({ content: "前缀😀" + replacement + "suffix" })))
  })
  test("splits a string into dense-script and latin characters", () => {
    expect(Token.countScripts("abc")).toEqual({ dense: 0, latin: 3 })
    expect(Token.countScripts("财务报表")).toEqual({ dense: 4, latin: 0 })
    expect(Token.countScripts("報表 report")).toEqual({ dense: 2, latin: 7 })
    // Surrogate pairs count as one character, not two code units.
    expect(Token.countScripts("\u{20000}")).toEqual({ dense: 1, latin: 0 })
  })

  test("charges Han, Kana, and Hangul more per character than latin prose", () => {
    const latin = "abcdefghijkl" // 12 characters
    const han = "财务报表分析统计汇总合并" // 12 characters

    expect(Token.estimate(latin)).toBe(3)
    expect(Token.estimate(han)).toBe(8)
    expect(Token.estimate("ひらがなカタカナ")).toBeGreaterThan(Token.estimate("hiraganakatakana"))
    expect(Token.estimate("한글문서")).toBeGreaterThan(Token.estimate("hang"))
  })

  test("does not regress the latin ratio the character fallback assumes", () => {
    const latin = "x".repeat(400)
    expect(Token.estimate(latin)).toBe(Token.estimateCharacters(latin.length))
  })

  test("treats empty and non-finite input as zero", () => {
    expect(Token.estimate("")).toBe(0)
    expect(Token.estimateCharacters(0)).toBe(0)
    expect(Token.estimateCharacters(Number.NaN)).toBe(0)
    expect(Token.estimateCharacters(-10)).toBe(0)
  })
})

describe("predictive compaction decision", () => {
  const base = {
    totalTokensEst: 100_000,
    limit: 90_000,
    usableBudget: 100_000,
    systemTokensEst: 5_000,
    toolSchemaTokensEst: 5_000,
    messagePayloadTokensEst: 80_000,
    mediaTokensEst: 0,
    toolSchemaBudgetRatio: 0.5,
  }

  test("reports exhausted known capacity and skips a request that fits", () => {
    expect(SessionLoop.predictiveCompactionDecision({ ...base, usableBudget: 0 })).toEqual({
      kind: "fail-prompt-budget",
      reason: "post-compaction-still-over",
    })
    expect(SessionLoop.predictiveCompactionDecision({ ...base, totalTokensEst: 80_000 })).toEqual({ kind: "skip" })
  })

  test("compacts when the compressible body can absorb the overflow", () => {
    expect(SessionLoop.predictiveCompactionDecision({ ...base, totalTokensEst: 89_999 })).toEqual({ kind: "skip" })
    expect(SessionLoop.predictiveCompactionDecision({ ...base, totalTokensEst: 90_000 })).toEqual({ kind: "compact" })
    expect(SessionLoop.predictiveCompactionDecision(base)).toEqual({ kind: "compact" })
  })

  test("fails fast when tool schemas alone overrun their share of the budget", () => {
    expect(SessionLoop.predictiveCompactionDecision({ ...base, toolSchemaTokensEst: 60_000 })).toEqual({
      kind: "fail-tool-schema",
    })
  })

  test("fails when even a perfect compaction leaves the request over budget", () => {
    expect(
      SessionLoop.predictiveCompactionDecision({
        ...base,
        systemTokensEst: 45_000,
        toolSchemaTokensEst: 44_000,
      }),
    ).toEqual({ kind: "fail-prompt-budget", reason: "post-compaction-still-over" })
  })

  test("fails when the compressible body is smaller than the overflow it must absorb", () => {
    expect(SessionLoop.predictiveCompactionDecision({ ...base, messagePayloadTokensEst: 8_000 })).toEqual({
      kind: "fail-prompt-budget",
      reason: "nothing-to-compress",
    })
  })

  test("allows historical media to be reduced with the message history", () => {
    expect(
      SessionLoop.predictiveCompactionDecision({
        ...base,
        totalTokensEst: 120_000,
        messagePayloadTokensEst: 25_000,
        mediaTokensEst: 85_000,
      }),
    ).toEqual({ kind: "compact" })
  })

  test("a Chinese payload reaches the compaction decision the latin ratio would have missed", () => {
    // 40,000 Han characters: the old chars/4 estimate read 10,000 tokens and
    // skipped; the script-aware estimate reads ~26,667 and compacts.
    const payload = "财务报表分析".repeat(6_666) + "财务报表"
    const messagePayloadTokensEst = Token.estimate(payload)

    expect(Token.estimateCharacters(payload.length)).toBeLessThan(20_000)
    expect(messagePayloadTokensEst).toBeGreaterThan(20_000)

    expect(
      SessionLoop.predictiveCompactionDecision({
        ...base,
        totalTokensEst: 10_000 + messagePayloadTokensEst,
        limit: 20_000,
        usableBudget: 25_000,
        systemTokensEst: 5_000,
        toolSchemaTokensEst: 5_000,
        messagePayloadTokensEst,
      }),
    ).toEqual({ kind: "compact" })
  })
})

describe("model message payload estimate", () => {
  test("compression diagnostics rank source text and native media by their actual budget positions", () => {
    const data = "YWJj".repeat(20_000)
    const image = { type: "image-data", mediaType: "image/png", data } as const
    const file = { type: "file", filename: "photo.png", mediaType: "image/png", data: Buffer.alloc(50_000) } as const
    const write = {
      type: "tool-call", toolCallId: "embed", toolName: "write",
      input: { filePath: "brand.url", content: "data:image/png;base64," + data.slice(0, 20_000) },
    } as const
    const result = (bytes: string) => ({
      type: "tool-result" as const, toolCallId: "pair", toolName: "read",
      output: { type: "content" as const, value: [{ ...image, data: bytes }, { ...image, data: bytes }] },
    })
    const messages: ModelMessage[] = [
      { role: "user", content: [file] },
      { role: "tool", content: [result(data)] },
      { role: "assistant", content: [write] },
    ]
    const cost = (part: unknown, mediaTokensEst: number) => {
      const json = JSON.stringify(part)
      return { chars: json.length, tokensEst: Token.estimate(json) + mediaTokensEst, mediaTokensEst }
    }
    const marker = "[image bytes omitted from text-token estimate]"
    expect(SessionLoop.summarizeModelMessagePayloads(messages)).toMatchObject([
      { messageIndex: 2, toolCallId: "embed", ...cost(write, 0) },
      { messageIndex: 1, toolCallId: "pair", ...cost(result(marker), 3_200) },
      { messageIndex: 0, mediaType: "image/png", ...cost({ ...file, data: marker }, 1_600) },
    ])
  })

  test("payload diagnostics preserve text density, ties and original indexes before limiting", () => {
    const text = "配色".repeat(100)
    const parts = [{ type: "text" as const, text: "x".repeat(300) }, { type: "text" as const, text }]
    expect(SessionLoop.summarizeModelMessagePayloads([
      { role: "user", content: parts }, { role: "assistant", content: text }, { role: "user", content: text },
    ], 2)).toMatchObject([
      { messageIndex: 0, partIndex: 1, chars: JSON.stringify(parts[1]).length },
      { messageIndex: 1, partIndex: 0, chars: JSON.stringify(text).length, tokensEst: Token.estimate(JSON.stringify(text)) },
    ])
  })

  test("predicts compaction from the full text of source assets and short icon descriptors", () => {
    const source = "data:image/png;base64," + "YWJj".repeat(20_000)
    const icons = Array.from({ length: 16 }, (_, i) => ({
      type: "image", mime: "image/svg+xml", data: 'data:image/svg+xml,<svg id="图标' + i + '"/>',
    }))
    for (const [input, action] of [
      [{ filePath: "asset.url", content: source }, "compact"],
      [{ icons }, "skip"],
    ] as const) {
      const messages: ModelMessage[] = [{ role: "assistant", content: [
        { type: "tool-call", toolName: "save", toolCallId: "icons", input },
      ] }]
      const budget = RequestBudget.estimate({ messages })
      expect(SessionLoop.predictiveCompactionDecision({
        ...budget, limit: 15_000, usableBudget: 18_000, toolSchemaBudgetRatio: 0.5,
      })).toEqual({ kind: action })
      const encoded = JSON.stringify(messages)
      expect(budget.messagePayloadChars).toBe(encoded.length)
      expect(budget.totalTokensEst).toBe(Token.estimate(encoded))
    }
  })

  test("counts a shared object as media only at the native delivery position", () => {
    const url = "data:image/png;base64," + "YWJj".repeat(1_000)
    const file = { type: "file-data", mediaType: "image/png", data: url } as const
    const history = (delivered: typeof file): ModelMessage[] => [
      { role: "user", content: [{ type: "text", text: url }] },
      { role: "assistant", content: [{ type: "tool-call", toolName: "inspect", toolCallId: "a", input: file }] },
      { role: "tool", content: [
        { type: "tool-result", toolName: "inspect", toolCallId: "a", output: { type: "json", value: { source: file } } },
        { type: "tool-result", toolName: "read", toolCallId: "b", output: { type: "content", value: [
          { type: "text", text: url }, delivered,
        ] } },
      ] },
    ]
    const encoded = JSON.stringify(history({ ...file, data: "[image bytes omitted from text-token estimate]" }))
    expect(RequestBudget.estimateModelMessagePayload(history(file))).toEqual({
      mediaCounts: { image: 1, pdf: 0, audio: 0, video: 0, file: 0 },
      mediaTokensEst: 1_600,
      messagePayloadChars: encoded.length,
      messagePayloadTokensEst: Token.estimate(encoded),
    })
  })

  test("prices native media in user, assistant and tool content with their declared modalities", () => {
    const bytes = Buffer.alloc(16_000)
    const messages: ModelMessage[] = [
      { role: "user", content: [{ type: "image", image: bytes }] },
      { role: "assistant", content: [{ type: "reasoning-file", mediaType: "audio/wav", data: bytes }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "read", toolCallId: "r", output: {
        type: "content", value: [
          { type: "file", mediaType: "image", data: { type: "data", data: bytes } },
          { type: "image-url", url: "https://example.test/icon.png" },
          { type: "file-url", mediaType: "application/pdf", url: "https://example.test/guide.pdf" },
        ],
      } }] },
    ]
    const budget = RequestBudget.estimateModelMessagePayload(messages)
    expect(budget.mediaCounts).toEqual({ image: 3, pdf: 1, audio: 1, video: 0, file: 0 })
    expect(budget.mediaTokensEst).toBe(9_600)
    expect(budget.messagePayloadChars).toBeLessThan(1_000)
  })

  test("generic and message estimates use the same serialized argument values", () => {
    const input = {
      label: { toJSON: (key: string) => "图标 " + key },
      alias: { toJSON: () => undefined },
      points: [undefined, 4, 12],
    }
    const messages: ModelMessage[] = [{ role: "assistant", content: [
      { type: "tool-call", toolName: "annotate", toolCallId: "point", input },
    ] }]
    const encoded = JSON.stringify(messages)
    expect(RequestBudget.estimateJsonValueChars(messages)).toBe(encoded.length)
    expect(RequestBudget.estimateJsonValueTokens(messages)).toBe(Token.estimate(encoded))
    expect(RequestBudget.estimateModelMessagePayload(messages)).toMatchObject({
      messagePayloadChars: encoded.length, messagePayloadTokensEst: Token.estimate(encoded),
    })
  })

  test("reports characters and a script-aware token estimate for the same payload", () => {
    const estimate = RequestBudget.estimateModelMessagePayload([
      { role: "user", content: [{ type: "text", text: "把季度财务报表整理成可复核的资料包" }] },
    ] as never)

    expect(estimate.messagePayloadChars).toBeGreaterThan(0)
    expect(estimate.messagePayloadTokensEst).toBeGreaterThan(Token.estimateCharacters(estimate.messagePayloadChars))
  })

  test("keeps inline media out of the text estimate and charges it as media", () => {
    const estimate = RequestBudget.estimateModelMessagePayload([
      {
        role: "user",
        content: [{ type: "file", mediaType: "image/png", data: `data:image/png;base64,${"A".repeat(50_000)}` }],
      },
    ] as never)

    expect(estimate.messagePayloadChars).toBeLessThan(1_000)
    expect(estimate.mediaCounts.image).toBeGreaterThan(0)
    expect(estimate.mediaTokensEst).toBeGreaterThan(0)
  })
})
