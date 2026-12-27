import { describe, expect, test } from "bun:test"
import { formatRsiOutcomeNotes, parseRsiChangedAssets } from "../src/components/settings/rsi-presentation"

describe("Slices AO-AP Overlay data contracts", () => {
  test("AP-07: parses changed assets and preserves explicitly authored notes", () => {
    const assets = parseRsiChangedAssets([
      { kind: "meta", key: "meta/policy.json", action: "added", bytesDelta: 20 },
      { kind: "invalid", key: "skip.txt", action: "added" },
    ])
    expect(assets).toEqual([{ kind: "meta", key: "meta/policy.json", action: "added" }])

    const explicit = formatRsiOutcomeNotes(
      {
        title: "Refine meta/policy.json",
        versionNotes: "Operator note: bumped formatting for review.",
        notesSource: "explicit",
        changedAssets: assets,
      },
      (key) => key,
    )
    expect(explicit).toBe("Operator note: bumped formatting for review.")
  })
})
