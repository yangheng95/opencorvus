import { Config } from "../config/config"
import {
  type CreateOptions,
  log,
  effectiveTimeout,
  type MCPClient,
  type ClosableTransport,
  Status,
  type McpFailureCategory,
  mcpRequestOptions,
  AuthRequired,
  type McpConnection,
} from "./contracts"
import { McpCreateCleanupError, closeClientAndTransport, cleanupConnection } from "./connection-cleanup"
import { redactRemoteUrlSummary, errorMessage, mcpAuthKey, credentialSafeErrorMessage, mcpConfigIdentity } from "./identity"
import { Instance } from "../project/instance"
import { type LocalMcpProcessDiagnostics, createLocalMcpProcessDiagnostics } from "./local-process-diagnostics"
import { McpOAuthProvider, McpOAuthTokenCommitUncertainError } from "./oauth-provider"
import { McpAuth } from "./auth"
import { configuredCredentialIdentity, admitCredentialRuntimeDefinition, withConfigAdmission } from "./config-admission"
import { McpOAuthCallback } from "./oauth-callback"
import { oauthAuthorizationLogFields, oauthConnectionFailureLogFields } from "./oauth-log"
import { remoteEstablishment, createRemoteTransport } from "./remote-transport"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { Installation } from "../installation"
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { Bus } from "@/bus"
import { SupervisedStdioClientTransport } from "./stdio-transport"
import { emptyInventory, refreshConnectionCapabilityInventory } from "./inventory"
import { registerNotificationHandlers } from "./notifications"
import { Env } from "@/runtime/env"

export async function createSafely(key: string, mcp: Config.Mcp, options: CreateOptions) {
  try {
    return await create(key, mcp, options)
  } catch (error) {
    if (error instanceof McpCreateCleanupError) {
      options.onCleanupPending?.(error.connection)
      log.error("mcp startup failed and cleanup remains pending", {
        key,
        type: mcp.type,
        error: errorMessage(error.cleanupError),
      })
      return {
        mcpClient: undefined,
        mcpConnection: undefined,
        status: error.status,
      }
    }
    const message = errorMessage(error)
    log.error("mcp startup failed before status was available", {
      key,
      type: mcp.type,
      error: message,
    })
    return {
      mcpClient: undefined,
      mcpConnection: undefined,
      status: {
        status: "failed" as const,
        error: message,
      },
    }
  }
}

function extractRemoteHttpStatus(error: unknown, observedStatus?: number): number | undefined {
  const raw =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 100 && raw <= 599) return raw
  if (typeof observedStatus === "number" && Number.isInteger(observedStatus) && observedStatus >= 100 && observedStatus <= 599) {
    return observedStatus
  }
  return undefined
}

function classifyRemoteConnectionFailure(input: {
  error: unknown
  oauthFailure: boolean
  httpStatus?: number
}): McpFailureCategory {
  if (input.oauthFailure || input.error instanceof UnauthorizedError) return "auth"
  if (input.httpStatus !== undefined) {
    if (input.httpStatus === 401 || input.httpStatus === 403) return "auth"
    if (input.httpStatus >= 400 && input.httpStatus < 500) return "client"
    if (input.httpStatus >= 500) return "server"
  }
  if (
    (input.error instanceof DOMException && input.error.name === "TimeoutError") ||
    (input.error instanceof Error && /timed?\s*out/i.test(input.error.message))
  ) {
    return "timeout"
  }
  return "transport"
}

