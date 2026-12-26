import { expect, test } from "bun:test"
import {
  createStreamSocketDecoder,
  type ParsedStreamEvent,
  STREAM_EVENT_MAX_BYTES,
  StreamEventOverflowError,
} from "../src/stream-socket"

const response = { type: "response", status: 200, statusText: "OK", streaming: true } as const
const end = { type: "end" } as const
const encode = (text: string) => Uint8Array.from(new TextEncoder().encode(text)).buffer

test("the last LF of a CRLF separator belongs to the eight MiB frame, even across socket messages", () => {
  const sizes: number[] = []
  const next = createStreamSocketDecoder(data => sizes.push(data.length))
  expect(next(JSON.stringify(response))).toEqual(response)
  const length = STREAM_EVENT_MAX_BYTES - "data: \r\n\r\n".length
  next(encode("data: " + "a".repeat(length) + "\r\n\r"))
  next(encode("\n"))
  next(encode("data: " + "a".repeat(length + 1) + "\r\n\r"))
  expect(() => next(encode("\n"))).toThrow(StreamEventOverflowError)
  expect(sizes).toEqual([length])
})

test("a standalone CR at the byte limit commits at clean end or before a new block", () => {
  const sizes: number[] = []
  const next = createStreamSocketDecoder(data => sizes.push(data.length))
  next(JSON.stringify(response))
  const length = STREAM_EVENT_MAX_BYTES - "data: \r\r".length
  const bytes = encode("data: " + "a".repeat(length) + "\r\r")
  next(bytes)
  next(bytes)
  expect(next(JSON.stringify(end))).toEqual(end)
  expect(sizes).toEqual([length, length])
})

test("response, binary data and clean end deliver the original named events and metadata", () => {
  const received: Array<[string, ParsedStreamEvent]> = []
  const next = createStreamSocketDecoder((data, parsed) => received.push([data, parsed]))
  expect(next(JSON.stringify(response))).toEqual(response)
  const bytes = encode("event: ready\nid: 42\nretry: 250\ndata: 项目\ndata: one\n\nevent: frame\nid: 43\nretry: 0\ndata: two")
  expect(next(bytes)).toEqual({ type: "data" as const, bytes })
  expect(next(JSON.stringify(end))).toEqual(end)
  expect(received).toEqual([
    ["项目\none", { event: "ready", id: "42", retry: 250, data: "项目\none" }],
    ["two", { event: "frame", id: "43", retry: 0, data: "two" }],
  ])
})

test("malformed UTF-8 terminates the decoder before the next cursor", () => {
  const next = createStreamSocketDecoder()
  next(JSON.stringify(response))
  const bytes = new Uint8Array(encode("data: x\n\ndata: next\n\n"))
  bytes[6] = 0xff
  expect(() => next(bytes.buffer)).toThrow(TypeError)
  expect(() => next(JSON.stringify(end))).toThrow("after termination")
})

test("a failed dispatch terminates a multi-event frame at the failed delta", () => {
  const error = new Error("delta rejected")
  const next = createStreamSocketDecoder(() => { throw error })
  next(JSON.stringify(response))
  expect(() => next(encode("data: first\n\ndata: later\n\n"))).toThrow(error)
  expect(() => next(JSON.stringify(end))).toThrow("after termination")
})
