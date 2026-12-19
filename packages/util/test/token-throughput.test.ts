import { describe, expect, test } from "bun:test"
import {
  computeLiveStreamingTokensPerSec,
  countScriptCharacters,
  createStepTimingTracker,
  estimateCharacterTokens,
  estimateTokenCount,
  formatDurationCompact,
  formatTokensPerSecValue,
  isHiddenReasoningStep,
  resolveStepThroughput,
  summarizeStepThroughputs,
  weightScriptCounts,
} from "../src/token-throughput"

describe("token-throughput shared core", () => {
  test("estimates Latin and CJK scripts with consistent density weights", () => {
    const latin = "Hello world from OpenCorvus"
    expect(countScriptCharacters(latin)).toEqual({ dense: 0, latin: latin.length })
    expect(estimateTokenCount(latin)).toBe(Math.round(latin.length / 4))

    const cjk = "你好世界测试一下"
    expect(countScriptCharacters(cjk)).toEqual({ dense: cjk.length, latin: 0 })
    expect(estimateTokenCount(cjk)).toBe(Math.round(cjk.length / 1.5))

    const mixed = "修复 HUD 吞吐速率"
    const counts = countScriptCharacters(mixed)
    expect(counts.dense).toBe(6)
    expect(counts.latin).toBe(5)
    expect(weightScriptCounts(counts)).toBeCloseTo(6 / 1.5 + 5 / 4, 5)
    expect(estimateCharacterTokens(40)).toBe(10)
    expect(estimateCharacterTokens(0)).toBe(0)
  })

  test("computes pure decode throughput when decode window and output tokens are sufficient", () => {
    const result = resolveStepThroughput(
      { output: 120, reasoning: 60 },
      { durationMs: 4200, firstTokenMs: 1200, outputDurationMs: 3000 },
    )
    expect(result).toEqual({
      outputTokens: 180,
      durationMs: 4200,
      generationMs: 3000,
      firstTokenMs: 1200,
      tokensPerSec: 60,
      basis: "decode",
    })
  })

  test("falls back to full step duration for hidden reasoning so silent thinking does not create artificial spikes", () => {
    const result = resolveStepThroughput(
      { output: 50, reasoning: 1500 },
      { durationMs: 10_000, firstTokenMs: 9_400, outputDurationMs: 600, hiddenReasoning: true },
    )
    expect(result).toEqual({
      outputTokens: 1550,
      durationMs: 10_000,
      generationMs: 10_000,
      firstTokenMs: 9_400,
      tokensPerSec: 155,
      basis: "step",
    })
  })

  test("falls back to full step duration for short single-packet bursts and 1-token replies", () => {
    const burst = resolveStepThroughput(
      { output: 80, reasoning: 0 },
      { durationMs: 2_000, firstTokenMs: 1_960, outputDurationMs: 40 },
    )
    expect(burst?.basis).toBe("step")
    expect(burst?.generationMs).toBe(2_000)
    expect(burst?.tokensPerSec).toBe(40)

    const oneToken = resolveStepThroughput(
      { output: 1, reasoning: 0 },
      { durationMs: 1_000, firstTokenMs: 800, outputDurationMs: 200 },
    )
    expect(oneToken?.basis).toBe("step")
    expect(oneToken?.generationMs).toBe(1_000)
    expect(oneToken?.tokensPerSec).toBe(1)
  })

  test("returns null for unmeasured or zero-output steps", () => {
    expect(resolveStepThroughput({ output: 0, reasoning: 0 }, { durationMs: 1000 })).toBeNull()
    expect(resolveStepThroughput({ output: 50, reasoning: 0 }, undefined)).toBeNull()
    expect(resolveStepThroughput({ output: 50, reasoning: 0 }, { durationMs: 0 })).toBeNull()
  })

  test("detects both zero-char hidden reasoning and brief summarized reasoning", () => {
    expect(
      isHiddenReasoningStep({
        reasoningTokens: 400,
        streamedReasoningChars: 0,
        streamedReasoningTokenWeight: 0,
      }),
    ).toBe(true)

    expect(
      isHiddenReasoningStep({
        reasoningTokens: 1200,
        streamedReasoningChars: 80,
        streamedReasoningTokenWeight: 20,
      }),
    ).toBe(true)

    expect(
      isHiddenReasoningStep({
        reasoningTokens: 600,
        streamedReasoningChars: 1600,
        streamedReasoningTokenWeight: 400,
      }),
    ).toBe(false)

    expect(
      isHiddenReasoningStep({
        reasoningTokens: 0,
        streamedReasoningChars: 0,
        streamedReasoningTokenWeight: 0,
      }),
    ).toBe(false)
  })

  test("tracks monotonic step timing while subtracting overlapping provider tool pauses", () => {
    let clock = 1000
    const tracker = createStepTimingTracker(() => clock)

    tracker.startStep()
    clock = 1500
    tracker.markOutput()
    clock = 2000
    tracker.pause("tool_a")
    clock = 2200
    tracker.pause("tool_b")
    clock = 3000
    tracker.resume("tool_a")
    clock = 3500
    tracker.resume("tool_b")
    clock = 4500

    const captured = tracker.finish({ output: 150, reasoning: 0 })
    expect(captured).toEqual({
      durationMs: 2000,
      firstTokenMs: 500,
      outputDurationMs: 1500,
    })
  })

  test("captures hiddenReasoning flag accurately via step timing tracker", () => {
    let clock = 0
    const tracker = createStepTimingTracker(() => clock)

    tracker.startStep()
    clock = 5000
    tracker.markReasoningOutput("Short summary")
    clock = 5500
    const summarized = tracker.finish({ output: 40, reasoning: 800 })
    expect(summarized).toEqual({
      durationMs: 5500,
      firstTokenMs: 5000,
      outputDurationMs: 500,
      hiddenReasoning: true,
    })

    tracker.startStep()
    clock = 6000
    tracker.markReasoningOutput("Step by step analysis of every single module and contract in detail. ".repeat(12))
    clock = 8000
    const verbatim = tracker.finish({ output: 100, reasoning: 220 })
    expect(verbatim).toEqual({
      durationMs: 2500,
      firstTokenMs: 500,
      outputDurationMs: 2000,
    })
  })

  test("computes weighted multi-step average without Simpson's paradox", () => {
    const step1 = resolveStepThroughput(
      { output: 10, reasoning: 0 },
      { durationMs: 2000, firstTokenMs: 1000, outputDurationMs: 1000 },
    )! // 10 tok/s
    const step2 = resolveStepThroughput(
      { output: 1000, reasoning: 0 },
      { durationMs: 11_000, firstTokenMs: 1000, outputDurationMs: 10_000 },
    )! // 100 tok/s

    const summary = summarizeStepThroughputs([step1, step2])
    expect(summary).toEqual({
      measuredSteps: 2,
      totalOutputTokens: 1010,
      totalGenerationMs: 11_000,
      // Weighted: 1010 / 11s = 91.8 tok/s (unweighted mean would have been 55.0 tok/s)
      averageTokensPerSec: 91.8,
      averageFirstTokenMs: 1000,
      latest: step2,
    })
  })

  test("applies live streaming warmup thresholds and formats rates and durations cleanly", () => {
    expect(computeLiveStreamingTokensPerSec({ estimatedTokens: 3, elapsedMs: 500 })).toBeNull()
    expect(computeLiveStreamingTokensPerSec({ estimatedTokens: 10, elapsedMs: 200 })).toBeNull()
    expect(computeLiveStreamingTokensPerSec({ estimatedTokens: 34, elapsedMs: 500 })).toBe(68)

    expect(formatTokensPerSecValue(0.04)).toBe("<0.1")
    expect(formatTokensPerSecValue(4.24)).toBe("4.2")
    expect(formatTokensPerSecValue(68.46)).toBe("68.5")
    expect(formatTokensPerSecValue(99.96)).toBe("100")
    expect(formatTokensPerSecValue(142.3)).toBe("142")

    expect(formatDurationCompact(420)).toBe("420ms")
    expect(formatDurationCompact(1240)).toBe("1.24s")
    expect(formatDurationCompact(14_240)).toBe("14.2s")
    expect(formatDurationCompact(75_000)).toBe("1m 15s")
    expect(formatDurationCompact(120_000)).toBe("2m")
  })
})
