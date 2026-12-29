import { isMcpConfigured, isMcpDisabledOverride } from "@/mcp/identity"
import { redactRemoteUrlSummary, redactCommandPreview } from "@/mcp/discovery-candidate"
import { McpConfigSchema } from "@/config/mcp-schema"
import { decodeMcpInitialization } from "./mcp-initialize"
import { splitCommandArgs } from "../argv"
import { local, number, stateLabel } from "../interactive/i18n"
import { commands, mcpScanCommand } from "../command-info"
import { ExitCode } from "../exit"
import { importMcpDiscoveryBatches, isActionableMcpDiscoveryItem, mcpDiscoveryTarget } from "@opencorvus-ai/transport-protocol"
import { cmd } from "./cmd"
import { coerceOptionalSingleChoice, coerceSingleString, serverAddress } from "./attach-options"
import { attachDirectory } from "./attach"
import { UI } from "../ui"
import type { MCP } from "../../mcp"
import type { Config } from "../../config/config"
import {
  McpAuthCommand,
  McpLogoutCommand,
  McpDebugCommand,
  isMcpRemote,
  type McpRemoteTransport,
  type McpEntry,
  type McpConfigured,
  type McpDisabled,
} from "./mcp-auth-commands"

export { mcpDebugCredentialStatus, mcpDebugClientInformationLine, McpDebugCommand } from "./mcp-auth-commands"

export { decodeMcpInitialization }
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

interface McpListEntry {
  name: string
  statusIcon: string
  statusText: string
  hint: string
  typeHint: string
}

interface McpListView {
  scope: "server" | "local_config"
  serverUrl?: string
  directory: string
  entries: McpListEntry[]
}

function formatMcpServerTypeHint(serverConfig: McpConfigured | McpDisabled | undefined): string {
  if (!serverConfig) return local("runtime only", "仅运行中状态")
  if (isMcpDisabledOverride(serverConfig)) return local("disabled by config", "配置已禁用")
  return serverConfig.type === "remote"
    ? redactRemoteUrlSummary(serverConfig.url)
    : redactCommandPreview(serverConfig.command)
}

function formatLiveMcpStatus(status: MCP.Status | undefined): { statusIcon: string; statusText: string } {
  if (!status) {
    return { statusIcon: "○", statusText: local("not initialized", "尚未初始化") }
  }
  if (status.status === "connected") {
    return { statusIcon: "✓", statusText: stateLabel(status.status) }
  }
  if (status.status === "disabled") {
    return {
      statusIcon: "○",
      statusText:
        status.reason === "manual_disconnect"
          ? local("disconnected manually", "已手动断开")
          : stateLabel(status.status),
    }
  }
  if (status.status === "disconnected") {
    return { statusIcon: "○", statusText: stateLabel(status.status) }
  }
  if (status.status === "connecting") {
    return { statusIcon: "◌", statusText: stateLabel(status.status) }
  }
  if (status.status === "needs_auth") {
    return { statusIcon: "⚠", statusText: stateLabel(status.status) }
  }
  return { statusIcon: "✗", statusText: stateLabel(status.status) }
}

function mcpListUrl(url?: string, envUrl = process.env.OPENCORVUS_URL) {
  return url ?? envUrl?.trim()
}

const listNames = ["list", "ls"] as const

/** Only inspect the validated yargs command path and its canonical option. */
export function isAttachedMcpList(options: Record<string, unknown>): boolean {
  const route = options._
  return Array.isArray(route) && route[0] === commands.mcp.command && listNames.some(name => name === route[1]) &&
    Boolean(mcpListUrl(typeof options.url === "string" ? options.url : undefined))
}

/**
 * Resolve MCP servers for `opencorvus mcp list`.
 * When `url` (or `OPENCORVUS_URL`) is provided, queries the target running
 * server's authoritative `GET /mcp` status projection. Otherwise enumerates
 * local configuration without initializing MCP runtime maps or claiming live
 * connection state.
 */
