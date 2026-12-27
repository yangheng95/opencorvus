import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { observeWindowsRequest, windowsTargetExitCode } from "../src/windows-supervisor-receipts"

describe("Round 8 Windows supervisor post-start cancellation receipt (AA-07)", () => {
  test("preserves cancellation_reason on target_exit while keeping ordinary exit code decoding intact", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "opencorvus-win-receipt-"))
    try {
      const base = {
        request_id: "req_1",
        runtime_occurrence_id: "occ_1",
        helper_pid: 0xffffffff,
        target_pid: 2002,
        target_process_instance_id: "win32:2002",
      }
      await writeFile(
        path.join(dir, "ready.json"),
        JSON.stringify({ protocol: 3, detached: false, ...base }),
        "utf8",
      )
      await writeFile(
        path.join(dir, "root-exit.json"),
        JSON.stringify({ protocol: 2, ...base, exit_code: 1 }),
        "utf8",
      )
      await writeFile(
        path.join(dir, "settled.json"),
        JSON.stringify({
          protocol: 2,
          stage: "target_ready",
          active_processes: 0,
          ...base,
          terminal: { kind: "target_exit", cancellation_reason: "cancel_requested" },
        }),
        "utf8",
      )

      const reader = observeWindowsRequest({
        directory: dir,
        requestID: base.request_id,
        runtimeOccurrenceID: base.runtime_occurrence_id,
        helperPID: base.helper_pid,
        detached: false,
      })
      const settlement = await reader.readSettlement()
      expect(settlement).toBeDefined()
      expect(settlement!.stage).toBe("target_ready")
      if (settlement!.stage === "target_ready" && settlement!.terminal.kind === "target_exit") {
        expect(settlement!.terminal.exit_code).toBe(1)
        expect(settlement!.terminal.cancellation_reason).toBe("cancel_requested")
      }
      expect(windowsTargetExitCode(settlement!)).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
