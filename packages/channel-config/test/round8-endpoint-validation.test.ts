import { describe, expect, test } from "bun:test"
import { resolveChannel } from "../src/resolve"

describe("Round 8 channel-config HTTP endpoint validation (AA-04)", () => {
  test("rejects malformed Mattermost, Matrix, and Signal endpoint URLs with invalid_configuration", () => {
    const mmBad = resolveChannel("mattermost", {
      enabled: true,
      url: "http://[bad",
      token: "bot-token",
      webhookToken: "hook-token",
    }, {})
    expect(mmBad.status).toBe("partial")
    expect(mmBad.diagnostic).toMatchObject({
      code: "invalid_configuration",
      channel: "mattermost",
    })

    const matrixBad = resolveChannel("matrix", {
      enabled: true,
      homeserver: "ftp://matrix.example.com",
      token: "mat-token",
    }, {})
    expect(matrixBad.status).toBe("partial")
    expect(matrixBad.diagnostic).toMatchObject({
      code: "invalid_configuration",
      channel: "matrix",
    })

    const signalBad = resolveChannel("signal", {
      enabled: true,
      service: "not a url",
      account: "+1234567890",
    }, {})
    expect(signalBad.status).toBe("partial")
    expect(signalBad.diagnostic).toMatchObject({
      code: "invalid_configuration",
      channel: "signal",
    })
  })

  test("accepts valid HTTP(S) Mattermost, Matrix, and Signal endpoint URLs", () => {
    const mmOk = resolveChannel("mattermost", {
      enabled: true,
      url: "https://mattermost.example.com",
      token: "bot-token",
      webhookToken: "hook-token",
    }, {})
    expect(mmOk.status).toBe("configured")
    expect(mmOk.diagnostic).toBeUndefined()

    const matrixOk = resolveChannel("matrix", {
      enabled: true,
      homeserver: "https://matrix.example.com",
      token: "mat-token",
    }, {})
    expect(matrixOk.status).toBe("configured")
    expect(matrixOk.diagnostic).toBeUndefined()
  })
})