async function create(key: string, mcp: Config.Mcp, options: CreateOptions) {
  if (mcp.enabled === false) {
    log.info("mcp server disabled", { key })
    return {
      mcpClient: undefined,
      mcpConnection: undefined,
      status: { status: "disabled" as const },
    }
  }

  const cfg = options.cwd ? undefined : await Config.get()
  const globalTimeout = options.globalTimeout ?? cfg?.experimental?.mcp_timeout
  const requestTimeout = effectiveTimeout(mcp, globalTimeout)
  const directory = options.cwd ?? Instance.directory

  log.info("found", { key, type: mcp.type })
  let mcpClient: MCPClient | undefined
  let mcpTransport: ClosableTransport | undefined
  let connectionCwd: string | undefined
  let transportName: string
  let status: Status | undefined = undefined
  let localDiagnostics: LocalMcpProcessDiagnostics | undefined
  let localFailure: ((error: unknown) => Extract<Status, { status: "failed" }>) | undefined

  if (mcp.type === "remote") {
    // OAuth is enabled by default for remote servers unless explicitly disabled with oauth: false
    const oauthDisabled = mcp.oauth === false
    const oauthConfig = typeof mcp.oauth === "object" ? mcp.oauth : undefined
    const serverID = options.credentialAuthority.kind === "project" ? options.credentialAuthority.serverID : undefined
    const credentialKey = serverID === undefined ? undefined : mcpAuthKey(serverID)
    const authKey = oauthDisabled ? undefined : credentialKey
    let authProvider: McpOAuthProvider | undefined
    let staticCredentialSecret: string | undefined

    if (mcp.credential) {
      if (!credentialKey) throw new Error("Independent MCP declarations require their own credentials")
      const { credentials } = await McpAuth.readForUrl(credentialKey, mcp.url, configuredCredentialIdentity(mcp))
      staticCredentialSecret = credentials?.staticCredential?.secret
      if (!staticCredentialSecret) throw new Error(`MCP server ${serverID} static credential is not configured`)
    }

    if (authKey && serverID !== undefined) {
      const correlationID = crypto.randomUUID()
      const admit = () => admitCredentialRuntimeDefinition(serverID, mcp, options.credentialOwnerIdentity)
      void McpOAuthCallback.ensureRunning().catch(() => {
        log.warn("mcp oauth callback broker maintenance is temporarily unavailable", { key })
      })
      authProvider = new McpOAuthProvider(
        serverID,
        authKey,
        mcp.url,
        {
          clientId: oauthConfig?.clientId,
          clientSecret: oauthConfig?.clientSecret,
          scope: oauthConfig?.scope,
          issuer: oauthConfig?.issuer,
        },
        "connection",
        undefined,
        {
          onRedirect: async (url) => {
            log.info(
              "oauth redirect requested",
              oauthAuthorizationLogFields({
                mcpName: serverID,
                authorizationUrl: url,
                correlationID,
              }),
            )
            // Store the URL - actual browser opening is handled by startAuth
          },
        },
        // A connection and its refresh writes share the revision admitted
        // for the current project definition.
        await withConfigAdmission(() => McpAuth.ensureRevision(authKey, admit)),
        async () => {
          await admit()
        },
        undefined,
        correlationID,
      )
    }

    const opening = remoteEstablishment(requestTimeout, options.signal)
    let transport: ReturnType<typeof createRemoteTransport>["transport"]
    let lastHttpStatus: (() => number | undefined) | undefined
    try {
      const remote = createRemoteTransport(mcp, authProvider, { signal: opening.signal }, staticCredentialSecret, requestTimeout)
      transportName = remote.name
      transport = remote.transport
      lastHttpStatus = remote.lastHttpStatus
    } catch (error) {
      throw new Error(credentialSafeErrorMessage(error, staticCredentialSecret))
    }

    let client: Client | undefined
    try {
      client = new Client({
        name: "opencorvus",
        version: Installation.VERSION,
      })
      await opening.run(() => client!.connect(transport, mcpRequestOptions(requestTimeout, opening.signal)))
      mcpClient = client
      mcpTransport = transport
      status = { status: "connected" }
    } catch (error) {
      const oauthFailure =
        authProvider !== undefined &&
        (error instanceof OAuthError ||
          error instanceof McpOAuthTokenCommitUncertainError ||
          (error instanceof UnauthorizedError && authProvider.usedStoredTokens()))
      const lastError = new Error(
        oauthFailure ? "MCP OAuth connection failed" : credentialSafeErrorMessage(error, staticCredentialSecret),
      )

      // Handle OAuth-specific errors
      if (!oauthFailure && error instanceof UnauthorizedError && authKey && serverID !== undefined) {
        log.info("mcp server requires authentication", { key, transport: transportName })

        // Check if this is a "needs registration" error
        if (lastError.message.includes("registration") || lastError.message.includes("client_id")) {
          status = {
            status: "needs_client_registration" as const,
            error: "Server does not support dynamic client registration. Please provide clientId in config.",
          }
          Bus.publishOwned(AuthRequired, {
            name: serverID,
            message: `Server "${serverID}" requires a pre-registered client ID. Add clientId to your config.`,
            reason: "needs_client_registration",
          })
        } else {
          status = { status: "needs_auth" as const }
          Bus.publishOwned(AuthRequired, {
            name: serverID,
            message: `Server "${serverID}" requires authentication. Run: opencorvus mcp auth ${serverID}`,
            reason: "needs_auth",
          })
        }
        try {
          await closeClientAndTransport(key, client, transport)
        } catch (cleanupError) {
          throw new McpCreateCleanupError(
            cleanupConnection(key, mcp, client, transport, connectionCwd, options.serverID),
            status,
            new Error(
              oauthFailure
                ? "MCP OAuth connection cleanup failed"
                : credentialSafeErrorMessage(cleanupError, staticCredentialSecret),
            ),
          )
        }
      } else {
        const httpStatus = extractRemoteHttpStatus(error, lastHttpStatus?.())
        const failureCategory = classifyRemoteConnectionFailure({ error, oauthFailure, httpStatus })
        log.debug(
          "transport connection failed",
          oauthFailure
            ? oauthConnectionFailureLogFields({ mcpName: key, transport: transportName, serverUrl: mcp.url })
            : {
                key,
                transport: transportName,
                url: redactRemoteUrlSummary(mcp.url),
                httpStatus,
                failureCategory,
                error: lastError.message,
              },
        )
        status = {
          status: "failed" as const,
          error: lastError.message,
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          failureCategory,
        }
        try {
          await closeClientAndTransport(key, client, transport)
        } catch (cleanupError) {
          throw new McpCreateCleanupError(
            cleanupConnection(key, mcp, client, transport, connectionCwd, options.serverID),
            status,
            new Error(
              oauthFailure
                ? "MCP OAuth connection cleanup failed"
                : credentialSafeErrorMessage(cleanupError, staticCredentialSecret),
            ),
          )
        }
      }
    }
  }

  if (mcp.type === "local") {
    transportName = "stdio"
    const [configuredCommand, ...configuredArgs] = mcp.command
    const baseEnvironment = localMcpBaseEnvironment(configuredCommand, mcp)
    const diagnosticID = crypto.randomUUID()
    const initializeLocalDiagnostics = (environment: Readonly<Record<string, string>>) => {
      const diagnostics = createLocalMcpProcessDiagnostics({
        environment,
        onDiagnostic: (diagnostic) => log.info("local mcp stderr", { key, diagnostic }),
      })
      const failure = (error: unknown): Extract<Status, { status: "failed" }> => {
        diagnostics.finish()
        const safeError = diagnostics.sanitize(errorMessage(error))
        log.error("local mcp startup failed", {
          key,
          diagnosticID,
          cwd: directory,
          error: safeError,
          stderr: diagnostics.tail(),
        })
        return {
          status: "failed",
          error: `Local MCP startup failed (diagnostic ID: ${diagnosticID})`,
        }
      }
      return { diagnostics, failure }
    }
    let transport: SupervisedStdioClientTransport | undefined
    let client: Client | undefined
    try {
      const processPlan = {
        executable: configuredCommand,
        args: configuredArgs,
        env: baseEnvironment,
      }
      const cwd = directory
      connectionCwd = cwd
      const env = Object.fromEntries(
        Object.entries(processPlan.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      )
      const initialized = initializeLocalDiagnostics(env)
      localDiagnostics = initialized.diagnostics
      localFailure = initialized.failure
      const diagnostics = initialized.diagnostics
      transport = new SupervisedStdioClientTransport(
        {
          stderr: "pipe",
          command: processPlan.executable,
          args: processPlan.args,
          cwd,
          env,
        },
        options.processAuthority,
      )
      transport.stderr?.on("data", (chunk: Buffer) => diagnostics.write(chunk))
      transport.stderr?.once("end", () => diagnostics.finish())
      client = new Client({
        name: "opencorvus",
        version: Installation.VERSION,
      })
      const opening = remoteEstablishment(requestTimeout, options.signal)
      await opening.run(() => client!.connect(transport!, mcpRequestOptions(requestTimeout, opening.signal)))
      mcpClient = client
      mcpTransport = transport
      status = {
        status: "connected",
      }
    } catch (error) {
      let diagnostics = localDiagnostics
      let failure = localFailure
      if (!diagnostics || !failure) {
        const initialized = initializeLocalDiagnostics(
          Object.fromEntries(
            Object.entries(baseEnvironment).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
          ),
        )
        diagnostics = initialized.diagnostics
        failure = initialized.failure
        localDiagnostics = diagnostics
        localFailure = failure
      }
      let cleanupError: unknown
      try {
        await closeClientAndTransport(key, client, transport)
      } catch (error) {
        cleanupError = error
      }
      status = failure(error)
      if (cleanupError) {
        throw new McpCreateCleanupError(
          cleanupConnection(key, mcp, client, transport, connectionCwd, options.serverID),
          status,
          new Error(diagnostics.sanitize(errorMessage(cleanupError))),
        )
      }
      options.signal?.throwIfAborted()
    }
  }

  if (!status) {
    status = {
      status: "failed" as const,
      error: "Unknown error",
    }
  }

  if (!mcpClient) {
    return {
      mcpClient: undefined,
      mcpConnection: undefined,
      status,
    }
  }

  const mcpConnection: McpConnection = {
    key,
    serverID: options.serverID,
    type: mcp.type,
    client: mcpClient,
    capabilitySnapshot: emptyInventory,
    toolInventoryVerified: false,
    listChangeGeneration: 0,
    catalogOwnerRef: options.catalogOwnerRef ?? (options.credentialAuthority.kind === "project" ? "mcp-config" : undefined),
    transport: mcpTransport,
    command: mcp.type === "local" ? mcp.command : undefined,
    cwd: connectionCwd,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    configIdentity: mcpConfigIdentity(mcp),
  }
  log.info("MCP transport connected", {
    key,
    serverID: mcpConnection.serverID,
    catalogOwnerRef: mcpConnection.catalogOwnerRef,
    transport: transportName!,
  })
  registerNotificationHandlers(directory, mcpConnection, requestTimeout)
  let listToolsError: string | undefined
  if (!options.skipToolListVerification) {
    try {
      await refreshConnectionCapabilityInventory(mcpConnection, requestTimeout, "tool_and_prompt", options.signal)
    } catch (err) {
      listToolsError = localDiagnostics?.sanitize(errorMessage(err)) ?? errorMessage(err)
      log.error("failed to verify capabilities from client", { key, error: listToolsError })
    }
  }
  if (listToolsError !== undefined) {
    const failureMessage = listToolsError || "MCP listTools returned no result"
    let cleanupError: unknown
    try {
      await closeClientAndTransport(key, mcpClient, mcpTransport)
    } catch (error) {
      cleanupError = error
    }
    status = localFailure ? localFailure(failureMessage) : { status: "failed", error: failureMessage }
    if (cleanupError) {
      throw new McpCreateCleanupError(
        cleanupConnection(key, mcp, mcpClient, mcpTransport, connectionCwd, options.serverID),
        status,
        localDiagnostics ? new Error(localDiagnostics.sanitize(errorMessage(cleanupError))) : cleanupError,
      )
    }
    return {
      mcpClient: undefined,
      mcpConnection: undefined,
      status: {
        ...status,
      },
    }
  }

  return {
    mcpClient,
    mcpConnection,
    status,
  }
}

function localMcpBaseEnvironment(cmd: string, mcp: Extract<Config.Mcp, { type: "local" }>) {
  return {
    ...Env.snapshot(),
    ...(cmd === "opencorvus" ? { BUN_BE_BUN: "1" } : {}),
    ...mcp.environment,
  }
}
