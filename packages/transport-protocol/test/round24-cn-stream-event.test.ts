import { expect, test } from "bun:test"
import { createEventReader } from "../src/stream-event"

test("only safe unsigned decimal retry fields update the event's retry interval", () => {
  const read = createEventReader()
  const frame = (retry: string) => [...read(new TextEncoder().encode(`data: ready\nretry: ${retry}\n\n`))]
  expect(frame("0")).toEqual([{ data: "ready", retry: 0 }])
  expect(frame("9007199254740991")).toEqual([{ data: "ready", retry: Number.MAX_SAFE_INTEGER }])
  for (const invalid of ["9007199254740992", "9".repeat(320), "-1", "1.25"]) {
    expect(frame("250\nretry: " + invalid)).toEqual([{ data: "ready", retry: 250 }])
    expect(frame(invalid)).toEqual([{ data: "ready", retry: undefined }])
  }
})
