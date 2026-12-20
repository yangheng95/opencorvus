import { ExitCode } from "../exit"
import { language, t } from "../interactive/i18n"
import { commands } from "../command-info"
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

type McpEntry = NonNullable<Config.Info["mcp"]>[string]

type McpConfigured = Config.Mcp
function isMcpConfigured(config: McpEntry): config is McpConfigured {
  return typeof config === "object" && config !== null && "type" in config
}

type McpDisabled = { enabled: false }
function isMcpDisabledOverride(config: McpEntry): config is McpDisabled {
  return typeof config === "object" && config !== null && !("type" in config) && config.enabled === false
}

type McpRemote = Extract<McpConfigured, { type: "remote" }>
type McpRemoteTransport = NonNullable<McpRemote["transport"]>
function isMcpRemote(config: McpEntry): config is McpRemote {
  return isMcpConfigured(config) && config.type === "remote"
}

export const McpCommand = cmd({
  ...commands.mcp,
  builder: (yargs) =>
    yargs
      .command(McpAddCommand)
      .command(McpListCommand)
      .command(McpScanCommand)
      .command(McpAuthCommand)
      .command(McpLogoutCommand)
      .command(McpDebugCommand)
      .demandCommand(),
  async handler() {},
})

const McpListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: "list MCP servers and their status",
  async handler() {
    const prompts = await import("@clack/prompts")
    const { MCP } = await import("../../mcp")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    await Instance.provide({
      directory: process.cwd(),
      async fn() {
        UI.empty()
        prompts.intro("MCP Servers")

        const config = await Config.get()
        const mcpServers = config.mcp ?? {}
        const statuses = await MCP.status()

        const servers = Object.entries(mcpServers).filter(
          (entry): entry is [string, McpConfigured | McpDisabled] =>
            isMcpConfigured(entry[1]) || isMcpDisabledOverride(entry[1]),
        )

        if (servers.length === 0) {
          prompts.log.warn("No MCP servers configured")
          prompts.outro("Add servers with: opencorvus mcp add")
          return
        }

        for (const [name, serverConfig] of servers) {
          const status = statuses[name]
          const hasOAuth = isMcpRemote(serverConfig) && !!serverConfig.oauth
          const hasStoredTokens = await MCP.hasStoredTokens(name)

          let statusIcon: string
          let statusText: string
          let hint = ""

          if (!status) {
            statusIcon = "○"
            statusText = "not initialized"
          } else if (status.status === "connected") {
            statusIcon = "✓"
            statusText = "connected"
            if (hasOAuth && hasStoredTokens) {
              hint = " (OAuth)"
            }
          } else if (status.status === "disabled") {
            statusIcon = "○"
            statusText = status.reason === "manual_disconnect" ? "disconnected manually" : "disabled"
          } else if (status.status === "disconnected") {
            statusIcon = "○"
            statusText = "disconnected"
          } else if (status.status === "connecting") {
            statusIcon = "◌"
            statusText = "connecting"
          } else if (status.status === "needs_auth") {
            statusIcon = "⚠"
            statusText = "needs authentication"
          } else if (status.status === "needs_client_registration") {
            statusIcon = "✗"
            statusText = "needs client registration"
            hint = "\n    " + status.error
          } else {
            statusIcon = "✗"
            statusText = "failed"
            hint = "\n    " + status.error
          }

          const typeHint = isMcpDisabledOverride(serverConfig)
            ? "disabled by config"
            : serverConfig.type === "remote"
              ? serverConfig.url
              : serverConfig.command.join(" ")
          prompts.log.info(
            `${statusIcon} ${name} ${UI.Style.TEXT_DIM}${statusText}${hint}\n    ${UI.Style.TEXT_DIM}${typeHint}`,
          )
        }

        prompts.outro(`${servers.length} server(s)`)
      },
    })
  },
})

const McpAuthCommand = cmd({
  command: "auth [name]",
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
              const url = cfg.url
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
      "url": "${serverConfig.url}",
      "transport": "${serverConfig.transport}",
      "oauth": {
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
          const url = serverConfig.url

          prompts.log.info(`${icon} ${name} ${UI.Style.TEXT_DIM}${statusText}\n    ${UI.Style.TEXT_DIM}${url}`)
        }

        prompts.outro(t("mcpServerCount", { count: oauthServers.length }))
      },
    })
  },
})

