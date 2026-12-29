import { describe, expect, test } from "bun:test"
import { resolveChannel } from "../src"

describe("Slice EM channel-config positive remediation contracts (EM-14)", () => {
  test("EM-14: resolveChannel accepts valid webhookHost values and reports invalid_configuration for explicit blank webhookHost", () => {
    const valid = resolveChannel(
      "line",
      {
        token: "line-channel-access-token",
        secret: "line-channel-secret",
        webhookHost: "127.0.0.1",
      },
      {},
    )
    expect(valid.status).toBe("configured")
    expect(valid.values.webhookHost).toBe("127.0.0.1")

    const blankFromSettings = resolveChannel(
      "line",
      {
        token: "line-channel-access-token",
        secret: "line-channel-secret",
        webhookHost: "   ",
      },
      {},
    )
    expect(blankFromSettings.status).toBe("partial")
    expect(blankFromSettings.diagnostic).toMatchObject({
      code: "invalid_configuration",
      channel: "line",
    })

    const blankFromEnv = resolveChannel(
      "line",
      {
        token: "line-channel-access-token",
        secret: "line-channel-secret",
      },
      {
        LINE_WEBHOOK_HOST: "   ",
      },
    )
    expect(blankFromEnv.status).toBe("partial")
    expect(blankFromEnv.diagnostic).toMatchObject({
      code: "invalid_configuration",
      channel: "line",
    })
  })
})
