import { splitCommandArgs } from "../argv"
import { ExitCode } from "../exit"
import { local, number, language, stateLabel, t } from "../interactive/i18n"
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
  describe: local("list MCP servers and their status", "列出 MCP 服务器及状态"),
  async handler() {
    const prompts = await import("@clack/prompts")
    const { MCP } = await import("../../mcp")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    await Instance.provide({
      directory: process.cwd(),
      async fn() {
        UI.empty()
        prompts.intro(local("MCP Servers", "MCP 服务器"))

        const config = await Config.get()
        const mcpServers = config.mcp ?? {}
        const statuses = await MCP.status()

        const servers = Object.entries(mcpServers).filter(
          (entry): entry is [string, McpConfigured | McpDisabled] =>
            isMcpConfigured(entry[1]) || isMcpDisabledOverride(entry[1]),
        )

        if (servers.length === 0) {
          prompts.log.warn(local("No MCP servers configured", "尚未配置 MCP 服务器"))
          prompts.outro(local("Add servers with: opencorvus mcp add", "使用 opencorvus mcp add 添加服务器"))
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
            statusText = local("not initialized", "尚未初始化")
          } else if (status.status === "connected") {
            statusIcon = "✓"
            statusText = stateLabel(status.status)
            if (hasOAuth && hasStoredTokens) {
              hint = " (OAuth)"
            }
          } else if (status.status === "disabled") {
            statusIcon = "○"
            statusText =
              status.reason === "manual_disconnect"
                ? local("disconnected manually", "已手动断开")
                : stateLabel(status.status)
          } else if (status.status === "disconnected") {
            statusIcon = "○"
            statusText = stateLabel(status.status)
          } else if (status.status === "connecting") {
            statusIcon = "◌"
            statusText = stateLabel(status.status)
          } else if (status.status === "needs_auth") {
            statusIcon = "⚠"
            statusText = stateLabel(status.status)
          } else if (status.status === "needs_client_registration") {
            statusIcon = "✗"
            statusText = stateLabel(status.status)
            hint = "\n    " + status.error
          } else {
            statusIcon = "✗"
            statusText = stateLabel(status.status)
            hint = "\n    " + status.error
          }

          const typeHint = isMcpDisabledOverride(serverConfig)
            ? local("disabled by config", "配置已禁用")
            : serverConfig.type === "remote"
              ? serverConfig.url
              : serverConfig.command.join(" ")
          prompts.log.info(
            `${statusIcon} ${name} ${UI.Style.TEXT_DIM}${statusText}${hint}\n    ${UI.Style.TEXT_DIM}${typeHint}`,
          )
        }

        prompts.outro(number(servers.length) + local(" server(s)", " 台服务器"))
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

export const splitMcpCommand = (command: string) =>
  splitCommandArgs(command, { quote: "Unclosed quote in MCP command", empty: "MCP command requires an executable" })

const McpAddCommand = cmd({
  command: "add",
  describe: local("add an MCP server", "添加 MCP 服务器"),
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
        prompts.intro(local("Add MCP server", "添加 MCP 服务器"))

        // Resolve config paths eagerly for hints
        const [projectConfigPath, globalConfigPath] = await Promise.all([
          resolveConfigPath(Instance.directory),
          resolveConfigPath(Global.Path.config, true),
        ])

        // Determine scope
        let configPath = globalConfigPath
        if (Project.isGitRepo(Instance.directory)) {
          const scopeResult = await prompts.select({
            message: local("Location", "位置"),
            options: [
              {
                label: local("Current project", "当前项目"),
                value: projectConfigPath,
                hint: projectConfigPath,
              },
              {
                label: local("Global", "全局"),
                value: globalConfigPath,
                hint: globalConfigPath,
              },
            ],
          })
          if (prompts.isCancel(scopeResult)) throw new UI.CancelledError()
          configPath = scopeResult
        }

        const name = await prompts.text({
          message: local("Enter MCP server name", "输入 MCP 服务器名称"),
          validate: (x) => (x && x.length > 0 ? undefined : local("Required", "必填")),
        })
        if (prompts.isCancel(name)) throw new UI.CancelledError()

        const type = await prompts.select({
          message: local("Select MCP server type", "选择服务器类型"),
          options: [
            {
              label: local("Local", "本地"),
              value: "local",
              hint: local("Run a local command", "执行本地命令"),
            },
            {
              label: local("Remote", "远程"),
              value: "remote",
              hint: local("Connect to a remote URL", "连接远程地址"),
            },
          ],
        })
        if (prompts.isCancel(type)) throw new UI.CancelledError()

        if (type === "local") {
          const command = await prompts.text({
            message: local("Enter command to run", "输入运行命令"),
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
          prompts.log.success([local("Added MCP server", "已添加 MCP 服务器"), name, configPath].join(" · "))
          prompts.outro(local("MCP server added successfully", "已成功添加 MCP 服务器"))
          return
        }

        if (type === "remote") {
          const url = await prompts.text({
            message: local("Enter MCP server URL", "输入 MCP 服务器地址"),
            placeholder: "e.g., https://example.com/mcp",
            validate: (x) => {
              if (!x) return local("Required", "必填")
              if (x.length === 0) return local("Required", "必填")
              const isValid = URL.canParse(x)
              return isValid ? undefined : local("Invalid URL", "地址无效")
            },
          })
          if (prompts.isCancel(url)) throw new UI.CancelledError()

          const transport = await prompts.select({
            message: local("Select remote MCP transport", "选择远程传输方式"),
            options: [
              {
                label: "Streamable HTTP",
                value: "streamable-http" satisfies McpRemoteTransport,
                hint: local("Use for standard remote MCP endpoints", "适用于标准远程 MCP 服务"),
              },
              {
                label: "SSE",
                value: "sse" satisfies McpRemoteTransport,
                hint: local("Use only when the server requires SSE", "仅用于要求 SSE 的服务器"),
              },
            ],
          })
          if (prompts.isCancel(transport)) throw new UI.CancelledError()

          const useOAuth = await prompts.confirm({
            message: local("Does this server require OAuth authentication?", "该服务器是否需要 OAuth 认证？"),
            initialValue: false,
          })
          if (prompts.isCancel(useOAuth)) throw new UI.CancelledError()

          let mcpConfig: Config.Mcp

          if (useOAuth) {
            const hasClientId = await prompts.confirm({
              message: local("Do you have a pre-registered client ID?", "是否已注册客户端标识？"),
              initialValue: false,
            })
            if (prompts.isCancel(hasClientId)) throw new UI.CancelledError()

            if (hasClientId) {
              const clientId = await prompts.text({
                message: local("Enter client ID", "输入客户端标识"),
                validate: (x) => (x && x.length > 0 ? undefined : local("Required", "必填")),
              })
              if (prompts.isCancel(clientId)) throw new UI.CancelledError()

              const hasSecret = await prompts.confirm({
                message: local("Do you have a client secret?", "是否有客户端密钥？"),
                initialValue: false,
              })
              if (prompts.isCancel(hasSecret)) throw new UI.CancelledError()

              let clientSecret: string | undefined
              if (hasSecret) {
                const secret = await prompts.password({
                  message: local("Enter client secret", "输入客户端密钥"),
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
          prompts.log.success([local("Added MCP server", "已添加 MCP 服务器"), name, configPath].join(" · "))
        }

        prompts.outro(local("MCP server added successfully", "已成功添加 MCP 服务器"))
      },
    })
  },
})

/** Decode one initialize receipt, including on a persistent event stream.
 * The fetch deadline bounds silence and the byte limit bounds busy peers. */
export async function decodeMcpInitialization(response: Response) {
  const { InitializeResultSchema, JSONRPCResponseSchema, JSONRPCNotificationSchema } = await import(
    "@modelcontextprotocol/sdk/types.js"
  )
  const { createParser } = await import("eventsource-parser")
  const invalid = () => new TypeError(local("Invalid MCP initialize response", "MCP 初始化响应无效"))
  const media = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  const reader = response.body?.getReader()
  if (!reader) throw invalid()
  try {
    if (media !== "application/json" && media !== "text/event-stream") throw invalid()
    let result: ReturnType<typeof InitializeResultSchema.parse> | undefined
    function decode(data: string) {
      if (result || !data.trim()) return
      const value = JSON.parse(data)
      if (media === "text/event-stream" && JSONRPCNotificationSchema.safeParse(value).success) return
      const parsed = JSONRPCResponseSchema.safeParse(value)
      if (!parsed.success || parsed.data.id !== 1) throw invalid()
      if ("error" in parsed.data) throw new Error(parsed.data.error.message)
      result = InitializeResultSchema.parse(parsed.data.result)
    }
    const parser = media === "text/event-stream" ? createParser({ onEvent: (event) => decode(event.data) }) : undefined
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let bytes = 0
    let body = ""
    while (!result) {
      const { done, value } = await reader.read()
      bytes += value?.byteLength ?? 0
      if (bytes > 1024 * 1024) throw invalid()
      const text = decoder.decode(value, { stream: !done })
      if (parser) parser.feed(text)
      else body += text
      if (done) {
        if (!parser) decode(body)
        break
      }
    }
    if (!result) throw invalid()
    return result
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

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
        prompts.log.info(
          t("mcpAuthTitle") + " · " + getAuthStatusIcon(authStatus) + " " + getAuthStatusText(authStatus),
        )

        const entry = (await MCP.projectAuthEntries()).get(serverName)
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
            void response.body?.cancel().catch(() => {})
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
            const initialized = await decodeMcpInitialization(response)
            prompts.log.info(t("mcpInfo") + " · " + JSON.stringify(initialized.serverInfo))
            prompts.log.success(t("mcpResponded"))
          } else {
            process.exitCode = ExitCode.FAILURE
            prompts.log.error(t("mcpStatus", { status: response.status }))
            void response.body?.cancel().catch(() => {})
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
  describe: local(
    "scan external Claude Code, Codex, DeepSeek Harness (DSH), and Cursor MCP configurations",
    "扫描 Claude Code、Codex、DeepSeek Harness（DSH）和 Cursor 的 MCP 配置",
  ),
  builder: (yargs) =>
    yargs
      .option("json", {
        type: "boolean",
        default: false,
        describe: local("output structured JSON discovery report", "输出 JSON 发现报告"),
      })
      .option("import-all", {
        type: "boolean",
        default: false,
        describe: local(
          "automatically import all discovered importable external MCP servers",
          "自动导入可用的外部 MCP 服务器",
        ),
      })
      .option("scope", {
        type: "string",
        choices: ["global", "project"] as const,
        describe: local(
          "target configuration scope when importing (defaults to source recommendation)",
          "导入的目标范围（默认使用来源建议）",
        ),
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
        prompts.intro(local("External MCP Discovery", "发现外部 MCP 配置"))

        if (report.items.length === 0) {
          prompts.log.info(
            local(
              "No external MCP configurations detected in Claude Code, Codex, DSH, or Cursor.",
              "未在 Claude Code、Codex、DSH 或 Cursor 中发现 MCP 配置。",
            ),
          )
          prompts.outro(local("Done", "完成"))
          return
        }

        for (const item of report.items) {
          const badge =
            item.status === "importable"
              ? local("✓ importable", "✓ 可导入")
              : item.status === "name_conflict"
                ? local("⚠ conflict → ", "⚠ 名称冲突 → ") + item.suggestedTargetName
                : item.status === "native_equivalent"
                  ? local("★ native · ", "★ 内置 · ") + (item.nativeEquivalent?.id ?? "—")
                  : item.status === "already_configured"
                    ? local("● configured", "● 已配置")
                    : local("○ skipped", "○ 已跳过")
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
            local("Imported ", "已导入 ") +
              number(receipt.imported.length) +
              " · " +
              receipt.imported.map((entry) => entry.name + " (" + stateLabel(entry.targetScope) + ")").join(", "),
          )
        } else if (importableItems.length > 0) {
          prompts.log.info(
            local("Import with ", "导入命令 ") + "opencorvus mcp scan --import-all · " + number(importableItems.length),
          )
        }

        prompts.outro(local("Scan complete", "扫描完成"))
      },
    })
  },
})