export async function loadMcpListView(options: {
  url?: string
  dir?: string
  envUrl?: string
} = {}): Promise<McpListView> {
  const configuredUrl = mcpListUrl(options.url, options.envUrl)
  const directory = attachDirectory(options.dir)

  if (configuredUrl) {
    const { attach } = await import("./attach")
    const server = attach({ url: configuredUrl, dir: directory })
    const [config, statuses] = await Promise.all([
      server.result("config.get", server.client.config.get()),
      server.result("mcp.status", server.client.mcp.status()),
    ])
    const mcpServers = (config?.mcp ?? {}) as Record<string, McpEntry>
    const statusMap = (statuses ?? {}) as Record<string, MCP.Status>
    const names = new Set<string>()
    for (const [name, entry] of Object.entries(mcpServers)) {
      if (isMcpConfigured(entry) || isMcpDisabledOverride(entry)) names.add(name)
    }
    for (const name of Object.keys(statusMap)) names.add(name)

    const entries: McpListEntry[] = []
    for (const name of names) {
      const rawConfig = mcpServers[name]
      const serverConfig =
        rawConfig && (isMcpConfigured(rawConfig) || isMcpDisabledOverride(rawConfig)) ? rawConfig : undefined
      const { statusIcon, statusText } = formatLiveMcpStatus(statusMap[name])
      entries.push({
        name,
        statusIcon,
        statusText,
        hint: "",
        typeHint: formatMcpServerTypeHint(serverConfig),
      })
    }
    return {
      scope: "server",
      serverUrl: server.baseUrl,
      directory: server.directory,
      entries,
    }
  }

  const { MCP } = await import("../../mcp")
  const { Config } = await import("../../config/config")
  const { Instance } = await import("../../project/instance")
  return Instance.provide({
    directory,
    persistRegistration: false,
    async fn() {
      const config = await Config.get()
      const mcpServers = config.mcp ?? {}
      const servers = Object.entries(mcpServers).filter(
        (entry): entry is [string, McpConfigured | McpDisabled] =>
          isMcpConfigured(entry[1]) || isMcpDisabledOverride(entry[1]),
      )

      const entries: McpListEntry[] = []
      for (const [name, serverConfig] of servers) {
        const disabled = isMcpDisabledOverride(serverConfig) || serverConfig.enabled === false
        const hasOAuth = isMcpRemote(serverConfig) && serverConfig.oauth !== false
        const hasStoredTokens = hasOAuth ? await MCP.hasStoredTokens(name) : false
        entries.push({
          name,
          statusIcon: "○",
          statusText: disabled
            ? local("disabled by config", "配置已禁用")
            : local("configured (runtime state unobserved)", "已配置（未查询实时状态）"),
          hint: !disabled && hasOAuth && hasStoredTokens ? " (OAuth)" : "",
          typeHint: formatMcpServerTypeHint(serverConfig),
        })
      }
      return {
        scope: "local_config",
        directory,
        entries,
      }
    },
  })
}

