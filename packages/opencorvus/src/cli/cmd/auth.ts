import { ExitCode } from "../exit"
import { authScanCommand, commands } from "../command-info"
import { local, number, localized, t } from "../interactive/i18n"
import { cmd } from "./cmd"
import type * as prompts from "@clack/prompts"
import { UI } from "../ui"
import { CliInputError } from "../error"
import path from "path"
import os from "os"
import fs from "node:fs/promises"
import z from "zod"
import type { Config } from "../../config/config"
import type { Hooks } from "@opencorvus-ai/plugin"
import { entries } from "@/util/object"
import { findDuplicateJsonObjectKey } from "@/server/json-duplicate-key"

type PluginAuth = NonNullable<Hooks["auth"]>
type AuthPromptRuntime = Pick<typeof prompts, "select" | "text" | "password" | "isCancel" | "log" | "spinner" | "outro">

/**
 * Handle plugin-based authentication flow.
 * Returns true if auth was handled, false if it should fall through to default handling.
 */
export async function handlePluginAuth(
  plugin: { auth: PluginAuth },
  provider: string,
  runtime?: AuthPromptRuntime,
): Promise<boolean> {
  const { ProviderAuth } = await import("@/provider/auth")
  const promptRuntime = runtime ?? (await import("@clack/prompts"))
  let index = 0
  if (plugin.auth.methods.length > 1) {
    const method = await promptRuntime.select({
      message: t("loginMethod"),
      options: [
        ...plugin.auth.methods.map((x, index) => ({
          label: x.label,
          value: index.toString(),
        })),
      ],
    })
    if (promptRuntime.isCancel(method)) throw new UI.CancelledError()
    const parsedIndex = Number.parseInt(method, 10)
    if (!Number.isInteger(parsedIndex) || parsedIndex < 0 || parsedIndex >= plugin.auth.methods.length) {
      throw new Error(local("Invalid login method ", "登录方式无效 ") + String(method))
    }
    index = parsedIndex
  }
  const method = plugin.auth.methods[index]

  // Handle prompts for all auth types
  await Bun.sleep(10)
  const inputs: Record<string, string> = {}
  if (method.prompts) {
    for (const prompt of method.prompts) {
      if (prompt.when && !ProviderAuth.matchesWhen(prompt.when, inputs)) {
        continue
      }
      if (prompt.type === "select") {
        const value = await promptRuntime.select({
          message: prompt.message,
          options: prompt.options,
        })
        if (promptRuntime.isCancel(value)) throw new UI.CancelledError()
        inputs[prompt.key] = value
      } else {
        const value = await promptRuntime.text({
          message: prompt.message,
          placeholder: prompt.placeholder,
          validate: prompt.validate ? (v) => prompt.validate!(v ?? "") : undefined,
        })
        if (promptRuntime.isCancel(value)) throw new UI.CancelledError()
        inputs[prompt.key] = value
      }
    }
  }

  if (method.type === "oauth") {
    const authorization = await ProviderAuth.authorize({ providerID: provider, method: index, inputs })
    if (!authorization)
      throw new Error(
        local(
          `Provider ${provider} method ${index} did not open an OAuth authorization`,
          `${provider} 的第 ${index + 1} 种登录方式未启动 OAuth 授权`,
        ),
      )

    if (authorization.notice) {
      promptRuntime.log.warn(authorization.notice)
    }

    if (authorization.url) {
      promptRuntime.log.info(t("open", { url: authorization.url }))
    }

    if (authorization.method === "auto") {
      if (authorization.instructions) {
        promptRuntime.log.info(authorization.instructions)
      }
      const spinner = promptRuntime.spinner()
      spinner.start(t("authorize"))
      try {
        await ProviderAuth.callback({
          providerID: provider,
          method: index,
          flowID: authorization.flowID,
        })
      } catch (error) {
        spinner.stop(t("failedAuth"), 1)
        throw error
      }
      spinner.stop(t("loginSuccess"))
    }

    if (authorization.method === "code") {
      const code = await promptRuntime.text({
        message: t("authCode"),
        validate: (x) => (x && x.length > 0 ? undefined : t("required")),
      })
      if (promptRuntime.isCancel(code)) {
        await ProviderAuth.cancel({ providerID: provider, method: index, flowID: authorization.flowID })
        throw new UI.CancelledError()
      }
      await ProviderAuth.callback({
        providerID: provider,
        method: index,
        code,
        flowID: authorization.flowID,
      })
      promptRuntime.log.success(t("loginSuccess"))
    }

    promptRuntime.outro(t("done"))
    return true
  }

  if (method.type === "external") {
    await ProviderAuth.execute({ providerID: provider, method: index, inputs })
    promptRuntime.log.success(t("loginSuccess"))
    promptRuntime.outro(t("done"))
    return true
  }

  if (method.type === "api") {
    const key = await promptRuntime.password({
      message: t("apiKey"),
      validate: (x) => (x && x.length > 0 ? undefined : t("required")),
    })
    if (promptRuntime.isCancel(key)) throw new UI.CancelledError()
    await ProviderAuth.execute({ providerID: provider, method: index, inputs: { ...inputs, key } })
    promptRuntime.log.success(t("loginSuccess"))
    promptRuntime.outro(t("done"))
    return true
  }

  return false
}

