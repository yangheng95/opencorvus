import { describe, expect, spyOn, test } from "bun:test"
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import lockfile from "proper-lockfile"
import type { ChannelAdapter, IncomingMessage } from "../src/adapter"
import { decryptCallbackEnvelope, encryptCallbackEnvelope, encryptedXml } from "../src/adapters/callback-crypto"
import { abortableSleep, createSingleFlightTokenCache } from "../src/adapters/http"
import { MSTeamsActivityAuth } from "../src/adapters/msteams-auth"
import { ChannelRuntime } from "../src/core"

const VALID_AES_KEY = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"

async function signTeamsToken(input: {
  privateKey: CryptoKey
  kid: string
  appId: string
  serviceUrl: string
  nowSeconds: number
}) {
  return new SignJWT({ serviceUrl: input.serviceUrl })
    .setProtectedHeader({ alg: "RS256", kid: input.kid })
    .setIssuer("https://api.botframework.com")
    .setAudience(input.appId)
    .setIssuedAt(input.nowSeconds)
    .setExpirationTime(input.nowSeconds + 300)
    .sign(input.privateKey)
}

describe("round 23 channel-runtime hardening", () => {
  describe("createSingleFlightTokenCache", () => {
    test("refreshes short-lived tokens before expiry instead of clamping to 60 seconds", async () => {
      let calls = 0
      const getToken = createSingleFlightTokenCache(async () => {
        calls += 1
        return { token: `short-token-${calls}`, ttlSeconds: 0.04 }
      })

      expect(await getToken()).toBe("short-token-1")
      expect(await getToken()).toBe("short-token-1")
      expect(calls).toBe(1)

      await new Promise((resolve) => setTimeout(resolve, 35))

      expect(await getToken()).toBe("short-token-2")
      expect(calls).toBe(2)
    })

    test("does not cache tokens with zero or negative ttlSeconds", async () => {
      let calls = 0
      const getToken = createSingleFlightTokenCache(async () => {
        calls += 1
        return { token: `ephemeral-${calls}`, ttlSeconds: 0 }
      })

      expect(await getToken()).toBe("ephemeral-1")
      expect(await getToken()).toBe("ephemeral-2")
      expect(calls).toBe(2)
    })

    test("coalesces concurrent fetches and caches long-lived tokens", async () => {
      let calls = 0
      const getToken = createSingleFlightTokenCache(async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 15))
        return { token: `long-token-${calls}`, ttlSeconds: 3600 }
      })

      const [first, second] = await Promise.all([getToken(), getToken()])
      expect(first).toBe("long-token-1")
      expect(second).toBe("long-token-1")
      expect(await getToken()).toBe("long-token-1")
      expect(calls).toBe(1)
    })

    test("converts synchronous fetcher throws into rejected promises and recovers on retry", async () => {
      let calls = 0
      const getToken = createSingleFlightTokenCache(() => {
        calls += 1
        if (calls === 1) throw new Error("sync token failure")
        return Promise.resolve({ token: "recovered-token", ttlSeconds: 120 })
      })

      await expect(getToken()).rejects.toThrow("sync token failure")
      expect(await getToken()).toBe("recovered-token")
      expect(calls).toBe(2)
    })
  })

  describe("abortableSleep", () => {
    test("resolves immediately for zero, negative, and NaN delays", async () => {
      const started = Date.now()
      await abortableSleep(0)
      await abortableSleep(-10)
      await abortableSleep(Number.NaN)
      expect(Date.now() - started).toBeLessThan(100)
    })

    test("chunks delays beyond the 32-bit signed timer limit without immediate overflow and settles on abort", async () => {
      const controller = new AbortController()
      let settled = false
      const pending = abortableSleep(2_147_483_647 + 60_000, controller.signal).then(() => {
        settled = true
      })

      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(settled).toBe(false)

      controller.abort()
      await pending
      expect(settled).toBe(true)
    })
  })

  describe("callback-crypto", () => {
    test("encrypts and decrypts callback envelopes with a 16-byte random prefix", () => {
      const encrypted = encryptCallbackEnvelope({
        encodingAesKey: VALID_AES_KEY,
        receiveId: "corp-123",
        message: "<xml><Content>hello</Content></xml>",
        random: Buffer.alloc(16, 0x42),
      })

      const decrypted = decryptCallbackEnvelope({
        encodingAesKey: VALID_AES_KEY,
        encrypted,
        receiveId: "corp-123",
      })
      expect(decrypted).toBe("<xml><Content>hello</Content></xml>")
    })

    test("rejects non-16-byte random prefixes with an explicit error", () => {
      expect(() =>
        encryptCallbackEnvelope({
          encodingAesKey: VALID_AES_KEY,
          receiveId: "corp-123",
          message: "payload",
          random: Buffer.alloc(15, 0x01),
        }),
      ).toThrow("callback random prefix must be 16 bytes")

      expect(() =>
        encryptCallbackEnvelope({
          encodingAesKey: VALID_AES_KEY,
          receiveId: "corp-123",
          message: "payload",
          random: Buffer.alloc(17, 0x01),
        }),
      ).toThrow("callback random prefix must be 16 bytes")
    })

    test("rejects mismatched receiveId during decryption", () => {
      const encrypted = encryptCallbackEnvelope({
        encodingAesKey: VALID_AES_KEY,
        receiveId: "corp-expected",
        message: "secret",
        random: Buffer.alloc(16, 0x07),
      })

      expect(() =>
        decryptCallbackEnvelope({
          encodingAesKey: VALID_AES_KEY,
          encrypted,
          receiveId: "corp-other",
        }),
      ).toThrow("callback receive id mismatch")
    })

    test("extracts multi-line CDATA and plain Encrypt XML elements", () => {
      const cdataXml = `<xml>\n  <Encrypt>\n    <![CDATA[\npartA\npartB\n]]>\n  </Encrypt>\n</xml>`
      expect(encryptedXml(cdataXml)).toBe("partA\npartB")

      const plainXml = `<xml>\n  <Encrypt>\n    line1\n    line2\n  </Encrypt>\n</xml>`
      expect(encryptedXml(plainXml)).toBe("line1\n    line2")
    })
  })

  describe("MSTeamsActivityAuth", () => {
    test("trims trailing whitespace on Bearer authorization header", async () => {
      const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true })
      const publicJwk: JWK & { kid: string; endorsements: string[] } = {
        ...(await exportJWK(publicKey)),
        kid: "key-trim",
        endorsements: ["msteams"],
      }
      const nowMs = 1_750_000_000_000
      const serviceUrl = "https://smba.trafficmanager.net/amer/"
      const token = await signTeamsToken({
        privateKey,
        kid: "key-trim",
        appId: "teams-app-1",
        serviceUrl,
        nowSeconds: Math.floor(nowMs / 1000),
      })

      const auth = new MSTeamsActivityAuth({
        appId: "teams-app-1",
        now: () => nowMs,
        metadataURL: "https://metadata.test/openid",
        fetch: (async (url: string | URL | Request) => {
          const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url
          if (href === "https://metadata.test/openid") {
            return Response.json({
              issuer: "https://api.botframework.com",
              jwks_uri: "https://metadata.test/jwks-trim",
            })
          }
          return Response.json({ keys: [publicJwk] })
        }) as typeof fetch,
      })

      const req = new Request("https://bot.test/api/messages", {
        headers: { authorization: `Bearer ${token}   ` },
      })
      expect(await auth.verify(req, { channelId: "msteams", serviceUrl })).toBe(true)
    })

    test("prevents stale in-flight JWKS responses from overwriting keys after metadata refresh", async () => {
      const pair1 = await generateKeyPair("RS256", { extractable: true })
      const pair2 = await generateKeyPair("RS256", { extractable: true })
      const jwk1: JWK & { kid: string; endorsements: string[] } = {
        ...(await exportJWK(pair1.publicKey)),
        kid: "kid-gen-1",
        endorsements: ["msteams"],
      }
      const jwk2: JWK & { kid: string; endorsements: string[] } = {
        ...(await exportJWK(pair2.publicKey)),
        kid: "kid-gen-2",
        endorsements: ["msteams"],
      }

      let nowMs = 1_750_000_000_000
      let metadataCalls = 0
      let releaseStaleJwks!: () => void
      const staleJwksGate = new Promise<void>((resolve) => {
        releaseStaleJwks = resolve
      })
      let staleJwksStarted!: () => void
      const staleJwksStartedPromise = new Promise<void>((resolve) => {
        staleJwksStarted = resolve
      })

      const auth = new MSTeamsActivityAuth({
        appId: "teams-app-race",
        now: () => nowMs,
        metadataURL: "https://metadata.test/openid",
        fetch: (async (url: string | URL | Request) => {
          const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url
          if (href === "https://metadata.test/openid") {
            metadataCalls += 1
            return Response.json({
              issuer: "https://api.botframework.com",
              jwks_uri:
                metadataCalls === 1 ? "https://metadata.test/jwks-v1" : "https://metadata.test/jwks-v2",
            })
          }
          if (href === "https://metadata.test/jwks-v1") {
            staleJwksStarted()
            await staleJwksGate
            return Response.json({ keys: [jwk1] })
          }
          return Response.json({ keys: [jwk2] })
        }) as typeof fetch,
      })

      const serviceUrl = "https://smba.trafficmanager.net/amer/"
      const token1 = await signTeamsToken({
        privateKey: pair1.privateKey,
        kid: "kid-gen-1",
        appId: "teams-app-race",
        serviceUrl,
        nowSeconds: Math.floor(nowMs / 1000),
      })

      const firstVerify = auth.verify(
        new Request("https://bot.test/api/messages", { headers: { authorization: `Bearer ${token1}` } }),
        { channelId: "msteams", serviceUrl },
      )
      await staleJwksStartedPromise

      // Expire metadata cache so generation 2 refreshes while gen-1 JWKS is still in flight.
      nowMs += 24 * 60 * 60 * 1000 + 1_000
      const token2 = await signTeamsToken({
        privateKey: pair2.privateKey,
        kid: "kid-gen-2",
        appId: "teams-app-race",
        serviceUrl,
        nowSeconds: Math.floor(nowMs / 1000),
      })

      const gen2Result = await auth.verify(
        new Request("https://bot.test/api/messages", { headers: { authorization: `Bearer ${token2}` } }),
        { channelId: "msteams", serviceUrl },
      )
      expect(gen2Result).toBe(true)

      // Complete the stale generation-1 JWKS request; it must not overwrite gen-2 keys.
      releaseStaleJwks()
      await firstVerify

      const token2FollowUp = await signTeamsToken({
        privateKey: pair2.privateKey,
        kid: "kid-gen-2",
        appId: "teams-app-race",
        serviceUrl,
        nowSeconds: Math.floor(nowMs / 1000),
      })
      const token1AfterRefresh = await signTeamsToken({
        privateKey: pair1.privateKey,
        kid: "kid-gen-1",
        appId: "teams-app-race",
        serviceUrl,
        nowSeconds: Math.floor(nowMs / 1000),
      })

      expect(
        await auth.verify(
          new Request("https://bot.test/api/messages", { headers: { authorization: `Bearer ${token2FollowUp}` } }),
          { channelId: "msteams", serviceUrl },
        ),
      ).toBe(true)
      expect(
        await auth.verify(
          new Request("https://bot.test/api/messages", { headers: { authorization: `Bearer ${token1AfterRefresh}` } }),
          { channelId: "msteams", serviceUrl },
        ),
      ).toBe(false)
    })
  })

  describe("ChannelRuntime shared-session lock compromise handling", () => {
    test("fails closed without writing shared-session.json or crashing when lock is compromised during session creation", async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "opencorvus-round23-lock-"))
      const sharedFile = path.join(dir, "shared-session.json")
      let capturedOnCompromised: ((err: Error) => void) | undefined
      let releaseCalls = 0

      const lockSpy = spyOn(lockfile, "lock").mockImplementation((async (_file, options) => {
        capturedOnCompromised = options?.onCompromised
        return async () => {
          releaseCalls += 1
          const err = Object.assign(new Error("Lock is already released"), { code: "ERELEASED" })
          throw err
        }
      }) as typeof lockfile.lock)

      try {
        const sent: string[] = []
        const adapter: ChannelAdapter = {
          platform: "slack",
          start: async () => {},
          stop: async () => {},
          sendMessage: async (_channel, _thread, text) => {
            sent.push(text)
          },
          uploadImage: async () => {},
          onMessage: () => {},
        }

        const core = new ChannelRuntime({ directory: dir, sharedMode: true, sharedFile }) as unknown as {
          adapters: ChannelAdapter[]
          client: {
            session: {
              create(input: { kind: string; title: string }): Promise<{ data: { id: string } }>
            }
          }
          handleMessage(msg: IncomingMessage): Promise<void>
        }

        core.adapters = [adapter]
        core.client = {
          session: {
            create: async () => {
              capturedOnCompromised?.(new Error("lock directory removed externally"))
              return { data: { id: "shared_compromised_id" } }
            },
          },
        }

        await core.handleMessage({
          id: "msg-compromised-1",
          platform: "slack",
          channel: "C1",
          thread: "T1",
          user: "U1",
          text: "hello after compromise",
        })

        expect(typeof capturedOnCompromised).toBe("function")
        expect(releaseCalls).toBe(1)
        expect(sent).toEqual(["Failed to initialize shared session."])
        await expect(readFile(sharedFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" })
      } finally {
        lockSpy.mockRestore()
        await rm(dir, { recursive: true, force: true })
      }
    })
  })
})
