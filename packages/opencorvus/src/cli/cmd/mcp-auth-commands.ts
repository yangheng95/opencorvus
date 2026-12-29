import { isMcpConfigured } from "@/mcp/identity"
import { redactRemoteUrlSummary } from "@/mcp/discovery-candidate"
import { ExitCode } from "../exit"
import { mcpAuthCommand } from "../command-info"
import { language, stateLabel, t } from "../interactive/i18n"
import { cmd } from "./cmd"
import { UI } from "../ui"
import type { MCP } from "../../mcp"
import type { McpAuth } from "../../mcp/auth"
import type { Config } from "../../config/config"

function getAuthStatusIcon(status: MCP.AuthStatus): string {
  switch (status) {
    case "authenticated":
      return "✓"
    case "expired":
      return "⚠"
    case "not_authenticated":
      return "✗"
  }
}

function getAuthStatusText(status: MCP.AuthStatus): string {
  switch (status) {
    case "authenticated":
      return t("authenticated")
    case "expired":
      return t("expired")
    case "not_authenticated":
      return t("notAuthenticated")
  }
}

export function mcpDebugCredentialStatus(entry: McpAuth.Entry | undefined) {
  return {
    accessToken: entry?.tokens ? "present" : "absent",
    refreshToken: entry?.tokens?.refreshToken ? "present" : "absent",
    clientID: entry?.clientInfo ? "present" : "absent",
    clientSecret: entry?.clientInfo?.clientSecret ? "present" : "absent",
  } as const
}

export function mcpDebugClientInformationLine(clientInfo: { client_id: string } | undefined) {
  return clientInfo ? t("clientKnown") : t("clientUnknown")
}

export type McpEntry = NonNullable<Config.Info["mcp"]>[string]

export type McpConfigured = Config.Mcp
export type McpDisabled = { enabled: false }
type McpRemote = Extract<McpConfigured, { type: "remote" }>
export type McpRemoteTransport = NonNullable<McpRemote["transport"]>
export function isMcpRemote(config: McpEntry): config is McpRemote {
  return isMcpConfigured(config) && config.type === "remote"
}

export const McpAuthCommand = cmd({
  command: mcpAuthCommand,
  describe: t("mcpAuthHelp"),
  builder: (yargs) =>
    yargs
      .positional("name", {
        describe: t("mcpName"),
        type: "string",
      })
      .command(McpAuthListCommand),
  async handler(args) {
    const prompts = await import("@clack/prompts")
    const { MCP } = await import("../../mcp")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    const { Bus } = await import("../../bus")
    await Instance.provide({
      directory: process.cwd(),
      persistRegistration: false,
      async fn() {
        UI.empty()
        prompts.intro(t("mcpAuth"))

        const config = await Config.get()
        const mcpServers = config.mcp ?? {}

        // Get OAuth-capable servers (remote servers with oauth not explicitly disabled)
        const oauthServers = Object.entries(mcpServers).filter(
          (entry): entry is [string, McpRemote] => isMcpRemote(entry[1]) && entry[1].oauth !== false,
        )

        if (oauthServers.length === 0) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpNoServers"))
          prompts.log.info(t("mcpSetup"))
          prompts.log.info(`
  "mcp": {
    "my-server": {
      "type": "remote",
      "url": "https://example.com/mcp",
      "transport": "streamable-http"
    }
  }`)
          prompts.outro(t("mcpFailed"))
          return
        }

        let serverName = args.name
        if (!serverName) {
          // Build options with auth status
          const options = await Promise.all(
            oauthServers.map(async ([name, cfg]) => {
              const authStatus = await MCP.getAuthStatus(name)
              const icon = getAuthStatusIcon(authStatus)
              const statusText = getAuthStatusText(authStatus)
              const url = redactRemoteUrlSummary(cfg.url)
              return {
                label: `${icon} ${name} (${statusText})`,
                value: name,
                hint: url,
              }
            }),
          )

          const selected = await prompts.select({
            message: t("mcpChoose"),
            options,
          })
          if (prompts.isCancel(selected)) throw new UI.CancelledError()
          serverName = selected
        }

        const serverConfig = mcpServers[serverName]
        if (!serverConfig) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpMissing", { name: serverName }))
          prompts.outro(t("mcpFailed"))
          return
        }

        if (!isMcpRemote(serverConfig) || serverConfig.oauth === false) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpNoOAuth", { name: serverName }))
          prompts.outro(t("mcpFailed"))
          return
        }

        // Check if already authenticated
        const authStatus = await MCP.getAuthStatus(serverName)
        if (authStatus === "authenticated") {
          const confirm = await prompts.confirm({
            message: t("mcpAgain", { name: serverName }),
          })
          if (prompts.isCancel(confirm) || !confirm) {
            prompts.outro(t("cancel"))
            return
          }
        } else if (authStatus === "expired") {
          prompts.log.warn(t("mcpExpired", { name: serverName }))
        }

        const spinner = prompts.spinner()
        spinner.start(t("mcpStart"))

        // Subscribe to browser open failure events to show URL for manual opening
        const unsubscribe = Bus.subscribe(MCP.BrowserOpenFailed, (evt) => {
          if (evt.properties.mcpName === serverName) {
            spinner.stop(t("browserFailed"))
            prompts.log.warn(t("browserManual"))
            prompts.log.info(evt.properties.url)
            spinner.start(t("authorize"))
          }
        })

        try {
          const status = await MCP.authenticate(serverName)
          if (status.status !== "connected") process.exitCode = ExitCode.FAILURE

          if (status.status === "connected") {
            spinner.stop(t("mcpOK"))
          } else if (status.status === "needs_client_registration") {
            spinner.stop(t("mcpAuthFailed"), 1)
            prompts.log.error(status.error)
            prompts.log.info(t("clientSetup"))
            prompts.log.info(`
  "mcp": {
    "${serverName}": {
      "type": "remote",
      "url": "${redactRemoteUrlSummary(serverConfig.url)}",
      "transport": "${serverConfig.transport}",
      "oauth": {
        "issuer": "https://auth.example.com",
        "clientId": "your-client-id",
        "clientSecret": "your-client-secret"
      }
    }
  }`)
          } else if (status.status === "failed") {
            spinner.stop(t("mcpAuthFailed"), 1)
            prompts.log.error(status.error)
          } else {
            spinner.stop(t("mcpStatus", { status: status.status }), 1)
          }
        } catch (error) {
          process.exitCode = ExitCode.FAILURE
          spinner.stop(t("mcpAuthFailed"), 1)
          prompts.log.error(error instanceof Error ? error.message : String(error))
        } finally {
          unsubscribe()
        }

        prompts.outro(process.exitCode === ExitCode.FAILURE ? t("mcpFailed") : t("done"))
      },
    })
  },
})

const McpAuthListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: t("mcpAuthList"),
  async handler() {
    const prompts = await import("@clack/prompts")
    const { MCP } = await import("../../mcp")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    await Instance.provide({
      directory: process.cwd(),
      persistRegistration: false,
      async fn() {
        UI.empty()
        prompts.intro(t("mcpAuthTitle"))

        const config = await Config.get()
        const mcpServers = config.mcp ?? {}

        // Get OAuth-capable servers
        const oauthServers = Object.entries(mcpServers).filter(
          (entry): entry is [string, McpRemote] => isMcpRemote(entry[1]) && entry[1].oauth !== false,
        )

        if (oauthServers.length === 0) {
          prompts.log.warn(t("mcpNoServers"))
          prompts.outro(t("done"))
          return
        }

        for (const [name, serverConfig] of oauthServers) {
          const authStatus = await MCP.getAuthStatus(name)
          const icon = getAuthStatusIcon(authStatus)
          const statusText = getAuthStatusText(authStatus)
          const url = redactRemoteUrlSummary(serverConfig.url)

          prompts.log.info(`${icon} ${name} ${UI.Style.TEXT_DIM}${statusText}\n    ${UI.Style.TEXT_DIM}${url}`)
        }

        prompts.outro(t("mcpServerCount", { count: oauthServers.length }))
      },
    })
  },
})

export const McpLogoutCommand = cmd({
  command: "logout [name]",
  describe: t("mcpLogoutHelp"),
  builder: (yargs) =>
    yargs.positional("name", {
      describe: t("mcpName"),
      type: "string",
    }),
  async handler(args) {
    const prompts = await import("@clack/prompts")
    const { MCP } = await import("../../mcp")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    await Instance.provide({
      directory: process.cwd(),
      persistRegistration: false,
      async fn() {
        UI.empty()
        prompts.intro(t("mcpLogout"))

        const config = await Config.get()
        const mcpServers = config.mcp ?? {}
        const credentials = await MCP.projectAuthEntries()
        const hasOAuthState = (entry: Awaited<ReturnType<typeof MCP.projectAuthEntries>> extends Map<string, infer V> ? V : never) =>
          Boolean(entry.tokens || entry.clientInfo || entry.tokenClientInfo || entry.oauthState || entry.oauthFinishing)
        const serverNames = Object.entries(mcpServers)
          .filter((entry): entry is [string, McpRemote] => isMcpRemote(entry[1]) && entry[1].oauth !== false)
          .map(([name]) => name)
          .filter((name) => {
            const entry = credentials.get(name)
            return Boolean(entry && hasOAuthState(entry))
          })

        if (serverNames.length === 0) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpNoCredentials"))
          prompts.outro(t("mcpFailed"))
          return
        }

        let serverName = args.name
        if (!serverName) {
          const selected = await prompts.select({
            message: t("mcpLogoutChoose"),
            options: serverNames.map((name) => {
              const entry = credentials.get(name)
              const hasTokens = !!entry?.tokens
              const hasClient = !!entry?.clientInfo
              let hint = ""
              if (hasTokens && hasClient) hint = t("mcpTokens")
              else if (hasTokens) hint = t("tokenCount")
              else if (hasClient) hint = t("mcpClientReg")
              return {
                label: name,
                value: name,
                hint,
              }
            }),
          })
          if (prompts.isCancel(selected)) throw new UI.CancelledError()
          serverName = selected
        }

        const selectedEntry = credentials.get(serverName)
        if (!serverNames.includes(serverName) || !selectedEntry || !hasOAuthState(selectedEntry)) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpNoEntry", { name: serverName }))
          prompts.outro(t("mcpFailed"))
          return
        }

        await MCP.removeAuth(serverName)
        prompts.log.success(t("mcpRemoved", { name: serverName }))
        prompts.outro(t("done"))
      },
    })
  },
})