/**
 * Build a deduplicated list of plugin-registered auth providers that are not
 * already present in models.dev, respecting enabled/disabled provider lists.
 * Pure function with no side effects; safe to test without mocking.
 */
function resolvePluginProviders(input: {
  hooks: Hooks[]
  existingProviders: Record<string, unknown>
  disabled: Set<string>
  enabled?: Set<string>
  providerNames: Record<string, string | undefined>
}): Array<{ id: string; name: string }> {
  const seen = new Set<string>()
  const result: Array<{ id: string; name: string }> = []

  for (const hook of input.hooks) {
    if (!hook.auth) continue
    const id = hook.auth.provider
    if (seen.has(id)) continue
    seen.add(id)
    if (Object.hasOwn(input.existingProviders, id)) continue
    if (input.disabled.has(id)) continue
    if (input.enabled && !input.enabled.has(id)) continue
    result.push({
      id,
      name: input.providerNames[id] ?? id,
    })
  }

  return result
}

export const AuthCommand = cmd({
  ...commands.auth,
  builder: (yargs) =>
    yargs
      .command(AuthLoginCommand)
      .command(AuthLogoutCommand)
      .command(AuthListCommand)
      .command(AuthScanCommand)
      .command(AuthExportCommand)
      .command(AuthImportCommand)
      .demandCommand(),
  async handler() {},
})

const AuthListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list providers", "列出服务商"),
  async handler() {
    const { Auth } = await import("../../auth")
    const prompts = await import("@clack/prompts")
    const { ModelsDev } = await import("../../provider/models")
    const { Global } = await import("../../global")
    UI.empty()
    const authPath = path.join(Global.Path.data, "auth.json")
    const homedir = os.homedir()
    const displayPath = authPath.startsWith(homedir) ? authPath.replace(homedir, "~") : authPath
    prompts.intro(local("Credentials ", "凭据 ") + displayPath)
    const snapshot = await Auth.snapshotWithIssues()
    const results = Object.entries(snapshot.credentials)
    const database = await ModelsDev.get()

    for (const [providerID, result] of results) {
      const name = database[providerID]?.name || providerID
      prompts.log.info(
        name +
          " · " +
          {
            oauth: "OAuth",
            api: local("API key", "接口密钥"),
            external: local("External", "外部认证"),
            wellknown: local("Discovery", "自动发现"),
          }[result.type],
      )
    }

    for (const issue of snapshot.issues) {
      const label = issue.providerID ? `${issue.providerID}: ${issue.message}` : issue.message
      prompts.log.warn(label)
    }

    const issueSummary =
      snapshot.issues.length > 0
        ? local(` (${snapshot.issues.length} issue${snapshot.issues.length === 1 ? "" : "s"})`, `（${number(snapshot.issues.length)} 个问题）`)
        : ""
    prompts.outro(
      number(results.length) +
        local(results.length === 1 ? " credential" : " credentials", " 条凭据") +
        issueSummary,
    )

    // Environment variables section
    const activeEnvVars: Array<{ provider: string; envVar: string }> = []

    for (const [providerID, provider] of Object.entries(database)) {
      for (const envVar of provider.env) {
        if (process.env[envVar]) {
          activeEnvVars.push({
            provider: provider.name || providerID,
            envVar,
          })
        }
      }
    }

    if (activeEnvVars.length > 0) {
      UI.empty()
      prompts.intro(local("Environment", "环境变量"))

      for (const { provider, envVar } of activeEnvVars) {
        prompts.log.info(`${provider} ${UI.Style.TEXT_DIM}${envVar}`)
      }

      prompts.outro(number(activeEnvVars.length) + local(" environment variables", " 个环境变量"))
    }
  },
})

