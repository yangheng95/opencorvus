import z from "zod"

export const Tokens = z.object({
  issuer: z.string().url().optional(),
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  expiresAt: z.number().optional(),
  scope: z.string().optional(),
})
export type Tokens = z.infer<typeof Tokens>

export const ClientInfo = z.object({
  issuer: z.string().url().optional(),
  clientId: z.string(),
  clientSecret: z.string().optional(),
  clientIdIssuedAt: z.number().optional(),
  clientSecretExpiresAt: z.number().optional(),
})
export type ClientInfo = z.infer<typeof ClientInfo>

export interface CredentialSnapshot {
  generation?: string
  tokens: Tokens | undefined
  clientInfo: ClientInfo | undefined
  tokenClientInfo: ClientInfo | undefined
}

export interface RefreshSnapshot {
  generation?: string
  ownerID?: string
  tokens: Tokens
  clientInfo: ClientInfo | undefined
}

export const StaticCredential = z.object({
  secret: z.string().min(1),
})
export type StaticCredential = z.infer<typeof StaticCredential>

export const OAuthCallbackTerminal = z.object({
  outcome: z.enum([
    "connected",
    "provider_rejected",
    "missing_code",
    "failed",
    "broker_rotated",
    "superseded",
    "revoked",
    "exchange_uncertain",
  ]),
  completedAt: z.number().int().nonnegative(),
  /**
   * Non-secret callback broker generation that admitted this occurrence.
   * Retaining it on the tombstone lets the broker project an exact terminal
   * for HTTP duplicates after all spendable state and verifier material has
   * been destroyed.
   */
  callbackGeneration: z.string().min(1).optional(),
})
export type OAuthCallbackTerminal = z.infer<typeof OAuthCallbackTerminal>

export function oauthCallbackTerminalMessage(outcome: Exclude<OAuthCallbackTerminal["outcome"], "connected">) {
  return {
    provider_rejected: "OAuth authorization was rejected by the provider",
    missing_code: "OAuth callback did not include an authorization code",
    failed: "MCP OAuth callback did not establish a connected server",
    broker_rotated: "MCP OAuth callback broker changed before authorization completed",
    superseded: "MCP OAuth authorization was superseded by a newer flow",
    revoked: "MCP OAuth authorization was revoked before completion",
    exchange_uncertain: "MCP OAuth exchange outcome is uncertain and cannot be replayed",
  }[outcome]
}

export const OAuthFinishingOccurrence = z.object({
  oauthState: z.string().min(1),
  ownerID: z.string().min(1),
  leaseExpiresAt: z.number().int().nonnegative(),
})
export type OAuthFinishingOccurrence = z.infer<typeof OAuthFinishingOccurrence>

const RuntimeDefinition = z.object({ version: z.literal(1), digest: z.string().regex(/^[0-9a-f]{64}$/) })
export type RuntimeDefinition = z.infer<typeof RuntimeDefinition>

const CredentialEntry = z.object({
  tokens: Tokens.optional(),
  // A credential lease can outlive several refreshes. The exchange claim
  // is spent before the request leaves the process, even across a crash.
  tokenGeneration: z.string().optional(),
  refreshedFrom: z.string().optional(),
  refreshExchange: z
    .object({
      ownerID: z.string(),
      deadline: z.number(),
      outcome: z.enum(["exchanging", "uncertain"]),
    })
    .optional(),
  clientInfo: ClientInfo.optional(),
  staticCredential: StaticCredential.optional(),
  /**
   * A configure's uncommitted secret. It is staged BEFORE the definition
   * commits — without destroying the active credential the previous
   * definition still serves — and settled by exactly one owner: the
   * configure call promotes it on success or drops it on failure, and
   * credential reconciliation promotes-or-drops it after a crash by
   * comparing its identity to the committed definition. Never served.
   */
  stagedStaticCredential: z
    .object({
      secret: z.string().min(1),
      serverUrl: z.string(),
      credentialIdentity: z.string(),
    })
    .optional(),
  codeVerifier: z.string().optional(),
  oauthState: z.string().optional(),
  oauthFinishing: OAuthFinishingOccurrence.optional(),
  oauthCallbackTerminals: z.record(z.string(), OAuthCallbackTerminal).optional(),
  /**
   * Data-root callback broker generation that owns dynamic client
   * registration and any still-open OAuth state. Tokens are deliberately
   * independent: rotating a local redirect URI must not discard a valid
   * credential already committed by the authorization server.
   */
  callbackGeneration: z.string().optional(),
  callbackRedirectUrl: z.string().url().optional(),
  clientCallbackGeneration: z.string().optional(),
  clientCallbackRedirectUrl: z.string().url().optional(),
  /**
   * Exact dynamic client used to mint the currently stored token set.
   * Broker rotation may retire `clientInfo` for future authorization, but a
   * refresh token remains bound to this client until the token set itself is
   * invalidated.
   */
  tokenClientInfo: ClientInfo.optional(),
  serverUrl: z.string().optional(), // Track the URL these credentials are for
  credentialIdentity: z.string().optional(),
  /**
   * Lease generation, durable in the store itself.
   *
   * A holder of a long-running OAuth flow establishes a lease once and
   * presents its generation with every write of that flow, so it must stay
   * stable across the flow's own writes — an OAuth exchange is several
   * store writes under one captured generation. `beginCredentialLease`,
   * explicit `invalidate`, a changed runtime definition, and broker rotation
   * of an unspent pending flow mint revisions. Ordinary writes preserve the
   * current revision. The empty generation
   * is never handed out as a lease, so a value captured before a removal
   * can never match anything after recreation. Keeping the generation in
   * the file rather than in memory is what makes a revoke performed by
   * another backend on the same data root visible here.
   */
  revision: z.string().optional(),
  runtimeDefinition: RuntimeDefinition.optional(),
})
export const Entry = CredentialEntry
export type Entry = z.infer<typeof Entry>
