import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { ChangelogError, compareChangelogVersions, parseChangelog } from "../src/changelog"
import { collectOutput } from "../src/process/output"
import {
  computeLiveStreamingTokensPerSec,
  createStepTimingTracker,
  formatTokensPerSecValue,
  resolveStepThroughput,
  summarizeStepThroughputs,
} from "../src/token-throughput"
import { unicodeCaseInsensitiveGlob, unicodeCaseInsensitiveIncludes } from "../src/unicode-search"

describe("Round 14 Slice BF packages/util remediation (BF-05..BF-08, BF-11..BF-12)", () => {
  test("BF-05: unicodeCaseInsensitiveGlob returns a SQLite-unmatchable pattern for NUL-bearing terms", () => {
    const db = new Database(":memory:")
    const pattern = unicodeCaseInsensitiveGlob("ws\0missing")
    for (const candidate of ["", "ws", "ws2", "[]", "]", "ws\0missing", "x"]) {
      const row = db.query("SELECT (? GLOB ?) AS matched").get(candidate, pattern) as { matched: number }
      expect(row.matched).toBe(0)
    }
    expect(unicodeCaseInsensitiveIncludes("Main STRAßE 12", "straße")).toBe(true)
    expect(unicodeCaseInsensitiveIncludes("ws", "ws\0missing")).toBe(false)
    // Ordinary Unicode case-folded search still matches cleanly in SQLite GLOB.
    const normalPattern = unicodeCaseInsensitiveGlob("straße")
    const normalMatch = db.query("SELECT (? GLOB ?) AS matched").get("Main STRAßE 12", normalPattern) as { matched: number }
    expect(normalMatch.matched).toBe(1)
    db.close()
  })

  test("BF-06: collectOutput copies retained bytes so reusable stream buffers cannot overwrite earlier chunks", async () => {
    const shared = new Uint8Array(1)
    const source: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        for (const byte of [0x41, 0x42, 0x43]) {
          shared[0] = byte
          yield shared.subarray(0, 1)
        }
      },
    }
    const observed: string[] = []
    const retained = await collectOutput(
      source,
      () => undefined,
      (chunk) => chunk,
      (chunk) => observed.push(new TextDecoder().decode(chunk)),
    )
    expect(observed).toEqual(["A", "B", "C"])
    expect(new TextDecoder().decode(retained)).toBe("ABC")
  })

  test("BF-07 & BF-08: changelog rejects comment-only/hr-only locales and orders >MAX_SAFE_INTEGER beta numbers accurately", () => {
    const wrap = (enBody: string) =>
      `## v1.0.0 - 2026-12-27\n\n### zh-CN\n\n- 正常发布说明\n\n### en-US\n\n${enBody}\n`

    for (const invalidBody of ["<!--\nDraft only\n-->", "<!-- draft -->", "---", "#### Heading only\n\n---"]) {
      let caught: unknown
      try {
        parseChangelog(wrap(invalidBody))
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ChangelogError)
      expect((caught as ChangelogError).code).toBe("changelog_invalid")
    }

    const valid = parseChangelog(wrap("- Shipped clean change"))
    expect(valid).toHaveLength(1)
    expect(valid[0]!.notes["en-US"]).toBe("- Shipped clean change")

    // Verify repository CHANGELOG.md continues to parse cleanly.
    const repoChangelog = readFileSync(path.resolve(import.meta.dir, "../../../CHANGELOG.md"), "utf8")
    expect(parseChangelog(repoChangelog).length).toBeGreaterThan(0)

    const a = "1.0.0-beta.9007199254740992"
    const b = "1.0.0-beta.9007199254740993"
    expect(compareChangelogVersions(a, b)).toBe(-1)
    expect(compareChangelogVersions(b, a)).toBe(1)
    const parsed = parseChangelog(
      `## v${a} - 2026-12-26\n\n### zh-CN\n\n- 旧测试版\n\n### en-US\n\n- Older beta\n\n` +
        `## v${b} - 2026-12-27\n\n### zh-CN\n\n- 新测试版\n\n### en-US\n\n- Newer beta\n`,
    )
    expect(parsed.map((entry) => entry.version)).toEqual([b, a])
  })

  test("BF-11 & BF-12: step timing partitions durationMs exactly and preserves sub-0.1 positive throughput for <0.1 display", () => {
    const clock = [0, 100.6, 200.2]
    let index = 0
    const tracker = createStepTimingTracker(() => clock[index++]!)
    tracker.startStep()
    tracker.markOutput()
    const captured = tracker.finish({ output: 30 })
    expect(captured).toEqual({
      durationMs: 200,
      firstTokenMs: 101,
      outputDurationMs: 99,
    })
    expect(captured!.firstTokenMs! + captured!.outputDurationMs!).toBe(captured!.durationMs)

    const slow = resolveStepThroughput({ output: 1 }, { durationMs: 30_000 })
    expect(slow).not.toBeNull()
    expect(slow!.tokensPerSec).toBeGreaterThan(0)
    expect(slow!.tokensPerSec).toBeLessThan(0.1)
    expect(formatTokensPerSecValue(slow!.tokensPerSec)).toBe("<0.1")

    const summary = summarizeStepThroughputs([slow!])
    expect(summary).not.toBeNull()
    expect(summary!.averageTokensPerSec).toBeGreaterThan(0)
    expect(formatTokensPerSecValue(summary!.averageTokensPerSec)).toBe("<0.1")

    const liveSlow = computeLiveStreamingTokensPerSec({ estimatedTokens: 4, elapsedMs: 120_000 })
    expect(liveSlow).not.toBeNull()
    expect(liveSlow!).toBeGreaterThan(0)
    expect(formatTokensPerSecValue(liveSlow!)).toBe("<0.1")
  })
})
