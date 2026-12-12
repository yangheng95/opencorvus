// Zero-dependency RS256 remote JWKS ID-token verification using Node's native crypto module.

import crypto from "node:crypto"

type JwtHeader = {
  alg?: unknown
  kid?: unknown
}

export type VerifiedIdTokenPayload = Record<string, unknown> & {
  iss: string
  aud: string | string[]
  sub: string
  exp: number
  nonce?: string
  email?: string
}

type JwkEntry = crypto.JsonWebKey & {
  kid?: string
  alg?: string
  use?: string
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const raw = Buffer.from(segment, "base64url").toString("utf8")
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JWT segment must decode to a JSON object")
  }
  return parsed as Record<string, unknown>
}

export async function verifyRs256IdToken(input: {
  token: string
  issuer: string | string[]
  audience: string
  nonce?: string
  jwksURL: string | URL
  signal?: AbortSignal
  nowMs?: number
}): Promise<VerifiedIdTokenPayload> {
  const parts = input.token.split(".")
  if (parts.length !== 3) {
    throw new Error("ID token is not a valid JWT")
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string]
  const header = decodeBase64UrlJson(headerPart) as JwtHeader
  if (header.alg !== "RS256") {
    throw new Error(`Unsupported ID token algorithm: ${String(header.alg ?? "none")}`)
  }
  const payload = decodeBase64UrlJson(payloadPart)

  const issuers = Array.isArray(input.issuer) ? input.issuer : [input.issuer]
  if (typeof payload.iss !== "string" || !issuers.includes(payload.iss)) {
    throw new Error("ID token issuer does not match")
  }
  const audMatches =
    typeof payload.aud === "string"
      ? payload.aud === input.audience
      : Array.isArray(payload.aud) && payload.aud.includes(input.audience)
  if (!audMatches) {
    throw new Error("ID token audience does not match")
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim()) {
    throw new Error("ID token subject is missing")
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new Error("ID token expiration is missing")
  }
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000)
  if (payload.exp < nowSec - 60) {
    throw new Error("ID token has expired")
  }
  if (input.nonce !== undefined && payload.nonce !== input.nonce) {
    throw new Error("ID token nonce does not match this sign-in attempt")
  }

  const response = await fetch(input.jwksURL.toString(), {
    headers: { Accept: "application/json" },
    signal: input.signal ?? AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(`JWKS fetch failed: HTTP ${response.status}`)
  }
  const jwks = (await response.json()) as { keys?: unknown }
  const keys = Array.isArray(jwks?.keys) ? (jwks.keys as JwkEntry[]) : []
  const candidates = keys.filter((key) => {
    if (key.kty !== "RSA") return false
    if (key.use && key.use !== "sig") return false
    if (key.alg && key.alg !== "RS256") return false
    if (typeof header.kid === "string" && key.kid && key.kid !== header.kid) return false
    return true
  })
  if (candidates.length === 0) {
    throw new Error("No matching RS256 signing key found in JWKS")
  }

  const signingData = Buffer.from(`${headerPart}.${payloadPart}`)
  const signature = Buffer.from(signaturePart, "base64url")
  let verified = false
  for (const jwk of candidates) {
    try {
      const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" })
      if (crypto.verify("RSA-SHA256", signingData, publicKey, signature)) {
        verified = true
        break
      }
    } catch {
      continue
    }
  }
  if (!verified) {
    throw new Error("ID token signature verification failed")
  }

  return payload as VerifiedIdTokenPayload
}
