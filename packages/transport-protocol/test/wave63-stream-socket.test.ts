import { expect, test } from "bun:test"
import {
  createStreamSocketDecoder, decodeStreamSocketAdmission, decodeStreamSocketControl,
  STREAM_EVENT_MAX_BYTES, StreamEventOverflowError,
} from "../src/stream-socket"

const response = { type: "response", status: 200, statusText: "OK", streaming: true } as const
const failure = { type: "error", message: "Request failed" } as const
const end = { type: "end" } as const

test("stream admission and control fields retain their wire types", () => {
  expect(decodeStreamSocketAdmission({ ticket: "test-ticket" })).toEqual({ ticket: "test-ticket" })
  for (const ticket of [null, 123, "", "one two", "bad,protocol"])
    expect(() => decodeStreamSocketAdmission({ ticket })).toThrow("Invalid stream socket ticket")
  expect(decodeStreamSocketControl(response)).toEqual(response)
  for (const raw of [
    null, {}, { type: "other" }, { type: "error", message: false }, { type: "response" },
    { ...response, status: 200.1 }, { ...response, status: 600 }, { ...response, status: "200" },
    { ...response, status: 500 }, { ...response, statusText: 1 }, { ...response, streaming: "false" },
  ]) expect(() => decodeStreamSocketControl(raw)).toThrow(TypeError)
})

test("a streaming response admits binary events until its terminal control", () => {
  const next = createStreamSocketDecoder()
  const bytes = new TextEncoder().encode("data: hello\n\n").slice().buffer
  expect(next(JSON.stringify(response))).toEqual(response)
  expect(next(bytes)).toEqual({ type: "data", bytes })
  expect(next(JSON.stringify(end))).toEqual(end)
  expect(() => next(bytes)).toThrow("after termination")
})

test("dispatch, rejection and mid-stream failures settle with the original error", () => {
  for (const first of [undefined, { ...response, status: 409, streaming: false }, response]) {
    const next = createStreamSocketDecoder()
    if (first) expect(next(JSON.stringify(first))).toEqual(first)
    expect(next(JSON.stringify(failure))).toEqual(failure)
    expect(() => next(JSON.stringify(end))).toThrow("after termination")
  }
})

test("data, end and repeated response have explicit ordering errors", () => {
  for (const first of [undefined, { ...response, streaming: false }]) {
    const next = createStreamSocketDecoder()
    if (first) next(JSON.stringify(first))
    expect(() => next(new ArrayBuffer(1))).toThrow("data requires a streaming response")
    expect(() => next(JSON.stringify(end))).toThrow("end requires a streaming response")
  }
  const next = createStreamSocketDecoder()
  next(JSON.stringify(response))
  expect(() => next(JSON.stringify(response))).toThrow("Duplicate stream socket response")
})

test("fragmented UTF-8, mixed delimiters and an unterminated final event preserve data", () => {
  const events: string[] = []
  const next = createStreamSocketDecoder(data => events.push(data))
  next(JSON.stringify(response))
  for (const byte of new TextEncoder().encode(": ping\r\ndata: 你好\r\ndata: 🌊\r\n\r\ndata: two\n\ndata:last")) {
    next(Uint8Array.of(byte).buffer)
  }
  expect(next(JSON.stringify(end))).toEqual(end)
  expect(events).toEqual(["你好\n🌊", "two", "last"])
})

test("the byte budget resets per event and overflow terminates the socket decoder", () => {
  const events: string[] = []
  const next = createStreamSocketDecoder(data => events.push(data))
  next(JSON.stringify(response))
  next(new ArrayBuffer(STREAM_EVENT_MAX_BYTES - 2))
  next(new TextEncoder().encode("\n\ndata: admitted\n\n").buffer)
  expect(events).toEqual(["admitted"])
  const chunk = new ArrayBuffer(STREAM_EVENT_MAX_BYTES / 4)
  for (let i = 0; i < 4; i++) next(chunk)
  expect(() => next(Uint8Array.of(65).buffer)).toThrow(StreamEventOverflowError)
  expect(() => next(JSON.stringify(end))).toThrow("after termination")
})

test("socket preserves mixed delimiters and terminal data at every UTF-8 byte split", () => {
  const bytes = new TextEncoder().encode("data: 你好\r\rdata: a\r\ndata: 🎤\r\n\r\ndata:\n\ndata: last")
  for (let cut = 0; cut <= bytes.length; cut++) {
    const events: string[] = []
    const next = createStreamSocketDecoder(data => events.push(data))
    next(JSON.stringify(response))
    next(bytes.slice(0, cut).buffer)
    next(bytes.slice(cut).buffer)
    next(JSON.stringify(end))
    expect(events).toEqual(["你好", "a\n🎤", "", "last"])
  }
})

test("stream response reason phrases obey HTTP ByteString limits", () => {
  for (const statusText of ["", "OK\tready", "Caf\u00e9", "\x80\xff"]) {
    const control = { ...response, statusText }
    expect(decodeStreamSocketControl(control)).toEqual(control)
    expect(new Response(null, control).status).toBe(200)
  }
  for (const statusText of ["bad\r", "\n", "\x00", "\x01", "\x0b", "\x1f", "\x7f", "\u0100", "错误"]) {
    expect(() => decodeStreamSocketControl({ ...response, statusText })).toThrow(TypeError)
  }
})
