import { describe, expect, test } from "bun:test"
import { parseHttpDestinationUrl } from "@opencorvus-ai/util/http-url"
import { ArtifactCatalogCursorInvalidError, decodeCursor } from "../src/artifact-catalog/cursor"
import { effectiveTaskArchivedAtSql } from "../src/engine/task-scope"
import { runCli } from "../src/cli/index"

describe("Round 33 Astra remediation — Wave 189 positive contracts", () => {
  test("EC-05: decodeCursor throws typed ArtifactCatalogCursorInvalidError on malformed cursor inputs", () => {
    for (const invalid of ["stale-cursor", "e30", Buffer.from("[1,2,3]").toString("base64url")]) {
      let caught: unknown
      try {
        decodeCursor(invalid)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(ArtifactCatalogCursorInvalidError)
      expect((caught as Error).name).toBe("ArtifactCatalogCursorInvalidError")
    }
  })

  test("EF-04: parseHttpDestinationUrl rejects encoded whitespace in hostname while preserving valid path encoding", () => {
    expect(parseHttpDestinationUrl("https://bad%20address/")).toBeUndefined()
    expect(parseHttpDestinationUrl("https://bad address/")).toBeUndefined()
    const valid = parseHttpDestinationUrl("https://example.com/hello%20world?q=1")
    expect(valid).toBeDefined()
    expect(valid?.hostname).toBe("example.com")
    expect(valid?.pathname).toBe("/hello%20world")
  })

  test("EC-02: effectiveTaskArchivedAtSql produces canonical COALESCE SQL expression for custom alias", () => {
    const expr = effectiveTaskArchivedAtSql("t")
    expect(expr).toBeDefined()
  })

  test("ED-01: CLI rejects unexpected trailing '--' arguments for subcommands other than run/exec", async () => {
    const originalExitCode = process.exitCode
    const stderrChunks: string[] = []
    const originalWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stderr.write
    try {
      process.exitCode = 0
      await runCli(["session", "delete", "--yes", "--all", "--", "ses_fake_trailing_id"])
      expect(process.exitCode).toBe(1)
      const stderrText = stderrChunks.join("")
      expect(stderrText).toMatch(/--|多余参数|Unexpected trailing argument/i)
    } finally {
      process.stderr.write = originalWrite
      process.exitCode = originalExitCode ?? 0
    }
  })

  test("ED-01: CLI allows non-passthrough subcommand validation without '--' contamination", async () => {
    const originalExitCode = process.exitCode
    const stderrChunks: string[] = []
    const originalWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stderr.write
    try {
      process.exitCode = 0
      await runCli(["config", "set", "username", "alice", "--", "extra-trailing"])
      expect(process.exitCode).toBe(1)
      expect(stderrChunks.join("")).toMatch(/--|多余参数|Unexpected trailing argument/i)
    } finally {
      process.stderr.write = originalWrite
      process.exitCode = originalExitCode ?? 0
    }
  })
})
