import { LeaseRevokedError } from "./auth-store"
import open from "open"
import { type OAuthPageLocale, McpOAuthCallback } from "./oauth-callback"
import { type PendingOAuthFlow, oauthFlowKey, pendingOAuthFlows, retirePendingOAuthFlow } from "./oauth-flow-state"
import { settledProjectConnection, add } from "./project-connections"
import { isMcpConfigured, mcpAuthKey, errorMessage, requireMcpEntry } from "./identity"
import {
  settleConnectionCleanup,
  closeClientAndTransport,
  cleanupConnection,
  queueConnectionCleanup,
} from "./connection-cleanup"
import { effectiveTimeout, mcpRequestOptions, log, Status, BrowserOpenFailed } from "./contracts"
import {
  configuredCredentialIdentity,
  assertCredentialIdentity,
  withConfigAdmission,
  admitCredentialRuntimeDefinition,
  removeStoredAuth,
} from "./config-admission"
import { McpOAuthProvider } from "./oauth-provider"
import { McpAuth } from "./auth"
import { remoteEstablishment, createRemoteTransport } from "./remote-transport"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { Installation } from "../installation"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { Global } from "@/global"
import { state } from "./instance-state"
import { oauthAuthorizationLogFields } from "./oauth-log"
import { Bus } from "@/bus"
import { throwRejectedOAuthCallback } from "./oauth-finish"
import { Config } from "../config/config"
import { Instance } from "../project/instance"

