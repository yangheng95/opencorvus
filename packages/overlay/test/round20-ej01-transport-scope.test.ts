import { describe, expect, test } from "bun:test"
import { configure } from "../src/services/api-state"
import { buildUrl } from "../src/services/tauri-stream"

describe("Round 20 EJ-01: transport buildUrl preserves HTTP method when resolving directory scope", () => {
  test("PATCH /work-ledger/project/:id/pin omits ?directory= even when an active project directory is set", () => {
    configure({ serverUrl: "http://127.0.0.1:18255", directory: "C:\\temp\\active-project" })
    try {
      const pinUrl = buildUrl("/work-ledger/project/prj_test_1/pin", undefined, "http://127.0.0.1:18255", "PATCH")
      expect(pinUrl.pathname).toBe("/work-ledger/project/prj_test_1/pin")
      expect(pinUrl.searchParams.get("directory")).toBeNull()

      const sessionUrl = buildUrl("/session", undefined, "http://127.0.0.1:18255", "GET")
      expect(sessionUrl.pathname).toBe("/session")
      expect(sessionUrl.searchParams.get("directory")).toBe("C:\\temp\\active-project")
    } finally {
      configure({ directory: "" })
    }
  })
})