const McpListCommand = cmd({
  command: listNames[0],
  aliases: listNames.slice(1),
  describe: local("list MCP servers and their status", "列出 MCP 服务器及状态"),
  builder: (yargs) =>
    yargs
      .option("url", {
        alias: ["attach"],
        coerce: serverAddress,
        type: "string",
        describe: local(
          "base URL of a running opencorvus server to inspect live MCP status (default: local configuration unless OPENCORVUS_URL is set)",
          "运行中服务的地址，用于查询实时 MCP 状态（未设置 OPENCORVUS_URL 时默认仅读取本地配置）",
        ),
      })
      .option("dir", {
        type: "string",
        coerce: coerceSingleString("--dir"),
        describe: local("project directory to inspect (default: current directory)", "要检查的项目目录（默认当前目录）"),
      }),
  async handler(args) {
    const prompts = await import("@clack/prompts")
    UI.empty()
    const view = await loadMcpListView({ url: args.url, dir: args.dir })
    prompts.intro(
      view.scope === "server"
        ? local(`MCP Servers · live server (${view.serverUrl})`, `MCP 服务器 · 运行中服务（${view.serverUrl}）`)
        : local(
            "MCP Servers · local configuration (live runtime state not queried)",
            "MCP 服务器 · 本地配置（未查询运行中服务实时状态）",
          ),
    )

    if (view.entries.length === 0) {
      prompts.log.warn(local("No MCP servers configured", "尚未配置 MCP 服务器"))
      prompts.outro(local("Add servers with: opencorvus mcp add", "使用 opencorvus mcp add 添加服务器"))
      return
    }

    for (const entry of view.entries) {
      prompts.log.info(
        `${entry.statusIcon} ${entry.name} ${UI.Style.TEXT_DIM}${entry.statusText}${entry.hint}\n    ${UI.Style.TEXT_DIM}${entry.typeHint}`,
      )
    }

    const scopeHint =
      view.scope === "local_config"
        ? local(" · pass --url <server> for live runtime status", " · 传入 --url <服务地址> 可查询实时状态")
        : ""
    prompts.outro(number(view.entries.length) + local(" server(s)", " 台服务器") + scopeHint)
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

export const splitMcpCommand = (command: string): [string, ...string[]] => {
  const [executable, ...args] = splitCommandArgs(command, {
    quote: "Unclosed quote in MCP command",
    empty: "MCP command requires an executable",
  })
  return [executable!, ...args]
}

const McpAddCommand = cmd({
  command: "add",
  describe: local("add an MCP server", "添加 MCP 服务器"),
  async handler() {
    const { requireInteractiveTerminal } = await import("../execution/session")
    requireInteractiveTerminal(
      local(
        "Interactive terminal required to run `opencorvus mcp add`.",
        "运行 `opencorvus mcp add` 需要交互式终端。",
      ),
    )
    const prompts = await import("@clack/prompts")
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    const { Project } = await import("../../project/project")
    const { Global } = await import("../../global")
    await Instance.provide({
      directory: process.cwd(),
      persistRegistration: false,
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

          await Config.writeMcpConfigEntry(name, McpConfigSchema.Mcp.parse(mcpConfig), configPath)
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

              const issuer = await prompts.text({
                message: local("Authorization server issuer URL", "授权服务器签发者地址"),
                validate: value => McpConfigSchema.McpOAuth.safeParse({ clientId, issuer: value }).success
                  ? undefined : local("Enter a valid issuer URL", "请输入有效的签发者地址"),
              })
              if (prompts.isCancel(issuer)) throw new UI.CancelledError()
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
                  issuer,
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
              oauth: false,
            }
          }

          await Config.writeMcpConfigEntry(name, McpConfigSchema.Mcp.parse(mcpConfig), configPath)
          prompts.log.success([local("Added MCP server", "已添加 MCP 服务器"), name, configPath].join(" · "))
        }

        prompts.outro(local("MCP server added successfully", "已成功添加 MCP 服务器"))
      },
    })
  },
})

const McpScanCommand = cmd({
  command: mcpScanCommand.command,
  aliases: [...mcpScanCommand.aliases],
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
        coerce: coerceOptionalSingleChoice(["global", "project"] as const, "--scope"),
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
      persistRegistration: false,
      async fn() {
        const report = await McpDiscovery.scan({ scope: "project", refresh: true })
        const importableItems = report.items.filter(isActionableMcpDiscoveryItem)
        const importAll = async () => {
          const receipt = await importMcpDiscoveryBatches(
            { items: importableItems.map(mcpDiscoveryTarget), targetScope: args.scope },
            request => McpDiscovery.importItems({ scope: "project", request }),
            error => error instanceof Error ? error.message : String(error),
          )
          if (receipt.partial) process.exitCode = ExitCode.FAILURE
          return receipt
        }

        if (args.json) {
          if (args.importAll && importableItems.length > 0) {
            const receipt = await importAll()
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
          const badge = item.dismissed
            ? local("○ dismissed", "○ 已忽略")
            : item.status === "importable"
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
          const receipt = await importAll()
          if (receipt.imported.length) prompts.log.success(
            local("Imported ", "已导入 ") +
              number(receipt.imported.length) +
              " · " +
              receipt.imported.map((entry) => entry.name + " (" + stateLabel(entry.targetScope) + ")").join(", "),
          )
          for (const skipped of receipt.skipped) {
            prompts.log.warn(local("Skipped ", "已跳过 ") + skipped.targetID + " · " + skipped.reason)
          }
          if (receipt.partial) {
            const { failedTargetIDs, unattemptedTargetIDs, message } = receipt.partial
            prompts.log.error(local("Import stopped", "导入中断") + " · " + message)
            prompts.log.warn(local("Failed batch", "失败批次") + " · " + failedTargetIDs.join(", "))
            if (unattemptedTargetIDs.length) {
              prompts.log.warn(local("Not attempted", "尚未尝试") + " · " + unattemptedTargetIDs.join(", "))
            }
          }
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
