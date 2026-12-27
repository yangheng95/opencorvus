import { expect, test } from "bun:test"
import { formatErrorDetails, formatErrorSummary } from "../src/utils/error-details"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"

function error(message: string, cause?: unknown): Error {
  const value = new Error(message, cause === undefined ? undefined : { cause })
  value.stack = `Error: ${message}`
  return value
}

test("formats every original error and value in a nested cause chain", () => {
  const root = error("End of central directory not found")
  expect(formatErrorDetails(error("ZIP preview: INVALID_ARCHIVE", error("archive read failed", root))))
    .toBe("Error: ZIP preview: INVALID_ARCHIVE\n\ncause:\nError: archive read failed\n\ncause:\nError: End of central directory not found")
  expect(formatErrorDetails(error("transport failed", { code: "CONNECTION_RESET", phase: "read" })))
    .toBe('Error: transport failed\n\ncause:\n{\n  "code": "CONNECTION_RESET",\n  "phase": "read"\n}')
})

test("retains the complete HTTP response and request identity inside a cause", () => {
  const cause = Object.assign(error("upstream read failed"), {
    method: "GET", status: 422, path: "file/download?path=原件.zip", requestID: "owned-request-1",
    body: { code: "INVALID_RESOURCE", message: "原件读取失败" },
  })
  expect(formatErrorDetails(error("ZIP preview failed", cause))).toBe([
    "Error: ZIP preview failed", "cause:\nHTTP GET 422 file/download?path=原件.zip", "Request ID: owned-request-1",
    "Error: upstream read failed", 'response body:\n{\n  "code": "INVALID_RESOURCE",\n  "message": "原件读取失败"\n}',
  ].join("\n\n"))
})

test("formats aggregate members, repeated siblings and the aggregate cause in their original order", () => {
  const shared = error("member read failed", "source interrupted")
  const aggregate = new AggregateError([shared, shared, "cleanup failed"], "archive failed", { cause: error("owner stopped") })
  aggregate.stack = "AggregateError: archive failed"
  expect(formatErrorDetails(aggregate)).toBe([
    "AggregateError: archive failed", "Error: member read failed\n\ncause:\nsource interrupted",
    "Error: member read failed\n\ncause:\nsource interrupted", "cleanup failed", "cause:\nError: owner stopped",
  ].join("\n\n"))
})

test("returns an explicit circular-reference diagnostic for ordinary and aggregate ancestors", () => {
  const cyclic = error("cycle")
  cyclic.cause = cyclic
  expect(formatErrorDetails(cyclic)).toBe("Error: cycle\n\ncause:\n[Circular error reference: Error: cycle]")
  const aggregate = new AggregateError([], "aggregate cycle")
  aggregate.stack = "AggregateError: aggregate cycle"
  aggregate.errors.push(aggregate)
  expect(formatErrorDetails(aggregate)).toBe("AggregateError: aggregate cycle\n\n[Circular error reference: AggregateError: aggregate cycle]")
})

test("uses the canonical committed-config diagnostic projection inside the cause chain", () => {
  const body = {
    name: "ProjectConfigCommittedReconcileError",
    data: { committed: true, message: "Saved; runtime reconciliation failed", config: { syntheticSnapshot: "retained business data" }, failures: ["project runtime failed"] },
  }
  const receipt = Object.assign(error("request failed"), { method: "PATCH", status: 409, path: "config", body })
  const expected = { name: body.name, data: { committed: true, message: body.data.message, failures: body.data.failures } }
  expect(formatErrorDetails(error("configuration failed", receipt))).toBe([
    "Error: configuration failed", "cause:\nHTTP PATCH 409 config",
    "ProjectConfigCommittedReconcileError: Saved; runtime reconciliation failed", "response body:\n" + JSON.stringify(expected, null, 2),
  ].join("\n\n"))
  expect(receipt.body).toEqual(body)
})

test("formatErrorSummary extracts concise readable messages without minified stack frames", () => {
  const timeoutCause = error("The operation timed out.")
  const switchError = error("Failed to set directory", timeoutCause)
  switchError.stack = "Error: Failed to set directory\n    at qf (http://127.0.0.1:14989/ui/assets/main-CAUR0n2b.js:150:16540)\n    at async Pc (http://127.0.0.1:14989/ui/assets/main-CAUR0n2b.js:146:33678)"
  expect(formatErrorSummary(switchError)).toBe("Failed to set directory: The operation timed out.")

  expect(
    formatErrorSummary(
      "Error: Failed to set directory at qf (http://127.0.0.1:14989/ui/assets/main-CAUR0n2b.js:150:16540) at async Pc (http://127.0.0.1:14989/ui/assets/main-CAUR0n2b.js:146:33678)",
    ),
  ).toBe("Failed to set directory")

  const apiLike = Object.assign(error("API 503 task/tsk_1/conversation: Service overloaded"), {
    summary: "API 503: Service overloaded",
  })
  expect(formatErrorSummary(apiLike)).toBe("API 503: Service overloaded")

  const cyclic = error("cycle")
  cyclic.cause = cyclic
  expect(formatErrorSummary(cyclic)).toBe("cycle")
})

test("formatErrorSummary localizes raw browser fetch failures while formatErrorDetails preserves raw transport text", async () => {
  setLocaleData("en-US", enUS)
  setLocaleData("zh-CN", zhCN)
  const networkErr = new TypeError("Failed to fetch")
  networkErr.stack = "TypeError: Failed to fetch"
  try {
    await setLocale("zh-CN")
    expect(formatErrorSummary(networkErr)).toBe("OpenCorvus 后端无法访问，实时数据暂不可用。")
    await setLocale("en-US")
    expect(formatErrorSummary(networkErr)).toBe("OpenCorvus backend is unreachable — live data is unavailable.")
    expect(formatErrorDetails(networkErr)).toContain("TypeError: Failed to fetch")
  } finally {
    await setLocale("en-US")
  }
})
