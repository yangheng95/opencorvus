import { describe, expect, test } from "bun:test"
import { LIVE_OUTPUT_PREVIEW_BYTES, LIVE_PROGRESS_MIN_INTERVAL_MS } from "../src/tool/live-metadata-sink"
import { SHELL_LIVE_PROGRESS_MIN_BYTES, ShellOutputAccumulator, shellLiveProgressMetadata } from "../src/shell/output"

describe("Bash live durable progress", () => {
  test("keeps a monotone real byte coordinate after the visible preview truncates", () => {
    const preview = "x".repeat(LIVE_OUTPUT_PREVIEW_BYTES + 1)
    const boundedPrefix = "x".repeat(LIVE_OUTPUT_PREVIEW_BYTES - Buffer.byteLength("\n\n...", "utf8"))
    const first = shellLiveProgressMetadata(preview, 30_001, "CUDA training")
    const second = shellLiveProgressMetadata(preview, 30_007, "CUDA training")

    expect({ first, second }).toEqual({
      first: {
        output: boundedPrefix + "\n\n...",
        tail: "x".repeat(LIVE_OUTPUT_PREVIEW_BYTES),
        output_bytes: 30_001,
        description: "CUDA training",
      },
      second: {
        output: boundedPrefix + "\n\n...",
        tail: "x".repeat(LIVE_OUTPUT_PREVIEW_BYTES),
        output_bytes: 30_007,
        description: "CUDA training",
      },
    })
  })

  test("bounds durable sample frequency by real elapsed output or real byte growth", () => {
    const captured = new ShellOutputAccumulator()
    const samples: number[] = []
    const observe = (bytes: number, now: number) => {
      captured.append("stdout", Buffer.alloc(bytes, 65))
      const sample = captured.takeProgress("build", now)
      if (sample) samples.push(sample.output_bytes)
    }
    observe(1, 0)
    observe(1, LIVE_PROGRESS_MIN_INTERVAL_MS - 1)
    observe(1, LIVE_PROGRESS_MIN_INTERVAL_MS)
    observe(SHELL_LIVE_PROGRESS_MIN_BYTES - 1, LIVE_PROGRESS_MIN_INTERVAL_MS + 1)
    observe(1, LIVE_PROGRESS_MIN_INTERVAL_MS + 2)
    expect(samples).toEqual([1, 3, 3 + SHELL_LIVE_PROGRESS_MIN_BYTES])
  })

  test("keeps raw byte identity across split UTF-8 chunks and bounds CJK preview bytes", () => {
    const encoded = Buffer.from("训练", "utf8")
    const accumulator = new ShellOutputAccumulator()
    const decoded =
      accumulator.append("stdout", encoded.subarray(0, 2)) +
      accumulator.append("stdout", encoded.subarray(2, 4)) +
      accumulator.append("stdout", encoded.subarray(4)) +
      accumulator.end()
    const cjk = "训".repeat(LIVE_OUTPUT_PREVIEW_BYTES)
    const bounded = shellLiveProgressMetadata(cjk, Buffer.byteLength(cjk, "utf8"), "CJK")

    expect({ decoded, bytes: accumulator.outputBytes, metadata: accumulator.metadata("split"), bounded }).toEqual({
      decoded: "训练",
      bytes: encoded.length,
      metadata: { output: "训练", tail: "训练", output_bytes: encoded.length, description: "split" },
      bounded: {
        output: "训".repeat(Math.floor((LIVE_OUTPUT_PREVIEW_BYTES - Buffer.byteLength("\n\n...")) / 3)) + "\n\n...",
        tail: "训".repeat(Math.floor(LIVE_OUTPUT_PREVIEW_BYTES / 3)),
        output_bytes: Buffer.byteLength(cjk, "utf8"),
        description: "CJK",
      },
    })
    expect(Buffer.byteLength(bounded.output, "utf8")).toBeLessThanOrEqual(LIVE_OUTPUT_PREVIEW_BYTES)
  })
})
