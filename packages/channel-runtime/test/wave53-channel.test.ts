import { expect, test } from "bun:test"
import { PollFailure, PollRetry } from "../src/adapters/poll-retry"
import { providerReceipt } from "../src/adapter"
import { splitText } from "@opencorvus-ai/channel-config"

test("a provider minimum survives the local backoff ceiling and success resets jitter", async () => {
  const waits: number[] = []
  const retry = new PollRetry(
    new AbortController().signal,
    () => 0,
    async (ms) => {
      waits.push(ms)
    },
  )
  for (const seconds of ["9", "120"]) {
    await retry.wait(new PollFailure(new Response(null, { status: 429, headers: { "Retry-After": seconds } })))
  }
  retry.reset()
  await retry.wait()
  expect(waits).toEqual([9_000, 120_000, 500])
})

test("segmentation preserves whitespace, indentation and supplementary characters", () => {
  expect(splitText("ab    cd", 2)).toEqual(["ab", "  ", "  ", "cd"])
  const source = "a🎤 \n   \n   b"
  expect(splitText(source, 2).join("")).toBe(source)
  expect(providerReceipt(0)).toEqual({ receipt: "0", providerID: "0" })
  expect(() => providerReceipt(" ")).toThrow("Provider acknowledgement omitted message identity")
})
