import { expect, test } from "bun:test"
import { createStreamSocketDecoder, decodeStreamSocketAdmission, decodeStreamSocketControl } from "../src/stream-socket"

const response = { type: "response", status: 200, statusText: "OK", streaming: true }
const failure = { type: "error", message: "Request failed" }
const end = { type: "end" }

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
  const bytes = new TextEncoder().encode("data: hello\n\n").buffer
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
