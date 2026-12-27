import { describe, expect, test } from "bun:test"
import { ADAPTER_HINT, bootstrapChannelRuntime } from "../src/index"
import { monitorDiffThreshold } from "../src/bootstrap"

test("monitor configuration distinguishes a zero threshold from the runtime default", () => {
  expect(["0", " 2.5 ", "  ", "Infinity", "NaN", undefined].map(monitorDiffThreshold))
    .toEqual([0, 2.5, undefined, undefined, undefined, undefined])
})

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

test("bootstrap supplies one host listener factory to all eight webhook owners", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ parts: [] }) })
  const opened: number[] = []
  const stopped: number[] = []
  const { runtime } = await bootstrapChannelRuntime({
    env: {
      OPENCORVUS_CHANNEL_SERVER_URL: server.url.origin,
      OPENCORVUS_PROJECT_DIR: process.cwd(),
      FEISHU_APP_ID: "app", FEISHU_APP_SECRET: "local", FEISHU_VERIFICATION_TOKEN: "verify",
      WHATSAPP_ACCESS_TOKEN: "local", WHATSAPP_PHONE_NUMBER_ID: "number",
      WHATSAPP_APP_SECRET: "local", WHATSAPP_VERIFY_TOKEN: "verify",
      GOOGLECHAT_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "test@example.org", private_key: "fixture" }),
      GOOGLECHAT_AUTH_AUDIENCE: "audience",
      MSTEAMS_APP_ID: "app", MSTEAMS_APP_SECRET: "local",
      LINE_CHANNEL_ACCESS_TOKEN: "local", LINE_CHANNEL_SECRET: "local",
      MATTERMOST_SERVER_URL: server.url.origin, MATTERMOST_BOT_TOKEN: "local", MATTERMOST_WEBHOOK_TOKEN: "local",
      WECOM_CORP_ID: "corp", WECOM_SECRET: "local", WECOM_AGENT_ID: "1",
      WECOM_CALLBACK_TOKEN: "local", WECOM_ENCODING_AES_KEY: "a".repeat(43),
      DINGTALK_APP_KEY: "app", DINGTALK_CALLBACK_TOKEN: "local", DINGTALK_ENCODING_AES_KEY: "a".repeat(43),
    },
    serve(options) {
      const listener = Bun.serve({ ...options, hostname: "127.0.0.1", port: 0 })
      const port = listener.port
      if (!port) throw new Error("expected a bound webhook port")
      opened.push(port)
      return {
        port,
        hostname: listener.hostname,
        async stop(force) {
          await listener.stop(force)
          stopped.push(port)
        },
      }
    },
  })
  try {
    const { channels } = await runtime.start()
    expect([...channels].sort()).toEqual(["dingtalk", "feishu", "googlechat", "line", "mattermost", "msteams", "wecom", "whatsapp"])
    expect(new Set(opened).size).toBe(8)
  } finally {
    await runtime.stop()
    await server.stop(true)
  }
  expect(stopped.sort()).toEqual(opened.sort())
})
