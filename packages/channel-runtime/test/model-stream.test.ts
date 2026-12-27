import { expect, test } from "bun:test"
import { STREAM_EVENT_MAX_BYTES, StreamEventOverflowError } from "@opencorvus-ai/transport-protocol"
import { modelStream } from "../src/model-stream"

const encode = (text: string) => new TextEncoder().encode(text)
async function collect(chunks: Uint8Array[], requireDone = false) {
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  }))
  const values = []
  for await (const value of modelStream(response, new AbortController().signal, "provider", requireDone)) values.push(value)
  return values
}

test("model events preserve fragmented Unicode, multiline JSON and completion", async () => {
  const bytes = encode('data: {"text":\r\ndata: "𠮷😀"}\r\n\r\ndata: {"id":2}\n\ndata: [DONE]\n\n')
  expect(await collect(Array.from(bytes, byte => Uint8Array.of(byte)), true)).toEqual([{ text: "𠮷😀" }, { id: 2 }])
  await expect(collect([encode("data: {}\n\n")], true)).rejects.toThrow("stream ended before [DONE]")
  await expect(collect([encode("data: {}\n")])).rejects.toThrow("incomplete stream")
  await expect(collect([Uint8Array.of(255, 10, 10)])).rejects.toBeInstanceOf(TypeError)
})

test("model events include framing in the shared byte budget and reset at each boundary", async () => {
  const line = "data: {}"
  const event = encode(line.padEnd(STREAM_EVENT_MAX_BYTES - 4) + "\r\n\r\n")
  expect(await collect([event, event])).toEqual([{}, {}])
  const oversized = encode(line.padEnd(STREAM_EVENT_MAX_BYTES - 3) + "\r\n\r")
  await expect(collect([oversized, encode("\n")])).rejects.toBeInstanceOf(StreamEventOverflowError)
  await expect(collect([encode("x".repeat(STREAM_EVENT_MAX_BYTES + 1))])).rejects.toBeInstanceOf(StreamEventOverflowError)
  const half = encode("data: ".padEnd(STREAM_EVENT_MAX_BYTES / 2 - 1) + "\n")
  await expect(collect([half, half, encode("\n")])).rejects.toBeInstanceOf(StreamEventOverflowError)
})
