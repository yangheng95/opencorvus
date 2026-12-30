import { describe, expect, test } from "bun:test"
import { Recurrence } from "../src/scheduler/recurrence"
import { patchJsonc } from "../src/config/parse"
import { ExpertSquadArchive } from "../src/expert-squad/archive"
import { MCP_PROMPT_NAME_SEPARATOR, projectMcpRuntimeNames } from "../src/mcp/identity"
import { LocalEnvironment } from "../src/config/environment-schema"

describe("Round 51 backend Astra remediation contracts (GW/GX)", () => {
  test("GW-02: Recurrence rejects nonexistent DST gap local time in RDATE and EXDATE", () => {
    const rdateRule =
      "DTSTART:20200101T090000Z\nRRULE:FREQ=DAILY;COUNT=1\nRDATE;TZID=America/New_York:20270314T023000"
    expect(() => Recurrence.parse(rdateRule)).toThrow(/Nonexistent local RDATE/)

    const exdateRule =
      "DTSTART;TZID=America/New_York:20270314T033000\nRRULE:FREQ=DAILY;COUNT=2\nEXDATE;TZID=America/New_York:20270314T023000"
    expect(() => Recurrence.parse(exdateRule)).toThrow(/Nonexistent local EXDATE/)
  })

  test("GX-02: patchJsonc leaves JSONC untouched when deleting nonexistent nested paths with null", () => {
    const original = '{\n  "$schema": "https://opencorvus.ai/config.json"\n}\n'
    const patched = patchJsonc(original, { provider: { "ghost-global": { api: null } } })
    expect(patched).toBe(original)
  })

  test("GX-03: ExpertSquadArchive.normalizeEntryPath rejects trailing dot and Windows-invalid characters", () => {
    expect(() => ExpertSquadArchive.normalizeEntryPath("skills/method/references/note.")).toThrow(
      /unsafe path segment/,
    )
    expect(() => ExpertSquadArchive.normalizeEntryPath("docs/bad?.txt")).toThrow(/unsafe path segment/)
    expect(ExpertSquadArchive.normalizeEntryPath("skills/method/references/note.md")).toBe(
      "skills/method/references/note.md",
    )
  })

  test("GX-04: MCP prompt runtime names use ':' separator so a:b_c and a_b:c coexist cleanly", () => {
    const projected = projectMcpRuntimeNames({
      ownerRef: "mcp-config:prompt",
      separator: MCP_PROMPT_NAME_SEPARATOR,
      capabilities: [
        { serverID: "a", capabilityName: "b_c", value: "from-a" },
        { serverID: "a_b", capabilityName: "c", value: "from-ab" },
      ],
    })
    expect(projected.map((item) => item.runtimeName)).toEqual(["a:b_c", "a_b:c"])
  })

  test("GX-05: LocalEnvironment.variables rejects empty key, '=' in key, and NUL bytes", () => {
    expect(
      LocalEnvironment.safeParse({ name: "env", variables: { VALID_KEY: "ok" } }).success,
    ).toBe(true)
    expect(
      LocalEnvironment.safeParse({ name: "env", variables: { "": "empty" } }).success,
    ).toBe(false)
    expect(
      LocalEnvironment.safeParse({ name: "env", variables: { "BAD=KEY": "1" } }).success,
    ).toBe(false)
    expect(
      LocalEnvironment.safeParse({ name: "env", variables: { GOOD_KEY: "bad\u0000val" } }).success,
    ).toBe(false)
  })
})
