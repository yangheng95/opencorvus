import { describe, expect, test } from "bun:test"
import {
  ChannelCatalog,
  channelInfo,
  channelEnv,
  channelRequiredFields,
  findChannelWebhookListenerConflict,
  normalizeWebhookBindHost,
  resolveChannel,
  resolveChannelWebhookListener,
  webhookBindHostsOverlap,
} from "../src"

describe("Round 13 Slice AT channel-config remediation (AT-14, AT-15)", () => {
  test("AT-14: ChannelCatalog specs, fields, placeholders, and implementation metadata are deeply immutable", () => {
    expect(Object.isFrozen(ChannelCatalog)).toBe(true)

    const telegram = channelInfo("telegram")
    expect(Object.isFrozen(telegram)).toBe(true)
    expect(Object.isFrozen(telegram.implementation)).toBe(true)
    expect(Object.isFrozen(telegram.fields)).toBe(true)

    const tokenField = telegram.fields.find((field) => field.key === "token")
    expect(tokenField).toBeDefined()
    expect(Object.isFrozen(tokenField)).toBe(true)
    if (tokenField?.placeholder) {
      expect(Object.isFrozen(tokenField.placeholder)).toBe(true)
    }

    expect(() => {
      ;(tokenField as { required?: boolean }).required = false
    }).toThrow(TypeError)

    expect(channelRequiredFields("telegram").map((field) => field.key)).toEqual(["token"])
    const resolved = resolveChannel("telegram", { token: "123456:valid-token" }, {})
    expect(resolved.status).toBe("configured")
    expect(resolved.values.token).toBe("123456:valid-token")
  })

  test("AT-15: equivalent IPv6 loopback and wildcard host spellings normalize canonically and detect port conflicts", () => {
    expect(normalizeWebhookBindHost("::1", "0.0.0.0")).toBe("::1")
    expect(normalizeWebhookBindHost("[::1]", "0.0.0.0")).toBe("::1")
    expect(normalizeWebhookBindHost("0:0:0:0:0:0:0:1", "0.0.0.0")).toBe("::1")
    expect(normalizeWebhookBindHost("[0:0:0:0:0:0:0:1]", "0.0.0.0")).toBe("::1")
    expect(normalizeWebhookBindHost("0:0:0:0:0:0:0:0", "127.0.0.1")).toBe("::")
    expect(normalizeWebhookBindHost("[::]", "127.0.0.1")).toBe("::")
    expect(normalizeWebhookBindHost("LOCALHOST", "0.0.0.0")).toBe("127.0.0.1")

    expect(webhookBindHostsOverlap("::1", "0:0:0:0:0:0:0:1")).toBe(true)
    expect(webhookBindHostsOverlap("[::1]", "0:0:0:0:0:0:0:1")).toBe(true)
    expect(webhookBindHostsOverlap("0:0:0:0:0:0:0:0", "127.0.0.1")).toBe(true)
    expect(webhookBindHostsOverlap("127.0.0.1", "::1")).toBe(false)

    const feishu = resolveChannelWebhookListener("feishu", { webhookHost: "::1" }, 18292)
    const line = resolveChannelWebhookListener("line", { webhookHost: "0:0:0:0:0:0:0:1" }, 18292)
    expect(feishu).toEqual({ channelID: "feishu", host: "::1", port: 18292 })
    expect(line).toEqual({ channelID: "line", host: "::1", port: 18292 })
    expect(findChannelWebhookListenerConflict([feishu!], line!)).toEqual(feishu)
  })
})

test("resolved listener, adapter input and environment share one bind host", () => {
  const hostKey = channelInfo("line").fields.find(field => field.key === "webhookHost")!.env!
  for (const [input, host] of [
    ["[::1]", "::1"],
    ["0:0:0:0:0:0:0:1", "::1"],
    ["[FE80:0:0:0:0:0:0:1%Eth0]", "fe80::1%Eth0"],
    ["fe80::1%Eth0", "fe80::1%Eth0"],
  ] as const) {
    const raw = { ...Object.fromEntries(channelRequiredFields("line").map(field => [field.key, "test"])), webhookHost: input }
    const resolved = resolveChannel("line", raw, {})
    expect(resolved.values.webhookHost).toBe(host)
    expect(channelEnv("line", raw, {})?.[hostKey]).toBe(host)
    expect(resolveChannelWebhookListener("line", resolved.values, 65535)).toEqual({ channelID: "line", host, port: 65535 })
  }
  expect(resolveChannelWebhookListener("line", {}, 0)).toEqual({ channelID: "line", host: "0.0.0.0", port: 0 })
  const ports = [-1, 0, 100.5, 65535, 65536].flatMap(port => resolveChannelWebhookListener("line", {}, port)?.port ?? [])
  expect(ports).toEqual([0, 65535])
  const settings = ["0", "1.5", "65535", "65536"].flatMap(webhookPort =>
    resolveChannelWebhookListener("line", { webhookPort })?.port ?? [],
  )
  expect(settings).toEqual(ports)
  for (const webhookHost of ["[::1]:16666", "[::1", "::1]", "[[::1]]", "localhost:80", "[localhost]", "fe80::1%"]) {
    expect(resolveChannel("line", { webhookHost }, {}).diagnostic).toMatchObject({ code: "invalid_configuration", channel: "line" })
  }
})