async function startAuthFlow(
  mcpName: string,
  pendingPolicy: "supersede" | "reject" = "supersede",
  pageLocale?: OAuthPageLocale,
): Promise<{ authorizationUrl: string; flow?: PendingOAuthFlow }> {
  const {
    cfg,
    s,
    mcp: mcpConfig,
    ownerGeneration,
    ownerIdentity,
    assertCurrent: assertCurrentOAuthOwner,
  } = await settledProjectConnection(mcpName)

  if (!isMcpConfigured(mcpConfig)) {
    throw new Error(`MCP server ${mcpName} is disabled or missing configuration`)
  }

  if (mcpConfig.type !== "remote") {
    throw new Error(`MCP server ${mcpName} is not a remote server`)
  }

  if (mcpConfig.oauth === false) {
    throw new Error(`MCP server ${mcpName} has OAuth explicitly disabled`)
  }
  await Promise.all(
    [...(s.connectionCleanupPending.get(mcpName) ?? [])].map((connection) =>
      settleConnectionCleanup(s, mcpName, connection),
    ),
  )
  await assertCurrentOAuthOwner("while OAuth cleanup was settling")
  const authTimeout = effectiveTimeout(mcpConfig, cfg.experimental?.mcp_timeout)

  // Connection preflight is read/refresh-only. A currently usable token may
  // satisfy the explicit auth request without opening a browser; once it
  // reports auth is needed, the separately constructed authorization
  // provider below cannot expose that old token/client pair to the new flow.
  const preflight = await add(mcpName, mcpConfig)
  await assertCurrentOAuthOwner("after OAuth connection preflight")
  if (preflight.status[mcpName]?.status === "connected") return { authorizationUrl: "" }

  // Join or own the one authenticated callback broker for this data root.
  // Flow ownership remains exclusively in the durable credential store.
  const callbackBinding = await McpOAuthCallback.ensureRunning()
  await assertCurrentOAuthOwner("while the OAuth callback server was starting")

  // Generate and store a cryptographically secure state parameter BEFORE creating the provider
  // The SDK will call provider.state() to read this value
  const stateNonce = Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
  const oauthState = pageLocale ? `${pageLocale}.${stateNonce}` : stateNonce
  const correlationID = crypto.randomUUID()
  const authKey = mcpAuthKey(mcpName)
  const flowKey = oauthFlowKey(authKey)
  const previousFlow = pendingOAuthFlows.get(flowKey)
  if (pendingPolicy === "supersede") {
    if (previousFlow) McpOAuthCallback.cancelPending(authKey)
    pendingOAuthFlows.delete(flowKey)
  }
  await assertCredentialIdentity(mcpName, mcpConfig)
  const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined
  const oauthProviderConfig = {
    clientId: oauthConfig?.clientId,
    clientSecret: oauthConfig?.clientSecret,
    scope: oauthConfig?.scope,
    issuer: oauthConfig?.issuer,
  }
  const credentialIdentity = McpOAuthProvider.credentialIdentity(mcpConfig.url, oauthProviderConfig)
  // Revoking the previous flow and establishing this one's lease is one
  // store write, so no competitor can read the superseded generation as
  // current in between. The lease carries the server identity from the
  // start: a bare entry with no serverUrl sits in credential
  // reconciliation's stale class, and any concurrent project-config commit
  // would collect it out from under the flow.
  const authRevision = await withConfigAdmission(() =>
    McpAuth.beginCredentialLease(
      authKey,
      mcpConfig.url,
      credentialIdentity,
      () => admitCredentialRuntimeDefinition(mcpName, mcpConfig, ownerIdentity),
      pendingPolicy,
    ),
  )
  await McpAuth.updateOAuthState(
    authKey,
    oauthState,
    authRevision,
    mcpConfig.url,
    credentialIdentity,
    callbackBinding.generation,
    callbackBinding.redirectUrl,
  )
  try {
    await assertCurrentOAuthOwner("while OAuth state was being prepared")
    await McpOAuthCallback.assertCurrent(callbackBinding)
  } catch (ownerError) {
    try {
      await McpAuth.clearOAuthStateIfOwned(authKey, authRevision)
    } catch (cleanupError) {
      throw new AggregateError(
        [ownerError, cleanupError],
        `MCP server ${mcpName} OAuth ownership and state cleanup failed`,
      )
    }
    throw ownerError
  }

  // Create a new auth provider for this flow
  // OAuth config is optional - if not provided, we'll use auto-discovery
  let capturedUrl: URL | undefined
  const authProvider = new McpOAuthProvider(
    mcpName,
    authKey,
    mcpConfig.url,
    oauthProviderConfig,
    "authorization",
    callbackBinding,
    {
      onRedirect: async (url) => {
        capturedUrl = url
      },
    },
    authRevision,
    async () => {
      await admitCredentialRuntimeDefinition(mcpName, mcpConfig, ownerIdentity)
      await McpOAuthCallback.assertCurrent(callbackBinding)
    },
    oauthState,
    correlationID,
  )

  const opening = remoteEstablishment(authTimeout)
  const { transport } = createRemoteTransport(mcpConfig, authProvider, { signal: opening.signal })
  let client: Client | undefined
  let retainOAuthState = false
  let businessResult: { authorizationUrl: string; flow?: PendingOAuthFlow } | undefined
  let businessError: unknown

  // Try to connect - this will trigger the OAuth flow
  try {
    client = new Client({
      name: "opencorvus",
      version: Installation.VERSION,
    })
    await opening.run(() => client!.connect(transport, mcpRequestOptions(authTimeout, opening.signal)))
    await assertCurrentOAuthOwner("before the OAuth probe result was published")
    // If we get here, we're already authenticated
    businessResult = { authorizationUrl: "" }
  } catch (error) {
    if (error instanceof UnauthorizedError && capturedUrl) {
      try {
        await assertCurrentOAuthOwner("before the OAuth authorization flow was published")
        if ((await McpAuth.revision(authKey)) !== authRevision) {
          throw new LeaseRevokedError(authKey)
        }
        pendingOAuthFlows.set(flowKey, {
          root: Global.Path.root,
          authKey,
          state: oauthState,
          revision: authRevision,
          correlationID,
          serverUrl: mcpConfig.url,
          credentialIdentity,
          callbackBinding,
        })
        retainOAuthState = true
        businessResult = {
          authorizationUrl: capturedUrl.toString(),
          flow: {
            root: Global.Path.root,
            authKey,
            state: oauthState,
            revision: authRevision,
            correlationID,
            serverUrl: mcpConfig.url,
            credentialIdentity,
            callbackBinding,
          },
        }
      } catch (ownerError) {
        businessError = ownerError
      }
    } else {
      businessError = error
    }
  }

  let authStateCleanupError: unknown
  if (!retainOAuthState) {
    try {
      retirePendingOAuthFlow({ root: Global.Path.root, authKey, state: oauthState, revision: authRevision })
      await McpAuth.clearOAuthStateIfOwned(authKey, authRevision)
    } catch (error) {
      authStateCleanupError = error
    }
  }
  try {
    await closeClientAndTransport(mcpName, client, transport)
  } catch (cleanupError) {
    const cleanup = cleanupConnection(mcpName, mcpConfig, client, transport, undefined, mcpName)
    cleanup.ownerGeneration = ownerGeneration
    queueConnectionCleanup(s, mcpName, cleanup)
    log.warn("OAuth probe cleanup remains pending", {
      mcpName,
      error: errorMessage(cleanupError),
    })
  }
  if (businessResult && !businessError) {
    try {
      await assertCurrentOAuthOwner("before the OAuth result returned")
      if (retainOAuthState) {
        const pending = pendingOAuthFlows.get(flowKey)
        if (
          (await McpAuth.revision(authKey)) !== authRevision ||
          pending?.revision !== authRevision ||
          pending.state !== oauthState
        ) {
          throw new LeaseRevokedError(authKey)
        }
      }
    } catch (ownerError) {
      businessError = ownerError
      if (retainOAuthState) {
        if (retirePendingOAuthFlow({ root: Global.Path.root, authKey, state: oauthState, revision: authRevision })) {
          McpOAuthCallback.cancelPending(authKey)
        }
        try {
          await McpAuth.clearOAuthStateIfOwned(authKey, authRevision)
        } catch (cleanupError) {
          authStateCleanupError = cleanupError
        }
        retainOAuthState = false
      }
    }
  }
  if (businessError && authStateCleanupError) {
    throw new AggregateError(
      [businessError, authStateCleanupError],
      `MCP server ${mcpName} OAuth startup and state cleanup failed`,
    )
  }
  if (businessError) throw businessError
  if (authStateCleanupError) throw authStateCleanupError
  return businessResult!
}

