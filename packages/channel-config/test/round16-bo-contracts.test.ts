import { describe, expect, test } from "bun:test"
import { channelServiceBase, resolveChannel } from "../src/resolve"

describe("Round 16 channel-config contracts (BO-10, BO-11)", () => {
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