export const McpDebugCommand = cmd({
  command: "debug <name>",
  describe: t("mcpDebugHelp"),
  builder: (yargs) =>
    yargs.positional("name", {
      describe: t("mcpName"),
      type: "string",
      demandOption: true,
    }),
  async handler(args) {
    const prompts = await import("@clack/prompts")
    const { MCP } = await import("../../mcp")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    await Instance.provide({
      directory: process.cwd(),
      persistRegistration: false,
      async fn() {
        UI.empty()
        prompts.intro(t("mcpDebug"))

        const config = await Config.get()
        const mcpServers = config.mcp ?? {}
        const serverName = args.name

        const serverConfig = mcpServers[serverName]
        if (!serverConfig) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpMissing", { name: serverName }))
          prompts.outro(t("mcpFailed"))
          return
        }

        if (!isMcpRemote(serverConfig)) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpLocal", { name: serverName }))
          prompts.outro(t("mcpFailed"))
          return
        }

        prompts.log.info(t("mcpServer", { name: serverName }))
        prompts.log.info(t("scopeUrl") + " · " + redactRemoteUrlSummary(serverConfig.url))

        // Check stored auth status
        const authStatus = await MCP.getAuthStatus(serverName)
        prompts.log.info(
          t("mcpAuthTitle") + " · " + getAuthStatusIcon(authStatus) + " " + getAuthStatusText(authStatus),
        )

        const entry = await (await import("@/mcp/oauth")).configuredAuthEntry(serverName)
        if (entry?.tokens) {
          const credentialStatus = mcpDebugCredentialStatus(entry)
          prompts.log.info(t("mcpAccess") + " · " + t(credentialStatus.accessToken))
          if (entry.tokens.expiresAt) {
            const expiresDate = new Date(entry.tokens.expiresAt * 1000)
            const isExpired = entry.tokens.expiresAt < Date.now() / 1000
            prompts.log.info(
              t("mcpExpires") +
                " · " +
                expiresDate.toLocaleString(language()) +
                (isExpired ? " · " + t("expired") : ""),
            )
          }
          prompts.log.info(t("mcpRefresh") + " · " + t(credentialStatus.refreshToken))
        }
        if (entry?.clientInfo) {
          const credentialStatus = mcpDebugCredentialStatus(entry)
          prompts.log.info(t("mcpClientID") + " · " + t(credentialStatus.clientID))
          prompts.log.info(t("mcpClientSecret") + " · " + t(credentialStatus.clientSecret))
          if (entry.clientInfo.clientSecretExpiresAt) {
            const expiresDate = new Date(entry.clientInfo.clientSecretExpiresAt * 1000)
            prompts.log.info(t("mcpSecretExpires") + " · " + expiresDate.toLocaleString(language()))
          }
        }

        const spinner = prompts.spinner()
        spinner.start(t("mcpTesting"))
        try {
          if (serverConfig.enabled === false) {
            spinner.stop(stateLabel("disabled"))
          } else if (serverConfig.oauth !== false && !serverConfig.credential) {
            const probe = await MCP.debugAuthProbe(serverName)
            spinner.stop(probe.status === "authorization_required" ? stateLabel("needs_auth") : t("mcpConnected"))
          } else {
            await MCP.connect(serverName)
            spinner.stop(t("mcpConnected"))
          }
        } catch {
          const status = (await MCP.status())[serverName]
          process.exitCode = ExitCode.FAILURE
          spinner.stop(t("mcpConnectFailed"), 1)
          if (status) prompts.log.error(stateLabel(status.status))
        }

        prompts.outro(process.exitCode === ExitCode.FAILURE ? t("mcpFailed") : t("done"))
      },
    })
  },
})
