import { expect, test } from "bun:test"
import type { BrowserDevToolsSnapshot } from "../src/services/browser"
import {
  countDevToolsIssues, filterConsoleItems, filterNetworkEntries, formatDevToolsBytes, formatDevToolsDuration,
} from "../src/utils/browser-devtools"

const request = { timestamp: 1, method: "GET", url: "https://example.org/items", resourceType: "fetch" }
const snapshot: Pick<BrowserDevToolsSnapshot, "console" | "pageErrors" | "network"> = {
  console: [
    { id: "warn", timestamp: 4, level: "warning", text: "Notice" },
    { id: "log", timestamp: 1, level: "debug", text: "Ready" },
    { id: "err", timestamp: 3, level: "error", text: "Failed", url: "main.js" },
  ],
  pageErrors: [{ id: "page", timestamp: 2, message: "Exception", stack: "app.js:2" }],
  network: [
    { ...request, id: "success", status: 200 }, { ...request, id: "http", status: 500, resourceType: "xhr" },
    { ...request, id: "failed", resourceType: "image", failureReason: "Aborted", ok: false },
  ],
}

test("counts each failure once and reports warnings separately", () => {
  expect(countDevToolsIssues(snapshot)).toEqual({ consoleErrors: 1, consoleWarnings: 1, pageErrors: 1, networkErrors: 2, totalErrors: 4 })
})

test("merges page exceptions and logs in chronological order and searches their sources", () => {
  expect(filterConsoleItems(snapshot, "all", "").map((entry) => entry.id)).toEqual(["log", "page", "err", "warn"])
  expect(filterConsoleItems(snapshot, "error", ".JS").map((entry) => entry.text)).toEqual(["Exception", "Failed"])
  expect(filterConsoleItems(snapshot, "warning", "notice")[0].id).toBe("warn")
  expect(filterConsoleItems(snapshot, "log", "ready")[0].id).toBe("log")
})

test("filters HTTP and transport failures and groups fetch with XHR", () => {
  expect(filterNetworkEntries(snapshot.network, "error", "").map((entry) => entry.id)).toEqual(["http", "failed"])
  expect(filterNetworkEntries(snapshot.network, "fetch", "ITEMS").map((entry) => entry.id)).toEqual(["success", "http"])
  expect(filterNetworkEntries(snapshot.network, "all", "aborted")[0].id).toBe("failed")
})

test("formats timing, transfer and unavailable measurements", () => {
  expect([0, 1434, 2202010, null].map((value) => formatDevToolsBytes(value))).toEqual(["0 B", "1.4 KB", "2.1 MB", "—"])
  expect([12, 1240, null].map((value) => formatDevToolsDuration(value))).toEqual(["12 ms", "1.24 s", "—"])
})
