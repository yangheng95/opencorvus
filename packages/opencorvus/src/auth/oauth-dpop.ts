// DPoP (RFC 9449) device-bound ES256 proof generation.
// Synchronized from anomalyco/opencode packages/core/src/oauth/dpop.ts.

import z from "zod"

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const

/** A private P-256 device key as a JWK, stored with the credential it signs for. */
export const DPoPKeySchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string(),
  y: z.string(),
  d: z.string(),
})

export type DPoPKey = z.infer<typeof DPoPKeySchema>

function encodeBase64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

export namespace OauthDPoP {
  export const Key = DPoPKeySchema
  export type Key = DPoPKey

  /** Generate a fresh P-256 device keypair as an exportable private JWK. */
  export async function key(): Promise<DPoPKey> {
    const pair = await crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"])
    const exported = await crypto.subtle.exportKey("jwk", pair.privateKey)
    return DPoPKeySchema.parse({
      kty: exported.kty,
      crv: exported.crv,
      x: exported.x,
      y: exported.y,
      d: exported.d,
    })
  }

  /**
   * Sign a DPoP proof JWT for an HTTP request to `url`.
   * WebCrypto produces the raw R || S signature encoding required by RFC 7515 / RFC 9449.
   */
  export async function proof(input: {
    key: DPoPKey
    url: string
    jti: string
    iat: number
    nonce?: string
    htm?: string
  }): Promise<string> {
    const jwk = { kty: input.key.kty, crv: input.key.crv, x: input.key.x, y: input.key.y }
    const parsed = new URL(input.url)
    const claims = {
      jti: input.jti,
      htm: input.htm ?? "POST",
      htu: `${parsed.origin}${parsed.pathname}`,
      iat: input.iat,
      ...(input.nonce ? { nonce: input.nonce } : {}),
    }
    const signingInput = `${encodeBase64UrlJson({ typ: "dpop+jwt", alg: "ES256", jwk })}.${encodeBase64UrlJson(claims)}`
    const signer = await crypto.subtle.importKey("jwk", input.key, ALGORITHM, false, ["sign"])
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      signer,
      new TextEncoder().encode(signingInput),
    )
    return `${signingInput}.${Buffer.from(signature).toString("base64url")}`
  }
}