export async function startAuth(mcpName: string, pageLocale?: OAuthPageLocale): Promise<{ authorizationUrl: string }> {
  const result = await startAuthFlow(mcpName, "supersede", pageLocale)
  return { authorizationUrl: result.authorizationUrl }
}

export async function debugAuthProbe(mcpName: string): Promise<{
  status: "already_authenticated" | "authorization_required"
  clientInformation?: { client_id: string }
}> {
  const result = await startAuthFlow(mcpName, "reject")
  if (!result.flow) return { status: "already_authenticated" }
  const flow = result.flow
  try {
    const entry = await McpAuth.get(flow.authKey)
    const configuredClientID = McpOAuthProvider.parseCredentialIdentity(flow.credentialIdentity).config.clientId
    const clientID = configuredClientID ?? entry?.clientInfo?.clientId
    return {
      status: "authorization_required",
      ...(clientID ? { clientInformation: { client_id: clientID } } : {}),
    }
  } finally {
    retirePendingOAuthFlow(flow)
    await McpAuth.retireCredentialLeaseIfOwned(flow.authKey, flow.revision)
  }
}

/**
 * Complete OAuth authentication after user authorizes in browser.
 * Opens the browser and waits for callback.
 */
export async function authenticate(mcpName: string): Promise<Status> {
  const { authorizationUrl, flow } = await startAuthFlow(mcpName)

  if (!authorizationUrl) {
    // Already authenticated
    const s = await state()
    return s.status[mcpName] ?? { status: "connected" }
  }

  // Get the state that was already generated and stored in startAuth()
  const authKey = mcpAuthKey(mcpName)
  if (!flow) {
    throw new Error("OAuth state not found - this should not happen")
  }
  const oauthState = flow.state

  // The SDK has already added the state parameter to the authorization URL
  // We just need to open the browser
  log.info(
    "opening browser for oauth",
    oauthAuthorizationLogFields({
      mcpName,
      authorizationUrl,
      correlationID: flow.correlationID,
    }),
  )

  // Register the callback BEFORE opening the browser to avoid race condition
  // when the IdP has an active SSO session and redirects immediately
  // Register under the project-scoped auth key so same-name MCP servers
  // in different active projects keep independent callback ownership.
  const callbackSettlement = McpOAuthCallback.waitForCallbackSettlement(oauthState, authKey, flow.correlationID)

  try {
    const subprocess = await open(authorizationUrl)
    // The open package spawns a detached process and returns immediately.
    // We need to listen for errors which fire asynchronously:
    // - "error" event: command not found (ENOENT)
    // - "exit" with non-zero code: command exists but failed (e.g., no display)
    await new Promise<void>((resolve, reject) => {
      // Give the process a moment to fail if it's going to
      const timeout = setTimeout(() => resolve(), 500)
      subprocess.on("error", (error) => {
        clearTimeout(timeout)
        reject(error)
      })
      subprocess.on("exit", (code) => {
        if (code !== null && code !== 0) {
          clearTimeout(timeout)
          reject(new Error(`Browser open failed with exit code ${code}`))
        }
      })
    })
  } catch (error) {
    // Browser opening failed (e.g., in remote/headless sessions like SSH, devcontainers)
    // Emit event so CLI can display the URL for manual opening
    log.warn("failed to open browser, user must open URL manually", { mcpName, error })
    Bus.publishOwned(BrowserOpenFailed, { mcpName, url: authorizationUrl })
  }

  // Wait for callback using the already-registered promise
  const callback = await callbackSettlement
  if (callback.status === "rejected") {
    // A flow this caller abandoned must not leave a spendable state behind.
    // Every other exit from this function clears it; the settlement failure
    // path did not, which left a live acceptance window with no waiter.
    return throwRejectedOAuthCallback(authKey, flow.revision, callback.error)
  }

  return callback.result
}

