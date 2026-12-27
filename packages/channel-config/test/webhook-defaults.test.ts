import { expect, test } from "bun:test"
import { channelInfo, webhookDefaults } from "../src"

for (const platform of Object.keys(webhookDefaults) as Array<keyof typeof webhookDefaults>) {
  test(platform + " shows the effective listener settings", () => {
    const defaults = webhookDefaults[platform]
    expect(Object.isFrozen(webhookDefaults)).toBe(true)
    expect(Object.isFrozen(defaults)).toBe(true)
    const fields = channelInfo(platform).fields
    for (const [key, value] of Object.entries({
      webhookHost: defaults.host,
      webhookPort: String(defaults.port),
      webhookPath: defaults.path,
    })) {
      expect(fields.find((field) => field.key === key)?.placeholder).toEqual({ kind: "example", value })
    }
  })
}
