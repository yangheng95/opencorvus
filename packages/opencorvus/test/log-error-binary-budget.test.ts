import { expect, test } from "bun:test"
import { Log } from "@/util/log"
import { MAX_LOG_ERROR_TEXT_CHARS, safeStringify, serializeLogError } from "@/util/log-safety"

test("Log.error summarizes binary Uint8Array and Buffer payloads on Error objects instead of expanding byte indices", async () => {
  await Log.init({ dev: true, print: false })
  const logger = Log.create({ service: "server" })
  const err = Object.assign(new Error("Process execution failed: EPIPE"), {
    stdout: new Uint8Array(512 * 1024),
    stderr: Buffer.alloc(64 * 1024, 65),
    stage: "execution",
  })

  logger.error("request failed", { path: "/vcs", error: err })
  await Log.flush()

  const rawLine = (await Log.read({ lines: 1 })).lines[0]!
  expect(Buffer.byteLength(rawLine)).toBeLessThan(8 * 1024)
  const parsed = JSON.parse(rawLine)
  expect(parsed).toMatchObject({
    level: "error",
    service: "server",
    message: "request failed",
    data: {
      path: "/vcs",
      error: {
        type: "Error",
        message: "Process execution failed: EPIPE",
        stage: "execution",
        stdout: { type: "Uint8Array", byteLength: 512 * 1024 },
        stderr: { type: "Buffer", byteLength: 64 * 1024 },
      },
    },
  })
})

test("Log.warn and serializeLogError bound oversized error strings while preserving the leading diagnostic", async () => {
  await Log.init({ dev: true, print: false })
  const logger = Log.create({ service: "build-agent" })
  const hugeWarning = "git -c failed: " + "warning: LF will be replaced by CRLF\n".repeat(4000)

  logger.warn("build agent: terminal Build observation failed", { error: hugeWarning })
  await Log.flush()

  const rawLine = (await Log.read({ lines: 1 })).lines[0]!
  expect(Buffer.byteLength(rawLine)).toBeLessThan(MAX_LOG_ERROR_TEXT_CHARS + 2048)
  const parsed = JSON.parse(rawLine)
  expect(parsed.data.error).toStartWith("git -c failed: warning: LF will be replaced by CRLF")
  expect(parsed.data.error).toContain("... [truncated ")

  const serialized = serializeLogError(new Error(hugeWarning)) as { message: string }
  expect(serialized.message.length).toBeLessThanOrEqual(MAX_LOG_ERROR_TEXT_CHARS + 64)
  expect(serialized.message).toContain("... [truncated ")
})

test("safeStringify summarizes binary buffers compactly", () => {
  const json = safeStringify({
    bytes: new Uint8Array(4096),
    raw: new ArrayBuffer(2048),
  })
  expect(JSON.parse(json)).toEqual({
    bytes: { type: "Uint8Array", byteLength: 4096 },
    raw: { type: "ArrayBuffer", byteLength: 2048 },
  })
})