/**
 * Remove OAuth credentials for an MCP server.
 */
export async function removeAuth(mcpName: string): Promise<void> {
  const cfg = await Config.get()
  const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
  requireMcpEntry(config, mcpName)
  await state()
  await removeStoredAuth(mcpName)
}

/**
 * Check if an MCP server supports OAuth (remote servers support OAuth by default unless explicitly disabled).
 */
export async function supportsOAuth(mcpName: string): Promise<boolean> {
  const cfg = await Config.get()
  const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
  const mcpConfig = requireMcpEntry(config, mcpName)
  if (!isMcpConfigured(mcpConfig)) return false
  return mcpConfig.type === "remote" && mcpConfig.oauth !== false
}

/**
 * Check if an MCP server has stored OAuth tokens.
 */
export async function configuredAuthEntry(mcpName: string) {
  await state()
  const mcp = (await Config.get()).mcp
  const config = mcp && Object.hasOwn(mcp, mcpName) ? mcp[mcpName] : undefined
  const identity = configuredCredentialIdentity(config)
  if (!identity || !isMcpConfigured(config) || config.type !== "remote") return
  return (await McpAuth.readForUrl(mcpAuthKey(mcpName), config.url, identity)).credentials
}

export async function hasStoredTokens(mcpName: string): Promise<boolean> {
  const entry = await configuredAuthEntry(mcpName)
  return !!entry?.tokens
}

export async function projectAuthEntries(): Promise<Map<string, McpAuth.Entry>> {
  await state()
  const prefix = McpAuth.projectScopePrefix(Instance.project.id)
  return new Map(
    Object.entries(await McpAuth.all()).flatMap(([key, entry]) =>
      key.startsWith(prefix) ? ([[key.slice(prefix.length), entry]] as const) : [],
    ),
  )
}

export type AuthStatus = "authenticated" | "expired" | "not_authenticated"

/**
 * Get the authentication status for an MCP server.
 */
export async function getAuthStatus(mcpName: string): Promise<AuthStatus> {
  const tokens = (await configuredAuthEntry(mcpName))?.tokens
  if (!tokens) return "not_authenticated"
  return tokens.expiresAt !== undefined && tokens.expiresAt <= Date.now() / 1000 ? "expired" : "authenticated"
}