const McpLogoutCommand = cmd({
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
      async fn() {
        UI.empty()
        prompts.intro(t("mcpLogout"))

        const config = await Config.get()
        const mcpServers = config.mcp ?? {}
        const credentials = await MCP.projectAuthEntries()
        const serverNames = Object.entries(mcpServers)
          .filter((entry): entry is [string, McpRemote] => isMcpRemote(entry[1]) && entry[1].oauth !== false)
          .map(([name]) => name)
          .filter((name) => credentials.has(name))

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

        if (!credentials.has(serverName)) {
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

async function resolveConfigPath(baseDir: string, global = false) {
  const { Config } = await import("../../config/config")
  const { Instance } = await import("../../project/instance")
  return Config.resolveMcpConfigFile({
    baseDirectory: baseDir,
    worktree: global ? undefined : Instance.worktree,
    global,
  })
}

// Parse an argv vector, without shell expansion. Preserve ordinary Windows
// separators and empty quoted arguments, including quotes inside --key=value.
export function splitMcpCommand(command: string): string[] {
  const words: string[] = []
  let quote: string | undefined
  let word: string | undefined
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!
    const next = command[i + 1]
    if (!quote && /\s/u.test(char)) {
      if (word !== undefined) words.push(word)
      word = undefined
      continue
    }
    word ??= ""
    if (char === quote) {
      quote = undefined
    } else if (!quote && (char === '"' || char === "'")) {
      quote = char
    } else if (
      char === "\\" &&
      next &&
      quote !== "'" &&
      (next === '"' || (!quote && (next === "'" || /\s/u.test(next))))
    ) {
      word += next
      i++
    } else {
      word += char
    }
  }
  if (quote) throw new Error("Unclosed quote in MCP command")
  if (word !== undefined) words.push(word)
  if (!words[0]?.trim()) throw new Error("MCP command requires an executable")
  return words
}

const McpAddCommand = cmd({
  command: "add",
  describe: "add an MCP server",
  async handler() {
    const prompts = await import("@clack/prompts")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    const { Project } = await import("../../project/project")
    const { Global } = await import("../../global")
    await Instance.provide({
      directory: process.cwd(),
      async fn() {
        UI.empty()
        prompts.intro("Add MCP server")

        // Resolve config paths eagerly for hints
        const [projectConfigPath, globalConfigPath] = await Promise.all([
          resolveConfigPath(Instance.directory),
          resolveConfigPath(Global.Path.config, true),
        ])

        // Determine scope
        let configPath = globalConfigPath
        if (Project.isGitRepo(Instance.directory)) {
          const scopeResult = await prompts.select({
            message: "Location",
            options: [
              {
                label: "Current project",
                value: projectConfigPath,
                hint: projectConfigPath,
              },
              {
                label: "Global",
                value: globalConfigPath,
                hint: globalConfigPath,
              },
            ],
          })
          if (prompts.isCancel(scopeResult)) throw new UI.CancelledError()
          configPath = scopeResult
        }

        const name = await prompts.text({
          message: "Enter MCP server name",
          validate: (x) => (x && x.length > 0 ? undefined : "Required"),
        })
        if (prompts.isCancel(name)) throw new UI.CancelledError()

        const type = await prompts.select({
          message: "Select MCP server type",
          options: [
            {
              label: "Local",
              value: "local",
              hint: "Run a local command",
            },
            {
              label: "Remote",
              value: "remote",
              hint: "Connect to a remote URL",
            },
          ],
        })
        if (prompts.isCancel(type)) throw new UI.CancelledError()

        if (type === "local") {
          const command = await prompts.text({
            message: "Enter command to run",
            placeholder: "e.g., opencorvus x @modelcontextprotocol/server-filesystem",
            validate: (value) => {
              try {
                splitMcpCommand(value ?? "")
              } catch (error) {
                return error instanceof Error ? error.message : String(error)
              }
            },
          })
          if (prompts.isCancel(command)) throw new UI.CancelledError()

          const mcpConfig: Config.Mcp = {
            type: "local",
            command: splitMcpCommand(command),
          }

          await Config.writeMcpConfigEntry(name, mcpConfig, configPath)
          prompts.log.success(`MCP server "${name}" added to ${configPath}`)
          prompts.outro("MCP server added successfully")
          return
        }

        if (type === "remote") {
          const url = await prompts.text({
            message: "Enter MCP server URL",
            placeholder: "e.g., https://example.com/mcp",
            validate: (x) => {
              if (!x) return "Required"
              if (x.length === 0) return "Required"
              const isValid = URL.canParse(x)
              return isValid ? undefined : "Invalid URL"
            },
          })
          if (prompts.isCancel(url)) throw new UI.CancelledError()

          const transport = await prompts.select({
            message: "Select remote MCP transport",
            options: [
              {
                label: "Streamable HTTP",
                value: "streamable-http" satisfies McpRemoteTransport,
                hint: "Use for standard remote MCP endpoints",
              },
              {
                label: "SSE",
                value: "sse" satisfies McpRemoteTransport,
                hint: "Use only when the server requires SSE",
              },
            ],
          })
          if (prompts.isCancel(transport)) throw new UI.CancelledError()

          const useOAuth = await prompts.confirm({
            message: "Does this server require OAuth authentication?",
            initialValue: false,
          })
          if (prompts.isCancel(useOAuth)) throw new UI.CancelledError()

          let mcpConfig: Config.Mcp

          if (useOAuth) {
            const hasClientId = await prompts.confirm({
              message: "Do you have a pre-registered client ID?",
              initialValue: false,
            })
            if (prompts.isCancel(hasClientId)) throw new UI.CancelledError()

            if (hasClientId) {
              const clientId = await prompts.text({
                message: "Enter client ID",
                validate: (x) => (x && x.length > 0 ? undefined : "Required"),
              })
              if (prompts.isCancel(clientId)) throw new UI.CancelledError()

              const hasSecret = await prompts.confirm({
                message: "Do you have a client secret?",
                initialValue: false,
              })
              if (prompts.isCancel(hasSecret)) throw new UI.CancelledError()

              let clientSecret: string | undefined
              if (hasSecret) {
                const secret = await prompts.password({
                  message: "Enter client secret",
                })
                if (prompts.isCancel(secret)) throw new UI.CancelledError()
                clientSecret = secret
              }

              mcpConfig = {
                type: "remote",
                url,
                transport,
                oauth: {
                  clientId,
                  ...(clientSecret && { clientSecret }),
                },
              }
            } else {
              mcpConfig = {
                type: "remote",
                url,
                transport,
                oauth: {},
              }
            }
          } else {
            mcpConfig = {
              type: "remote",
              url,
              transport,
            }
          }

          await Config.writeMcpConfigEntry(name, mcpConfig, configPath)
          prompts.log.success(`MCP server "${name}" added to ${configPath}`)
        }

        prompts.outro("MCP server added successfully")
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
    const { VERSION } = await import("../../installation/version")
    await Instance.provide({
      directory: process.cwd(),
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

        if (serverConfig.oauth === false) {
          process.exitCode = ExitCode.FAILURE
          prompts.log.error(t("mcpNoOAuth", { name: serverName }))
          prompts.outro(t("mcpFailed"))
          return
        }

        prompts.log.info(t("mcpServer", { name: serverName }))
        prompts.log.info(t("scopeUrl") + " · " + serverConfig.url)

        // Check stored auth status
        const authStatus = await MCP.getAuthStatus(serverName)
        prompts.log.info(t("mcpAuthTitle") + " · " + getAuthStatusIcon(authStatus) + " " + getAuthStatusText(authStatus))

        const entry = (await MCP.projectAuthEntries()).get(serverName)
        if (entry?.tokens) {
          const credentialStatus = mcpDebugCredentialStatus(entry)
          prompts.log.info(t("mcpAccess") + " · " + t(credentialStatus.accessToken))
          if (entry.tokens.expiresAt) {
            const expiresDate = new Date(entry.tokens.expiresAt * 1000)
            const isExpired = entry.tokens.expiresAt < Date.now() / 1000
            prompts.log.info(t("mcpExpires") + " · " + expiresDate.toLocaleString(language()) + (isExpired ? " · " + t("expired") : ""))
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
        const debugTimeout = MCP.effectiveTimeout(serverConfig, config.experimental?.mcp_timeout)

        // Test basic HTTP connectivity first
        try {
          const response = await fetch(serverConfig.url, {
            method: "POST",
            ...MCP.mcpFetchRequestInit(debugTimeout),
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              method: "initialize",
              params: {
                protocolVersion: "2024-11-05",
                capabilities: {},
                clientInfo: { name: "opencorvus-debug", version: VERSION },
              },
              id: 1,
            }),
          })

          spinner.stop("HTTP " + response.status + " " + response.statusText)

          // Check for WWW-Authenticate header
          const wwwAuth = response.headers.get("www-authenticate")
          if (wwwAuth) {
            prompts.log.info(`WWW-Authenticate: ${wwwAuth}`)
          }

          if (response.status === 401) {
            prompts.log.warn(t("mcpUnauthorized"))

            prompts.log.info(t("mcpProbe"))
            try {
              const probe = await MCP.debugAuthProbe(serverName)
              if (probe.status === "already_authenticated") {
                prompts.log.success(t("mcpConnected"))
              } else {
                prompts.log.info(t("mcpRequired"))
                prompts.log.info(mcpDebugClientInformationLine(probe.clientInformation))
              }
            } catch (error) {
              process.exitCode = ExitCode.FAILURE
              prompts.log.error(t("error", { message: error instanceof Error ? error.message : String(error) }))
            }
          } else if (response.status >= 200 && response.status < 300) {
            const body = await response.text()
            try {
              const json = JSON.parse(body)
              if (json.error) {
                process.exitCode = ExitCode.FAILURE
                prompts.log.error(t("error", { message: json.error.message ?? t("mcpConnectFailed") }))
              } else if (json.result?.serverInfo) {
                prompts.log.info(t("mcpInfo") + " · " + JSON.stringify(json.result.serverInfo))
              }
            } catch {
              // The transport may also return an event stream.
            }
            if (process.exitCode !== ExitCode.FAILURE) prompts.log.success(t("mcpResponded"))
          } else {
            process.exitCode = ExitCode.FAILURE
            prompts.log.error(t("mcpStatus", { status: response.status }))
            const body = await response.text().catch(() => "")
            if (body) {
              prompts.log.info(t("mcpBody") + " · " + body.substring(0, 500))
            }
          }
        } catch (error) {
          process.exitCode = ExitCode.FAILURE
          spinner.stop(t("mcpConnectFailed"), 1)
          prompts.log.error(t("error", { message: error instanceof Error ? error.message : String(error) }))
        }

        prompts.outro(process.exitCode === ExitCode.FAILURE ? t("mcpFailed") : t("done"))
      },
    })
  },
})

const McpScanCommand = cmd({
  command: "scan",
  aliases: ["discover"],
  describe: "scan external Claude Code, Codex, DeepSeek Harness (DSH), and Cursor MCP configurations",
  builder: (yargs) =>
    yargs
      .option("json", {
        type: "boolean",
        default: false,
        describe: "output structured JSON discovery report",
      })
      .option("import-all", {
        type: "boolean",
        default: false,
        describe: "automatically import all discovered importable external MCP servers",
      })
      .option("scope", {
        type: "string",
        choices: ["global", "project"] as const,
        describe: "target configuration scope when importing (defaults to source recommendation)",
      }),
  async handler(args) {
    const prompts = await import("@clack/prompts")
    const { McpDiscovery } = await import("../../mcp/discovery")
    const { Instance } = await import("../../project/instance")
    await Instance.provide({
      directory: process.cwd(),
      async fn() {
        const report = await McpDiscovery.scan({ scope: "project", refresh: true })
        const importableItems = report.items.filter(
          (item) => item.status === "importable" || item.status === "name_conflict",
        )

        if (args.json) {
          if (args.importAll && importableItems.length > 0) {
            const receipt = await McpDiscovery.importItems({
              scope: "project",
              request: {
                items: importableItems.map((item) => ({
                  targetID: item.id,
                  targetName: item.status === "name_conflict" ? item.suggestedTargetName : item.name,
                })),
                ...(args.scope ? { targetScope: args.scope } : {}),
              },
            })
            process.stdout.write(`${JSON.stringify({ report, importReceipt: receipt }, null, 2)}\n`)
            return
          }
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
          return
        }

        UI.empty()
        prompts.intro("External MCP Discovery")

        if (report.items.length === 0) {
          prompts.log.info("No external MCP configurations detected in Claude Code, Codex, DSH, or Cursor.")
          prompts.outro("Done")
          return
        }

        for (const item of report.items) {
          const badge =
            item.status === "importable"
              ? "✓ importable"
              : item.status === "name_conflict"
                ? `⚠ conflict → ${item.suggestedTargetName}`
                : item.status === "native_equivalent"
                  ? `★ native (${item.nativeEquivalent?.id ?? "built-in"})`
                  : item.status === "already_configured"
                    ? "● configured"
                    : "○ skipped"
          const envNote = item.envVarNames.length > 0 ? ` [env: ${item.envVarNames.join(", ")}]` : ""
          prompts.log.message(`${badge}  ${item.name} (${item.sourceLabel})\n  ${item.summary}${envNote}`)
        }

        if (args.importAll && importableItems.length > 0) {
          const receipt = await McpDiscovery.importItems({
            scope: "project",
            request: {
              items: importableItems.map((item) => ({
                targetID: item.id,
                targetName: item.status === "name_conflict" ? item.suggestedTargetName : item.name,
              })),
              ...(args.scope ? { targetScope: args.scope } : {}),
            },
          })
          prompts.log.success(
            `Imported ${receipt.imported.length} external MCP server(s): ${receipt.imported.map((entry) => `${entry.name} (${entry.targetScope})`).join(", ")}`,
          )
        } else if (importableItems.length > 0) {
          prompts.log.info(`Run 'opencorvus mcp scan --import-all' to import ${importableItems.length} server(s).`)
        }

        prompts.outro("Scan complete")
      },
    })
  },
})
