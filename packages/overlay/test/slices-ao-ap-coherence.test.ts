import { describe, expect, test } from "bun:test"
import {
  canSaveSquadConfiguration,
  collectSquadConfigurationUpdates,
} from "../src/components/settings/expert-squad/configuration-draft"
import { formatGenerationNotes } from "../src/components/settings/rsi-genome/presentation"

describe("Slices AO-AP overlay pure-logic coherence contracts", () => {
  test("AP-01: Clear -> Keep preserves the original optional text value without emitting null deletion", () => {
    const fields = [
      {
        key: "team",
        label: "Audit team",
        type: "text" as const,
        required: false,
        configured: true,
        value: "North",
      },
    ]
    const values = { team: "North" }

    // Toggling Clear ON sets clears.team = true without wiping values.team
    const clearedUpdates = collectSquadConfigurationUpdates(fields, values, { team: true })
    expect(clearedUpdates).toEqual({ team: null })
    expect(canSaveSquadConfiguration({ fields }, values, { team: true }, false)).toBe(true)

    // Toggling Keep (clears.team = false) restores original value with zero pending updates
    const keptUpdates = collectSquadConfigurationUpdates(fields, values, { team: false })
    expect(keptUpdates).toEqual({})
    expect(canSaveSquadConfiguration({ fields }, values, { team: false }, false)).toBe(false)
  })

  test("AP-07: formatGenerationNotes preserves authored notes alongside changed assets", () => {
    const authored = {
      title: "修订 prompts/modes/coding.txt",
      hypothesis: "修订 prompts/modes/coding.txt",
      versionNotes: "Tightened coding review rubric for edge cases.",
      changedAssets: [
        {
          kind: "prompt" as const,
          key: "prompts/modes/coding.txt",
          action: "added" as const,
          bytesDelta: 42,
        },
      ],
    }
    expect(formatGenerationNotes(authored)).toBe("Tightened coding review rubric for edge cases.")
  })
})