const AuthLoginCommand = cmd({
  command: "login [target]",
  describe: local("log in to a provider or well-known auth URL", "登录服务商或已知认证地址"),
  builder: (yargs) =>
    yargs.positional("target", {
      describe: local("provider ID or https:// well-known auth URL", "服务商标识或 https:// 认证地址"),
      type: "string",
    }),
  async handler(args) {
    const { Auth } = await import("../../auth")
    const { fetchWellKnownManifest } = await import("../../auth/wellknown")
    const prompts = await import("@clack/prompts")
    const { ModelsDev } = await import("../../provider/models")
    const { map, pipe, sortBy, values } = await import("remeda")
    const { Config } = await import("../../config/config")
    const { Plugin } = await import("../../plugin")
    const { Instance } = await import("../../project/instance")
    await Instance.provide({
      directory: Instance.current()?.directory ?? process.cwd(),
      persistRegistration: false,
      async fn() {
        UI.empty()
        prompts.intro(t("credentials"))
        const rawTarget = args.target?.trim()
        if (rawTarget && /^https?:\/\//i.test(rawTarget)) {
          const { origin, manifest } = await fetchWellKnownManifest(rawTarget)
          if (!manifest.auth) {
            throw new Error(local(`No authentication method found at ${origin}`, `未在 ${origin} 找到认证方式`))
          }
          prompts.log.info(`Running \`${manifest.auth.command.join(" ")}\``)
          const proc = Bun.spawn(manifest.auth.command, {
            stdin: "inherit",
            stdout: "pipe",
            stderr: "inherit",
          })
          const exitCode = await proc.exited
          if (exitCode !== 0) {
            throw new Error(local(`Well-known auth command exited with code ${exitCode}`, `认证命令退出码 ${exitCode}`))
          }
          const token = (await new Response(proc.stdout).text()).trim()
          if (!token) {
            throw new Error(local("Well-known auth command returned an empty token", "认证命令返回了空令牌"))
          }
          await Auth.set(origin, {
            type: "wellknown",
            key: manifest.auth.env,
            token,
          })
          prompts.log.success(local("Logged into ", "已登录 ") + origin)
          prompts.outro(t("done"))
          return
        }
        const config = await Config.get()

        const disabled = new Set(config.disabled_providers ?? [])
        const enabled = config.enabled_providers ? new Set<string>(config.enabled_providers) : undefined

        const providers = await ModelsDev.get().then((x) => {
          const filtered: Record<string, (typeof x)[string]> = {}
          for (const [key, value] of Object.entries(x)) {
            if ((enabled ? enabled.has(key) : true) && !disabled.has(key)) {
              filtered[key] = value
            }
          }
          return filtered
        })

        const priority: Record<string, number> = {
          opencorvus: 0,
          anthropic: 1,
          openai: 2,
          google: 3,
          openrouter: 4,
          vercel: 5,
        }
        const pluginProviders = resolvePluginProviders({
          hooks: await Plugin.list(),
          existingProviders: providers,
          disabled,
          enabled,
          providerNames: Object.fromEntries(
            entries((config.provider ?? {}) as NonNullable<Config.Info["provider"]>).map(([id, provider]) => [
              id,
              provider.name,
            ]),
          ) as Record<string, string | undefined>,
        })
        let provider =
          rawTarget ||
          (await prompts.autocomplete({
            message: t("provider"),
            maxItems: 8,
            options: [
              ...pipe(
                providers,
                values(),
                sortBy(
                  (x) => priority[x.id] ?? 99,
                  (x) => x.name ?? x.id,
                ),
                map((x) => ({
                  label: x.name,
                  value: x.id,
                  hint: {
                    opencorvus: localized("recommended"),
                    anthropic: localized("Claude Max or API key"),
                    openai: localized("ChatGPT sign-in or API key"),
                    google: localized("Google AI Ultra or Gemini API key"),
                    "amazon-bedrock": localized("AWS profile or Bedrock API key"),
                    "google-vertex": localized("Google Cloud ADC or Vertex API key"),
                    azure: localized("Microsoft Entra ID (Azure CLI) or API key"),
                  }[x.id],
                })),
              ),
              ...pluginProviders.map((x) => ({
                label: x.name,
                value: x.id,
                hint: localized("plugin"),
              })),
              {
                value: "other",
                label: t("other"),
              },
            ],
          }))

        if (prompts.isCancel(provider)) throw new UI.CancelledError()

        const plugin = await Plugin.list().then((x) => x.findLast((x) => x.auth?.provider === provider))
        if (plugin && plugin.auth) {
          const handled = await handlePluginAuth({ auth: plugin.auth }, provider)
          if (handled) return
        }

        if (provider === "other") {
          provider = await prompts.text({
            message: t("providerID"),
            validate: (x) =>
              x && x.match(/^[0-9a-z-]+$/)
                ? undefined
                : local("a-z, 0-9 and hyphens only", "仅允许小写英文字母、数字和连字符"),
          })
          if (prompts.isCancel(provider)) throw new UI.CancelledError()
          provider = provider.replace(/^@ai-sdk\//, "")
          if (prompts.isCancel(provider)) throw new UI.CancelledError()

          // Check if a plugin provides auth for this custom provider
          const customPlugin = await Plugin.list().then((x) => x.findLast((x) => x.auth?.provider === provider))
          if (customPlugin && customPlugin.auth) {
            const handled = await handlePluginAuth({ auth: customPlugin.auth }, provider)
            if (handled) return
          }

          prompts.log.warn(
            local(
              "Credential saved separately. Configure this provider in opencorvus.jsonc.",
              "请在 opencorvus.jsonc 中配置此服务商。此处仅保存凭据。",
            ) +
              " · " +
              provider,
          )
        }

        if (provider === "amazon-bedrock") {
          prompts.log.info(
            local(
              "Amazon Bedrock authentication priority:\n" +
                "  1. Bearer token (AWS_BEARER_TOKEN_BEDROCK or /connect)\n" +
                "  2. AWS credential chain (profile, access keys, IAM roles, EKS IRSA)\n\n" +
                "Configure via opencorvus.jsonc options (profile, region, endpoint) or\n" +
                "AWS environment variables (AWS_PROFILE, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_WEB_IDENTITY_TOKEN_FILE).",
              "Amazon Bedrock 优先使用 AWS_BEARER_TOKEN_BEDROCK 或 /connect 的令牌，其次是 AWS 凭据链。可在 opencorvus.jsonc 或 AWS 环境变量中配置身份、区域和端点。",
            ),
          )
        }

        if (provider === "opencorvus") {
          prompts.log.info(
            local("Create an api key at https://opencorvus.ai/auth", "在 https://opencorvus.ai/auth 创建接口密钥"),
          )
        }

        if (provider === "vercel") {
          prompts.log.info(
            local(
              "You can create an api key at https://vercel.link/ai-gateway-token",
              "在 https://vercel.link/ai-gateway-token 创建接口密钥",
            ),
          )
        }

        if (["cloudflare", "cloudflare-ai-gateway"].includes(provider)) {
          prompts.log.info(
            local(
              "Cloudflare AI Gateway can be configured with CLOUDFLARE_GATEWAY_ID, CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN environment variables. Read more: https://opencorvus.ai/docs/providers/#cloudflare-ai-gateway",
              "可使用 CLOUDFLARE_GATEWAY_ID、CLOUDFLARE_ACCOUNT_ID 和 CLOUDFLARE_API_TOKEN 配置 Cloudflare AI Gateway。详见 https://opencorvus.ai/docs/providers/#cloudflare-ai-gateway",
            ),
          )
        }

        const key = await prompts.password({
          message: t("apiKey"),
          validate: (x) => (x && x.length > 0 ? undefined : t("required")),
        })
        if (prompts.isCancel(key)) throw new UI.CancelledError()
        await Auth.set(provider, {
          type: "api",
          key,
        })

        prompts.outro(t("done"))
      },
    })
  },
})

const AuthLogoutCommand = cmd({
  command: "logout",
  describe: local("log out from a configured provider", "退出已配置的服务商"),
  async handler() {
    const { Auth } = await import("../../auth")
    const prompts = await import("@clack/prompts")
    const { ModelsDev } = await import("../../provider/models")
    const { ProviderAuth } = await import("@/provider/auth")
    UI.empty()
    const credentials = await Auth.all().then((x) => Object.entries(x))
    prompts.intro(local("Remove credential", "移除凭据"))
    if (credentials.length === 0) {
      process.exitCode = ExitCode.FAILURE
      prompts.log.error(local("No credentials found", "未找到凭据，可使用 opencorvus auth login 添加。"))
      return
    }
    const database = await ModelsDev.get()
    const providerID = await prompts.select({
      message: local("Select provider", "选择服务商"),
      options: credentials.map(([key, value]) => ({
        label: (database[key]?.name || key) + UI.Style.TEXT_DIM + " (" + value.type + ")",
        value: key,
      })),
    })
    if (prompts.isCancel(providerID)) throw new UI.CancelledError()
    await ProviderAuth.disconnect(providerID)
    prompts.outro(local("Logout successful", "已退出登录"))
  },
})

const AuthExportCommand = cmd({
  command: "export [provider]",
  describe: local("export stored credentials as JSON", "以 JSON 导出已保存的凭据"),
  builder: (yargs) =>
    yargs.positional("provider", {
      describe: local("optional provider ID to export", "可选的服务商标识"),
      type: "string",
    }),
  async handler(args) {
    if (args.provider !== undefined && !args.provider.trim()) {
      throw new CliInputError({
        message: "Provider ID must not be empty or whitespace-only when explicitly specified",
      })
    }
    const { Auth } = await import("../../auth")
    const all = await Auth.all()
    const target = args.provider?.trim()
    const exported = target !== undefined ? (Object.hasOwn(all, target) ? { [target]: all[target] } : {}) : all
    if (process.stdout.isTTY) {
      process.stderr.write(
        "Warning: the output contains secrets; redirect it to a file or pipe it to `opencorvus auth import`\n",
      )
    }
    process.stdout.write(JSON.stringify(exported, null, 2) + "\n")
  },
})

/**
 * Parse and validate an `auth import` JSON payload without echoing secret values in error diagnostics.
 */
export async function parseAuthImportPayload(raw: string) {
  const { Auth } = await import("../../auth")
  const duplicateKey = findDuplicateJsonObjectKey(raw)
  if (duplicateKey !== undefined) {
    throw new CliInputError({
      message: local(
        `Invalid credentials JSON: duplicate object key ${JSON.stringify(duplicateKey)}`,
        `凭据 JSON 无效：存在重复对象键 ${JSON.stringify(duplicateKey)}`,
      ),
    })
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch (error) {
    throw new CliInputError(
      {
        message: local(
          `Invalid credentials JSON: ${error instanceof Error ? error.message : String(error)}`,
          `凭据 JSON 无效：${error instanceof Error ? error.message : String(error)}`,
        ),
      },
      { cause: error },
    )
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new CliInputError({
      message: local(
        "Invalid credentials payload: expected a JSON object mapping provider IDs to credentials",
        "凭据载荷无效：需要以服务商标识为键的 JSON 对象",
      ),
    })
  }
  const parsed = z.record(Auth.ProviderKeySchema, Auth.Info).safeParse(decoded)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const fieldPath = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""
    throw new CliInputError(
      {
        message: local(
          `Invalid credentials payload: ${fieldPath}${issue?.message ?? "invalid credential entry"}`,
          `凭据载荷无效：${fieldPath}${issue?.message ?? "凭据项无效"}`,
        ),
      },
      { cause: parsed.error },
    )
  }
  return parsed.data
}

const AuthImportCommand = cmd({
  command: "import [file]",
  describe: local("import stored credentials from a JSON file or stdin", "从 JSON 文件或标准输入导入凭据"),
  builder: (yargs) =>
    yargs.positional("file", {
      describe: local(
        "JSON file containing exported credentials (reads stdin when omitted)",
        "凭据文件（省略时读取标准输入）",
      ),
      type: "string",
    }),
  async handler(args) {
    const { Auth } = await import("../../auth")
    const { decodeUtf8Text } = await import("@opencorvus-ai/util/text-decoding")
    const prompts = await import("@clack/prompts")
    let bytes: Uint8Array
    if (args.file) {
      try {
        bytes = await fs.readFile(args.file)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new CliInputError(
          {
            message: local(
              `Failed to read credentials file ${args.file}: ${detail}`,
              `读取凭据文件 ${args.file} 失败：${detail}`,
            ),
          },
          { cause: error },
        )
      }
    } else {
      bytes = new Uint8Array(await new Response(Bun.stdin.stream()).arrayBuffer())
    }
    let raw: string
    try {
      raw = decodeUtf8Text(bytes)
    } catch (error) {
      throw new CliInputError(
        {
          message: args.file
            ? local(
                `Invalid credentials file ${args.file}: input is not valid UTF-8 text`,
                `凭据文件 ${args.file} 无效：输入不是有效的 UTF-8 文本`,
              )
            : local(
                "Invalid credentials stdin: input is not valid UTF-8 text",
                "标准输入凭据无效：输入不是有效的 UTF-8 文本",
              ),
        },
        { cause: error },
      )
    }
    const parsed = await parseAuthImportPayload(raw)
    const importedCount = await Auth.setMany(parsed)
    prompts.log.success(local("Imported credentials · ", "已导入凭据 · ") + number(importedCount))
  },
})

const AuthScanCommand = cmd({
  command: authScanCommand.command,
  aliases: [...authScanCommand.aliases],
  describe: local(
    "scan local environment for API keys, authenticated CLIs, and local models",
    "扫描本地接口密钥、已认证的命令行工具和本地模型",
  ),
  builder: (yargs) =>
    yargs.option("json", {
      describe: local("output discovery report as JSON", "输出 JSON 发现报告"),
      type: "boolean",
      default: false,
    }),
  async handler(args) {
    const { Auth } = await import("../../auth")
    const prompts = await import("@clack/prompts")
    const { Plugin } = await import("../../plugin")
    const { Instance } = await import("../../project/instance")
    const { ProviderDiscovery } = await import("@/provider/discovery")
    await Instance.provide({
      directory: process.cwd(),
      persistRegistration: false,
      async fn() {
        const report = await ProviderDiscovery.scan({ scope: "project", refresh: true })
        if (args.json) {
          process.stdout.write(JSON.stringify(report, null, 2) + "\n")
          return
        }

        UI.empty()
        prompts.intro(local("Local Provider & Model Discovery", "发现本地服务商与模型"))

        const readyItems = report.items.filter((item) => item.status === "ready")
        const activatableItems = report.items.filter((item) => item.status === "activatable")
        const authItems = report.items.filter((item) => item.status === "auth_required")
        const inactiveItems = report.items.filter((item) => item.status === "installed_inactive")

        for (const item of readyItems) {
          const modelSummary =
            item.action.kind === "use_model"
              ? number(item.action.modelCount) +
                local(" models ready · default ", " 个模型就绪 · 默认 ") +
                item.action.defaultModelID
              : local("ready", "就绪")
          const via = item.envVarName ?? item.sourceName
          prompts.log.success(`${item.providerName} ${UI.Style.TEXT_DIM}${modelSummary} · ${via}`)
        }

        for (const item of activatableItems) {
          const via = [item.sourceName, item.envVarName, item.detail].filter(Boolean).join(" · ")
          prompts.log.info(item.providerName + local(" · ready to connect · ", " · 可连接 · ") + via)
        }

        for (const item of authItems) {
          const label = item.action.kind === "provider_auth" ? item.action.methodLabel : local("authenticate", "认证")
          prompts.log.warn(`${item.providerName} ${UI.Style.TEXT_DIM}${item.sourceName} · ${label}`)
        }

        for (const item of inactiveItems) {
          prompts.log.message(
            item.providerName + local(" · installed · ", " · 已安装 · ") + (item.detail ?? item.sourceName),
          )
        }

        if (report.items.length === 0) {
          prompts.outro(
            local(
              "No local credentials, AI CLIs, or local model servers detected",
              "未发现本地凭据、人工智能命令行工具或模型服务",
            ),
          )
          return
        }

        const actionable = [...activatableItems, ...authItems]
        if (!process.stdin.isTTY || !process.stdout.isTTY || actionable.length === 0) {
          prompts.outro(
            number(readyItems.length) +
              local(" ready · ", " 就绪 · ") +
              number(activatableItems.length) +
              local(" available · ", " 可连接 · ") +
              number(authItems.length) +
              local(" need authentication", " 待认证"),
          )
          return
        }

        const selection = await prompts.select({
          message: local("Connect or authenticate a discovered provider now?", "现在连接或认证发现的服务商吗？"),
          options: [
            ...actionable.map((item) => ({
              value: item.id,
              label:
                item.status === "activatable"
                  ? local("Connect ", "连接 ") + item.providerName + " · " + item.sourceName
                  : local("Authenticate ", "认证 ") + item.providerName + " · " + item.sourceName,
              hint:
                item.action.kind === "activate" && item.action.modelCount
                  ? number(item.action.modelCount) + local(" models", " 个模型")
                  : item.action.kind === "provider_auth"
                    ? item.action.methodLabel
                    : undefined,
            })),
            {
              value: "__skip__",
              label: local("Skip for now", "暂时跳过"),
            },
          ],
        })

        if (prompts.isCancel(selection) || selection === "__skip__") {
          prompts.outro(
            number(readyItems.length) +
              local(" ready · ", " 就绪 · ") +
              number(activatableItems.length) +
              local(" available · ", " 可连接 · ") +
              number(authItems.length) +
              local(" need authentication", " 待认证"),
          )
          return
        }

        const chosen = actionable.find((item) => item.id === selection)
        if (!chosen) {
          prompts.outro(local("Done", "完成"))
          return
        }

        if (chosen.action.kind === "activate") {
          const result = await ProviderDiscovery.activate({
            targetID: chosen.action.targetID,
            expectedFingerprint: chosen.fingerprint,
            scope: "project",
          })
          if (result.connected) {
            prompts.log.success(
              [
                local("Connected", "已连接"),
                result.providerName,
                number(result.modelCount) + local(" models ready", " 个模型就绪"),
                result.defaultModelID,
              ]
                .filter(Boolean)
                .join(" · "),
            )
          } else {
            prompts.log.warn(t("missing", { id: result.providerName }))
          }
          prompts.outro(local("Done", "完成"))
          return
        }

        const plugin = await Plugin.list().then((hooks) =>
          hooks.findLast((hook) => hook.auth?.provider === chosen.providerID),
        )
        if (plugin?.auth) {
          const handled = await handlePluginAuth({ auth: plugin.auth }, chosen.providerID)
          if (handled) return
        }

        const key = await prompts.password({
          message: t("apiKey") + " · " + chosen.providerName,
          validate: (x) => (x && x.trim().length > 0 ? undefined : local("Required", "必填")),
        })
        if (prompts.isCancel(key)) throw new UI.CancelledError()
        await Auth.set(chosen.providerID, { type: "api", key: key.trim() })
        prompts.log.success(local("Connected ", "已连接 ") + chosen.providerName)
        prompts.outro(local("Done", "完成"))
      },
    })
  },
})
