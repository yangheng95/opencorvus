import { describe, expect, test } from "bun:test"
import { parseGoogleChatServiceAccountJson, resolveChannel } from "../src/resolve"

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

test("Google Chat validates the optional token endpoint with a fixed diagnostic", () => {
  const account = { client_email: "bot@example.test", private_key: "test-only" }
  for (const token_uri of [undefined, "https://example.test/token", "http://[::1]:8080/token"]) {
    const raw = JSON.stringify({ ...account, token_uri })
    expect(parseGoogleChatServiceAccountJson(raw)).toEqual(JSON.parse(raw))
  }
  for (const token_uri of [null, 12, "", " ", "/token", "ftp://example.test", "https:token", "http://[bad"]) {
    const serviceAccount = JSON.stringify({ ...account, token_uri })
    expect(resolveChannel("googlechat", { serviceAccount, authAudience: "test" }, {}).diagnostic).toEqual({
      channel: "googlechat",
      code: "invalid_configuration",
      message: "GOOGLECHAT_SERVICE_ACCOUNT_JSON token_uri must be an absolute HTTP or HTTPS URL.",
    })
  }
})
