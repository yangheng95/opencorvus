import { commands } from "../command-info"
import { localized, t } from "../interactive/i18n"
import { cmd } from "./cmd"
import type * as prompts from "@clack/prompts"
import { UI } from "../ui"
import path from "path"
import os from "os"
import fs from "node:fs/promises"
import z from "zod"
import type { Config } from "../../config/config"
import type { Hooks } from "@opencorvus-ai/plugin"
import { entries } from "@/util/object"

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
      throw new Error(`Invalid login method selection: ${method}`)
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
    if (!authorization) throw new Error(`Provider ${provider} method ${index} did not open an OAuth authorization`)

    if (authorization.notice) {
      promptRuntime.log.warn(authorization.notice)
    }

    if (authorization.url) {
      promptRuntime.log.info(t("open",{url:authorization.url}))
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
export function resolvePluginProviders(input: {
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

export const AuthListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: "list providers",
  async handler() {
    const { Auth } = await import("../../auth")
    const prompts = await import("@clack/prompts")
    const { ModelsDev } = await import("../../provider/models")
    const { Global } = await import("../../global")
    UI.empty()
    const authPath = path.join(Global.Path.data, "auth.json")
    const homedir = os.homedir()
    const displayPath = authPath.startsWith(homedir) ? authPath.replace(homedir, "~") : authPath
    prompts.intro(`Credentials ${UI.Style.TEXT_DIM}${displayPath}`)
    const results = Object.entries(await Auth.all())
    const database = await ModelsDev.get()

    for (const [providerID, result] of results) {
      const name = database[providerID]?.name || providerID
      prompts.log.info(`${name} ${UI.Style.TEXT_DIM}${result.type}`)
    }

    prompts.outro(`${results.length} credentials`)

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
      prompts.intro("Environment")

      for (const { provider, envVar } of activeEnvVars) {
        prompts.log.info(`${provider} ${UI.Style.TEXT_DIM}${envVar}`)
      }

      prompts.outro(`${activeEnvVars.length} environment variable` + (activeEnvVars.length === 1 ? "" : "s"))
    }
  },
})

