import { describe, expect, test } from "bun:test"
import {
  ArtifactSpaceTaskResourceRef,
  TaskCancellationReason,
} from "../src/index"
import { ManagedServerOutcomeSchema } from "../src/native/server"

const VALID_SHA = "a".repeat(64)
const VALID_SNAPSHOT = {
  schema_version: 2 as const,
  project_id: "proj_round7",
  task_id: "tsk_round7",
  snapshot_id: "11111111-2222-4333-8444-555555555555",
  manifest_sha256: VALID_SHA,
}

describe("Round 7 transport-protocol positive contracts (V-03, V-07, V-09)", () => {
  test("V-03: ArtifactSpaceTaskResourceRef accepts canonical tree, relative path, and lowercase RFC 6838 media_type and rejects malformed inputs", () => {
    const valid = ArtifactSpaceTaskResourceRef.safeParse({
      snapshot: VALID_SNAPSHOT,
      tree: "reports",
      path: "summary/output.json",
      media_type: "application/json",
      bytes: 128,
      sha256: VALID_SHA,
    })
    expect(valid.success).toBe(true)

    for (const invalid of [
      { tree: "../escape", path: "ok.txt", media_type: "text/plain" },
      { tree: "manifest.json", path: "ok.txt", media_type: "text/plain" },
      { tree: "constructor", path: "ok.txt", media_type: "text/plain" },
      { tree: "0", path: "ok.txt", media_type: "text/plain" },
      { tree: "reports", path: "../secret.txt", media_type: "text/plain" },
      { tree: "reports", path: "/abs/path.txt", media_type: "text/plain" },
      { tree: "reports", path: "C:/drive.txt", media_type: "text/plain" },
      { tree: "reports", path: "dir\\win.txt", media_type: "text/plain" },
      { tree: "reports", path: "ok.txt", media_type: "TEXT/PLAIN" },
      { tree: "reports", path: "ok.txt", media_type: "text/plain; charset=utf-8" },
      { tree: "reports", path: "ok.txt", media_type: "not-a-mime" },
    ]) {
      const parsed = ArtifactSpaceTaskResourceRef.safeParse({
        snapshot: VALID_SNAPSHOT,
        bytes: 10,
        sha256: VALID_SHA,
        ...invalid,
      })
      expect(parsed.success).toBe(false)
    }
  })

  test("V-07: TaskCancellationReason rejects whitespace-only strings and trims valid non-blank reasons", () => {
    expect(TaskCancellationReason.safeParse("   \t\n  ").success).toBe(false)
    const ok = TaskCancellationReason.safeParse("  user requested stop  ")
    expect(ok.success).toBe(true)
    if (ok.success) expect(ok.data).toBe("user requested stop")
  })

  test("V-09: ManagedServerOutcomeSchema validates ready server URL with parseServerBaseUrl rules", () => {
    const valid = ManagedServerOutcomeSchema.safeParse({
      kind: "ready",
      value: {
        url: "http://127.0.0.1:17900",
        port: 17900,
        pid: 4242,
        occurrenceId: "occ-1",
      },
    })
    expect(valid.success).toBe(true)

    for (const badUrl of [
      "file:///tmp/server",
      "http://127.0.0.1:17900?token=1",
      "http://127.0.0.1:17900#frag",
      "http://user:pass@127.0.0.1:17900",
      "ftp://127.0.0.1:17900",
    ]) {
      const parsed = ManagedServerOutcomeSchema.safeParse({
        kind: "ready",
        value: {
          url: badUrl,
          port: 17900,
          pid: 4242,
          occurrenceId: "occ-1",
        },
      })
      expect(parsed.success).toBe(false)
    }
  })
})
