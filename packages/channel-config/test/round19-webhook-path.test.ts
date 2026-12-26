import { expect, test } from "bun:test"
import { channelEnv, resolveChannel } from "../src"

const line = { token: "fixture", secret: "fixture" }

test("webhook settings and exported environment use the listener's exact URL pathname", () => {
  for (const [raw, expected] of [
    ["line", "/line"],
    ["/", "/"],
    ["///line/./事件/", "/line/%E4%BA%8B%E4%BB%B6/"],
    ["/hooks/v1..2", "/hooks/v1..2"],
  ] as const) {
    const config = { ...line, webhookPath: raw }
    expect(resolveChannel("line", config, {})).toMatchObject({ status: "configured", values: { webhookPath: expected } })
    expect(channelEnv("line", config, {})?.LINE_WEBHOOK_PATH).toBe(expected)
    expect(resolveChannel("line", line, { LINE_WEBHOOK_PATH: raw }).values.webhookPath).toBe(expected)
  }
})

test("invalid webhook paths produce configuration diagnostics at either input boundary", () => {
  for (const webhookPath of [
    "/line?mode=test", "/line#events", "/line incoming", " /line", "/line\n", "x\u0000", "x\u007f",
    "..", "../line", "/line/../private", "/line/.%2e", "/line/%2E%2e/private", "/line\\..\\private", "",
  ]) {
    const invalid = { status: "partial", diagnostic: { code: "invalid_configuration", channel: "line" } }
    expect(resolveChannel("line", { ...line, webhookPath }, { LINE_WEBHOOK_PATH: "/valid" })).toMatchObject(invalid)
    expect(resolveChannel("line", line, { LINE_WEBHOOK_PATH: webhookPath })).toMatchObject(invalid)
  }
})