export const AuthLoginCommand = cmd({
  command: "login [target]",
  describe: "log in to a provider or well-known auth URL",
  builder: (yargs) =>
    yargs.positional("target", {
      describe: "provider ID or https:// well-known auth URL",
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
      async fn() {
        UI.empty()
        prompts.intro(t("credentials"))
        const rawTarget = args.target?.trim()
        if (rawTarget && /^https?:\/\//i.test(rawTarget)) {
          const { origin, manifest } = await fetchWellKnownManifest(rawTarget)
          if (!manifest.auth) {
            throw new Error(`No authentication method found at ${origin}`)
          }
          prompts.log.info(`Running \`${manifest.auth.command.join(" ")}\``)
          const proc = Bun.spawn(manifest.auth.command, {
            stdin: "inherit",
            stdout: "pipe",
            stderr: "inherit",
          })
          const exitCode = await proc.exited
          if (exitCode !== 0) {
            throw new Error(`Well-known auth command exited with code ${exitCode}`)
          }
          const token = (await new Response(proc.stdout).text()).trim()
          if (!token) {
            throw new Error("Well-known auth command returned an empty token")
          }
          await Auth.set(origin, {
            type: "wellknown",
            key: manifest.auth.env,
            token,
          })
          prompts.log.success("Logged into " + origin)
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
            validate: (x) => (x && x.match(/^[0-9a-z-]+$/) ? undefined : "a-z, 0-9 and hyphens only"),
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
            `This only stores a credential for ${provider} - you will need configure it in opencorvus.jsonc, check the docs for examples.`,
          )
        }

        if (provider === "amazon-bedrock") {
          prompts.log.info(
            "Amazon Bedrock authentication priority:\n" +
              "  1. Bearer token (AWS_BEARER_TOKEN_BEDROCK or /connect)\n" +
              "  2. AWS credential chain (profile, access keys, IAM roles, EKS IRSA)\n\n" +
              "Configure via opencorvus.jsonc options (profile, region, endpoint) or\n" +
              "AWS environment variables (AWS_PROFILE, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_WEB_IDENTITY_TOKEN_FILE).",
          )
        }

        if (provider === "opencorvus") {
          prompts.log.info("Create an api key at https://opencorvus.ai/auth")
        }

        if (provider === "vercel") {
          prompts.log.info("You can create an api key at https://vercel.link/ai-gateway-token")
        }

        if (["cloudflare", "cloudflare-ai-gateway"].includes(provider)) {
          prompts.log.info(
            "Cloudflare AI Gateway can be configured with CLOUDFLARE_GATEWAY_ID, CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN environment variables. Read more: https://opencorvus.ai/docs/providers/#cloudflare-ai-gateway",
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

export const AuthLogoutCommand = cmd({
  command: "logout",
  describe: "log out from a configured provider",
  async handler() {
    const { Auth } = await import("../../auth")
    const prompts = await import("@clack/prompts")
    const { ModelsDev } = await import("../../provider/models")
    const { ProviderAuth } = await import("@/provider/auth")
    UI.empty()
    const credentials = await Auth.all().then((x) => Object.entries(x))
    prompts.intro("Remove credential")
    if (credentials.length === 0) {
      prompts.log.error("No credentials found")
      return
    }
    const database = await ModelsDev.get()
    const providerID = await prompts.select({
      message: "Select provider",
      options: credentials.map(([key, value]) => ({
        label: (database[key]?.name || key) + UI.Style.TEXT_DIM + " (" + value.type + ")",
        value: key,
      })),
    })
    if (prompts.isCancel(providerID)) throw new UI.CancelledError()
    await ProviderAuth.revoke(providerID)
    await Auth.remove(providerID)
    prompts.outro("Logout successful")
  },
})

export const AuthExportCommand = cmd({
  command: "export [provider]",
  describe: "export stored credentials as JSON",
  builder: (yargs) =>
    yargs.positional("provider", {
      describe: "optional provider ID to export",
      type: "string",
    }),
  async handler(args) {
    const { Auth } = await import("../../auth")
    const all = await Auth.all()
    const target = args.provider?.trim()
    const exported = target
      ? Object.hasOwn(all, target)
        ? { [target]: all[target] }
        : {}
      : all
    if (process.stdout.isTTY) {
      process.stderr.write(
        "Warning: the output contains secrets; redirect it to a file or pipe it to `opencorvus auth import`\n",
      )
    }
    process.stdout.write(JSON.stringify(exported, null, 2) + "\n")
  },
})

export const AuthImportCommand = cmd({
  command: "import [file]",
  describe: "import stored credentials from a JSON file or stdin",
  builder: (yargs) =>
    yargs.positional("file", {
      describe: "JSON file containing exported credentials (reads stdin when omitted)",
      type: "string",
    }),
  async handler(args) {
    const { Auth } = await import("../../auth")
    const prompts = await import("@clack/prompts")
    const raw = args.file ? await fs.readFile(args.file, "utf8") : await new Response(Bun.stdin.stream()).text()
    const parsed = z.record(z.string().min(1), Auth.Info).parse(JSON.parse(raw))
    const entriesList = Object.entries(parsed)
    for (const [providerID, credential] of entriesList) {
      await Auth.set(providerID, credential)
    }
    prompts.log.success(`Imported ${entriesList.length} credential${entriesList.length === 1 ? "" : "s"}`)
  },
})

export const AuthScanCommand = cmd({
  command: "scan",
  aliases: ["discover"],
  describe: "scan local environment for API keys, authenticated CLIs, and local models",
  builder: (yargs) =>
    yargs.option("json", {
      describe: "output discovery report as JSON",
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
      async fn() {
        const report = await ProviderDiscovery.scan({ scope: "project", refresh: true })
        if (args.json) {
          process.stdout.write(JSON.stringify(report, null, 2) + "\n")
          return
        }

        UI.empty()
        prompts.intro("Local Provider & Model Discovery")

        const readyItems = report.items.filter((item) => item.status === "ready")
        const activatableItems = report.items.filter((item) => item.status === "activatable")
        const authItems = report.items.filter((item) => item.status === "auth_required")
        const inactiveItems = report.items.filter((item) => item.status === "installed_inactive")

        for (const item of readyItems) {
          const modelSummary =
            item.action.kind === "use_model"
              ? `${item.action.modelCount} models ready (default: ${item.action.defaultModelID})`
              : "ready"
          const via = item.envVarName ?? item.sourceName
          prompts.log.success(`${item.providerName} ${UI.Style.TEXT_DIM}${modelSummary} · ${via}`)
        }

        for (const item of activatableItems) {
          const via = [item.sourceName, item.envVarName, item.detail].filter(Boolean).join(" · ")
          prompts.log.info(`${item.providerName} ${UI.Style.TEXT_DIM}ready to connect · ${via}`)
        }

        for (const item of authItems) {
          const label = item.action.kind === "provider_auth" ? item.action.methodLabel : "authenticate"
          prompts.log.warn(`${item.providerName} ${UI.Style.TEXT_DIM}${item.sourceName} · ${label}`)
        }

        for (const item of inactiveItems) {
          prompts.log.message(
            `${item.providerName} ${UI.Style.TEXT_DIM}installed (${item.detail ?? item.sourceName})`,
          )
        }

        if (report.items.length === 0) {
          prompts.outro("No local credentials, AI CLIs, or local model servers detected")
          return
        }

        const actionable = [...activatableItems, ...authItems]
        if (!process.stdin.isTTY || !process.stdout.isTTY || actionable.length === 0) {
          prompts.outro(
            `${readyItems.length} ready, ${activatableItems.length} ready to connect, ${authItems.length} ready for auth`,
          )
          return
        }

        const selection = await prompts.select({
          message: "Connect or authenticate a discovered provider now?",
          options: [
            ...actionable.map((item) => ({
              value: item.id,
              label:
                item.status === "activatable"
                  ? `Connect ${item.providerName} (${item.sourceName}${item.envVarName ? ` · ${item.envVarName}` : ""})`
                  : `Authenticate ${item.providerName} (${item.sourceName})`,
              hint:
                item.action.kind === "activate" && item.action.modelCount
                  ? `${item.action.modelCount} models`
                  : item.action.kind === "provider_auth"
                    ? item.action.methodLabel
                    : undefined,
            })),
            {
              value: "__skip__",
              label: "Skip for now",
            },
          ],
        })

        if (prompts.isCancel(selection) || selection === "__skip__") {
          prompts.outro(
            `${readyItems.length} ready, ${activatableItems.length} ready to connect, ${authItems.length} ready for auth`,
          )
          return
        }

        const chosen = actionable.find((item) => item.id === selection)
        if (!chosen) {
          prompts.outro("Done")
          return
        }

        if (chosen.action.kind === "activate") {
          const result = await ProviderDiscovery.activate({
            targetID: chosen.action.targetID,
            scope: "project",
          })
          if (result.connected) {
            prompts.log.success(
              `Connected ${result.providerName} (${result.modelCount} models ready${result.defaultModelID ? `, default: ${result.defaultModelID}` : ""})`,
            )
          } else {
            prompts.log.warn(`Saved ${result.providerName}, but 0 runnable models were projected`)
          }
          prompts.outro("Done")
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
          message: `Enter API key for ${chosen.providerName}`,
          validate: (x) => (x && x.trim().length > 0 ? undefined : "Required"),
        })
        if (prompts.isCancel(key)) throw new UI.CancelledError()
        await Auth.set(chosen.providerID, { type: "api", key: key.trim() })
        prompts.log.success(`Connected ${chosen.providerName}`)
        prompts.outro("Done")
      },
    })
  },
})
