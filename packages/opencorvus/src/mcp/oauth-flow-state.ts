import { McpAuth } from "./auth"
import type { Status } from "./contracts"
import { Global } from "@/global"

export type PendingOAuthFlow = {
  root: string
  authKey: string
  state: string
  revision: McpAuth.Revision
  correlationID: string
  serverUrl: string
  credentialIdentity: string
  callbackBinding: Readonly<{ redirectUrl: string; generation: string }>
}

export type FinishingOAuthFlow = PendingOAuthFlow & { finishingOwnerID: string }

export const runtimeHooks = {
  oauthFinishingLeaseDurationMs: 60_000,
  oauthFinishingRenewIntervalMs: 10_000,
  afterOAuthCallbackScopeResolutionForTest: undefined as (() => Promise<void>) | undefined,
  afterStaticConfigureRuntimeAdmissionForTest: undefined as (() => Promise<void>) | undefined,
}

export const pendingOAuthFlows = new Map<string, PendingOAuthFlow>()

type PendingOAuthFinish = {
  root: string
  authKey: string
  oauthState: string
  operation: Promise<Status>
  joiners: number
}

export const pendingOAuthFinishes = new Map<string, PendingOAuthFinish>()

export type OAuthTerminalClaim = {
  key: string
  finish?: { mcpName: string; operation: Promise<Status> }
}

const oauthTerminalClaims = new Map<string, Set<OAuthTerminalClaim>>()

export function oauthFlowKey(authKey: string, root = Global.Path.root): string {
  return JSON.stringify([root, authKey])
}

export function retirePendingOAuthFlow(flow: Pick<PendingOAuthFlow, "root" | "authKey" | "state" | "revision">): boolean {
  const key = oauthFlowKey(flow.authKey, flow.root)
  const current = pendingOAuthFlows.get(key)
  if (!current || current.root !== flow.root || current.authKey !== flow.authKey ||
      current.state !== flow.state || current.revision !== flow.revision) return false
  return pendingOAuthFlows.delete(key)
}

export function oauthFinishKey(authKey: string, oauthState: string, root = Global.Path.root): string {
  return JSON.stringify([root, authKey, oauthState])
}

function pendingOAuthFinishForProject(
  projectID: string,
  oauthState: string,
): { mcpName: string; finish: PendingOAuthFinish } | undefined {
  const prefix = McpAuth.projectScopePrefix(projectID)
  for (const finish of pendingOAuthFinishes.values()) {
    if (finish.root === Global.Path.root && finish.oauthState === oauthState && finish.authKey.startsWith(prefix)) {
      return { mcpName: finish.authKey.slice(prefix.length), finish }
    }
  }
  return undefined
}

function oauthTerminalClaimKey(projectID: string, oauthState: string): string {
  return JSON.stringify([Global.Path.root, projectID, oauthState])
}

export function registerOAuthTerminalClaim(projectID: string, oauthState: string): OAuthTerminalClaim {
  const key = oauthTerminalClaimKey(projectID, oauthState)
  const inFlight = pendingOAuthFinishForProject(projectID, oauthState)
  const claim: OAuthTerminalClaim = {
    key,
    ...(inFlight ? { finish: { mcpName: inFlight.mcpName, operation: inFlight.finish.operation } } : {}),
  }
  const claims = oauthTerminalClaims.get(key) ?? new Set<OAuthTerminalClaim>()
  claims.add(claim)
  oauthTerminalClaims.set(key, claims)
  return claim
}

export function publishOAuthFinish(
  projectID: string,
  oauthState: string,
  mcpName: string,
  operation: Promise<Status>,
): void {
  for (const claim of oauthTerminalClaims.get(oauthTerminalClaimKey(projectID, oauthState)) ?? []) {
    claim.finish ??= { mcpName, operation }
  }
}

export function releaseOAuthTerminalClaim(claim: OAuthTerminalClaim): void {
  const claims = oauthTerminalClaims.get(claim.key)
  if (!claims) return
  claims.delete(claim)
  if (claims.size === 0) oauthTerminalClaims.delete(claim.key)
}

export function capturedOAuthFinish(claim: OAuthTerminalClaim): OAuthTerminalClaim["finish"] {
  return claim.finish
}
