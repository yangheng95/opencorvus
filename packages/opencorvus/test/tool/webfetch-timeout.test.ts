import { afterEach, describe, expect, test } from "bun:test"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { Tool } from "../../src/tool/tool"
import { WebFetchParameters, executeWebFetch } from "../../src/tool/webfetch"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("webfetch timeout validation", () => {
  test("schema rejects zero, negative, and non-finite timeout values", () => {
    for (const timeout of [0, -1, -0.05, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const parsed = WebFetchParameters.safeParse({
        url: "https://example.com",
        timeout,
      })
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.error.issues.some((issue) => issue.path[0] === "timeout")).toBe(true)
      }
    }

    for (const timeout of [undefined, 0.05, 30, 120]) {
      const parsed = WebFetchParameters.safeParse({
        url: "https://example.com",
        ...(timeout === undefined ? {} : { timeout }),
      })
      expect(parsed.success).toBe(true)
    }
  })

  test("executeWebFetch rejects non-positive and non-finite timeouts before issuing a request", async () => {
    await using project = await memoryProject("webfetch-invalid-timeout")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "WebFetch timeout validation" })
        const executionAuthority = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "conversation" },
        })
        const context: Tool.Context = {
          sessionID: session.id,
          messageID: "message_webfetch_timeout",
          callID: "call_webfetch_timeout",
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          executionAuthority,
          executionSurface: Tool.executionSurface(["webfetch"], []),
          metadata() {},
        }

        for (const timeout of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
          await expect(
            executeWebFetch({ url: "http://127.0.0.1:1/unreachable", format: "text", timeout }, context),
          ).rejects.toThrow(`Invalid timeout value: ${timeout}. Timeout must be a positive number of seconds.`)
        }
      },
    })
  })
})
