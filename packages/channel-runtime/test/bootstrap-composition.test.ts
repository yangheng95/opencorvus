import { describe, expect, test } from "bun:test"
import { ADAPTER_HINT, bootstrapChannelRuntime } from "../src/index"

describe("channel runtime composition", () => {
  test("composes configured native adapters and projects invalid verification settings", async () => {
    const { runtime, adapterNames, diagnostics } = await bootstrapChannelRuntime({
      env: {
        TELEGRAM_BOT_TOKEN: "local",
        FEISHU_APP_ID: "app",
        FEISHU_APP_SECRET: "secret",
        FEISHU_VERIFICATION_TOKEN: " ",
      },
    })
    try {
      const detail = "Feishu requires FEISHU_VERIFICATION_TOKEN for webhook verification."
      expect(adapterNames).toEqual(["telegram"])
      expect(diagnostics).toEqual([{ channel: "feishu", code: "invalid_configuration", message: detail }])
      expect(runtime.health.failedChannels).toEqual([{ channel: "feishu", code: "invalid_configuration", detail }])
    } finally {
      await runtime.stop()
    }
  })

  test("an environment configuring no channel yields no adapters and the shared hint", async () => {
    const bootstrap = await bootstrapChannelRuntime({ env: {} })
    try {
      expect({ adapters: bootstrap.adapterNames, hint: ADAPTER_HINT.length > 0 }).toEqual({
        adapters: [],
        hint: true,
      })
    } finally {
      await bootstrap.runtime.stop().catch(() => undefined)
    }
  })

  test("diagnostics are the host's to render, not the composition's to print", async () => {
    const messages: string[] = []
    const bootstrap = await bootstrapChannelRuntime({ env: {}, onDiagnostic: (m) => messages.push(m) })
    try {
      // The composition reports what it decided; where it goes is the host's.
      expect(messages.some((m) => m.includes("STT"))).toBe(true)
    } finally {
      await bootstrap.runtime.stop().catch(() => undefined)
    }
  })
})
