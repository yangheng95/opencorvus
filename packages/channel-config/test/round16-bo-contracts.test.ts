import { describe, expect, test } from "bun:test"
import { buildChannelSchema, channelEnv, channelServiceBase, resolveChannel, resolveChannelWebhookListener } from "../src/resolve"

describe("Round 16 channel-config contracts (BO-10, BO-11)", () => {
  test("LINE admits the same scalar ports through schema, environment and listener resolution", () => {
    const schema = buildChannelSchema("line", "Line")
    for (const webhookPort of [0, "0", 18343, " 18343 ", 65535]) {
      const raw = schema.parse({ token: "example", secret: "example", webhookPort })
      const env = channelEnv("line", raw, {})
      expect(env?.LINE_WEBHOOK_PORT).toBe(String(webhookPort))
      for (const resolved of [resolveChannel("line", raw, {}), resolveChannel("line", undefined, env)]) {
        expect(resolved.port).toBe(Number(webhookPort))
        expect(resolveChannelWebhookListener("line", resolved.values, resolved.port)?.port).toBe(Number(webhookPort))
      }
    }
    for (const webhookPort of [-1, 65536, 1.5, "1e3", " ", "invalid", null, [1], true]) {
      expect(schema.safeParse({ webhookPort }).error?.issues[0]?.path).toEqual(["webhookPort"])
      expect(resolveChannel("line", { webhookPort }, {}).diagnostic?.code).toBe("invalid_webhook_port")
    }
  })

  test("BO-10: channelServiceBase and resolveChannel reject explicit port 0 remote URLs", () => {
    expect(channelServiceBase("http://127.0.0.1:18343")).toBe("http://127.0.0.1:18343")
    expect(channelServiceBase("http://127.0.0.1:0")).toBeUndefined()

    const resolved = resolveChannel("mattermost", { url: "http://127.0.0.1:0", botToken: "tok" }, {})
    expect(resolved.diagnostic?.code).toBe("invalid_configuration")
  })

  test("BO-11: resolveChannel rejects non-scalar webhookPort arrays instead of stringifying them", () => {
    const fromArray = resolveChannel("line", { webhookPort: [18343] }, {})
    expect(fromArray.diagnostic?.code).toBe("invalid_webhook_port")
    expect(fromArray.port).toBeUndefined()

    const fromObject = resolveChannel("line", { webhookPort: { port: 18343 } }, {})
    expect(fromObject.diagnostic?.code).toBe("invalid_webhook_port")

    const fromString = resolveChannel("line", { webhookPort: "18343" }, {})
    expect(fromString.diagnostic).toBeUndefined()
    expect(fromString.port).toBe(18343)
  })
})
