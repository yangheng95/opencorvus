import { describe, expect, test } from "bun:test"
import type { ExpertSquadConfiguration } from "../src/services/expert-squad"
import {
  canSaveSquadConfiguration,
  collectSquadConfigurationUpdates,
  isSquadConfigurationInvalid,
} from "../src/components/settings/expert-squad/configuration-draft"

const sampleConfig: Pick<ExpertSquadConfiguration, "fields"> = {
  fields: [
    { key: "enabled", label: "Enabled", type: "boolean", required: false, configured: true, value: true },
    { key: "endpoint", label: "Endpoint", type: "text", required: true, configured: true, value: "https://api.example.com" },
    { key: "token", label: "API Token", type: "secret", required: true, configured: true },
    { key: "optionalNote", label: "Note", type: "text", required: false, configured: false, value: "" },
  ],
}

describe("expert squad configuration draft validation and dirty tracking", () => {
  test("disables save when all fields match saved configuration", () => {
    const values = { enabled: true, endpoint: "https://api.example.com", token: "", optionalNote: "" }
    expect(collectSquadConfigurationUpdates(sampleConfig.fields, values, {})).toEqual({})
    expect(isSquadConfigurationInvalid(sampleConfig, values, {})).toBe(false)
    expect(canSaveSquadConfiguration(sampleConfig, values, {}, false)).toBe(false)
  })

  test("rejects whitespace-only values for required text and unconfigured secret fields", () => {
    const whitespaceEndpoint = { enabled: true, endpoint: "   ", token: "", optionalNote: "" }
    expect(isSquadConfigurationInvalid(sampleConfig, whitespaceEndpoint, {})).toBe(true)
    expect(canSaveSquadConfiguration(sampleConfig, whitespaceEndpoint, {}, false)).toBe(false)

    const unconfiguredSecret: Pick<ExpertSquadConfiguration, "fields"> = {
      fields: [{ key: "token", label: "API Token", type: "secret", required: true, configured: false }],
    }
    expect(isSquadConfigurationInvalid(unconfiguredSecret, { token: "   " }, {})).toBe(true)
    expect(canSaveSquadConfiguration(unconfiguredSecret, { token: "   " }, {}, false)).toBe(false)
    expect(isSquadConfigurationInvalid(unconfiguredSecret, { token: "sk-live-123" }, {})).toBe(false)
    expect(canSaveSquadConfiguration(unconfiguredSecret, { token: "sk-live-123" }, {}, false)).toBe(true)
  })

  test("collects real text, boolean, secret, and explicit clear changes while ignoring whitespace-only edits", () => {
    const unchangedWhitespace = {
      enabled: true,
      endpoint: "  https://api.example.com  ",
      token: "   ",
      optionalNote: "   ",
    }
    expect(collectSquadConfigurationUpdates(sampleConfig.fields, unchangedWhitespace, {})).toEqual({})
    expect(canSaveSquadConfiguration(sampleConfig, unchangedWhitespace, {}, false)).toBe(false)

    const changed = {
      enabled: false,
      endpoint: "https://next.example.com",
      token: "",
      optionalNote: "v2",
    }
    expect(collectSquadConfigurationUpdates(sampleConfig.fields, changed, { token: true })).toEqual({
      enabled: false,
      endpoint: "https://next.example.com",
      token: null,
      optionalNote: "v2",
    })
    expect(canSaveSquadConfiguration(sampleConfig, changed, { token: true }, false)).toBe(true)
    expect(canSaveSquadConfiguration(sampleConfig, changed, { token: true }, true)).toBe(false)
  })
})
