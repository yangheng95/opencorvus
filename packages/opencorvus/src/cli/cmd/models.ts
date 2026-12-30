import { commands } from "../command-info"
import { targetOptions } from "../run-options"
import { resolveTextOrJsonOutputFormat } from "../run-error"
import { local } from "../interactive/i18n"
import type { Argv } from "yargs"
import path from "node:path"
import { ExitCode } from "../exit"
import { CliInputError, CliValidationTypeError } from "../error"
import { coerceOptionalSingleChoice } from "./attach-options"
import { cmd } from "./cmd"
import { UI } from "../ui"
import { EOL } from "os"

export const ModelsCommand = cmd({
  ...commands.models,
  builder: (yargs: Argv) => {
    return yargs
      .positional("provider", {
        describe: local("provider ID to filter models by", "按服务商标识筛选模型"),
        type: "string",
        array: false,
      })
      .option("verbose", {
        describe: local("use more verbose model output (includes metadata like costs)", "输出更详细的模型元数据"),
        type: "boolean",
      })
      .option("refresh", {
        describe: local("refresh the provider registry cache", "刷新服务商模型目录缓存"),
        type: "boolean",
      })
      .option("format", {
        describe: local("output format (text or json)", "输出格式（text 或 json）"),
        type: "string",
        choices: ["text", "json"] as const,
        requiresArg: true,
        coerce: coerceOptionalSingleChoice(["text", "json"] as const, "--format"),
      })
      .option("json", {
        describe: local("output available models as JSON", "以 JSON 格式输出可用模型"),
        type: "boolean",
      })
      .option("dir", targetOptions.dir)
  },
  handler: async (args) => {
    const outputFormat = resolveTextOrJsonOutputFormat({ format: args.format, json: args.json })
    const asJson = outputFormat === "json"
    const fail = (message: string): void => {
      if (asJson) throw new CliInputError({ message })
      process.exitCode = ExitCode.FAILURE
      UI.error(message)
    }
    const { Config } = await import("../../config/config")
    const { Instance } = await import("../../project/instance")
    const { Provider } = await import("../../provider/provider")
    const rawDir: unknown = args.dir
    if (Array.isArray(rawDir)) {
      throw new CliValidationTypeError(local("--dir may only be specified once", "--dir 只能指定一次"))
    }
    const resolvedDir = typeof rawDir === "string" && rawDir.trim() ? path.resolve(rawDir.trim()) : process.cwd()
    await Instance.provide({
      directory: resolvedDir,
      persistRegistration: false,
      async fn() {
        let refreshed = false
        if (args.refresh) {
          const result = await Provider.refreshCatalog()
          if (!result.ok) {
            fail(`Models cache refresh failed: ${result.error}`)
            return
          }
          refreshed = true
          if (!asJson) {
            UI.println(UI.Style.TEXT_SUCCESS_BOLD + "Provider registry cache refreshed" + UI.Style.TEXT_NORMAL)
          }
        }

        const config = await Config.get()
        const { providers, database, issues } = await Provider.catalog({ config })
        const catalogIssues = issues.filter((issue) => issue.phase === "catalog.read" || issue.phase.startsWith("catalog."))
        if (catalogIssues.length > 0) {
          const summary = catalogIssues
            .map((issue) => issue.message.trim())
            .filter(Boolean)
            .join("; ")
          fail(
            local(
              `Failed to read model catalog: ${summary || "catalog is unreadable"}`,
              `读取模型目录失败：${summary || "目录不可读"}`,
            ),
          )
          return
        }
        const { publicModel } = await import("../../provider/provider-declarations")

        function collectModels(providerID: string) {
          const provider = providers[providerID]
          return Object.entries(provider.models)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([modelID, model]) => ({
              id: `${providerID}/${modelID}`,
              providerID,
              modelID,
              model: publicModel(model),
            }))
        }

        function printModels(providerID: string, verbose?: boolean) {
          for (const entry of collectModels(providerID)) {
            process.stdout.write(entry.id)
            process.stdout.write(EOL)
            if (verbose) {
              process.stdout.write(JSON.stringify(entry.model, null, 2))
              process.stdout.write(EOL)
            }
          }
        }

        if (args.provider) {
          const provider = providers[args.provider]
          if (!provider) {
            const disabled = new Set(config.disabled_providers ?? [])
            const enabled = config.enabled_providers ? new Set(config.enabled_providers) : undefined
            const known = database[args.provider]
            if (disabled.has(args.provider) || (known && enabled && !enabled.has(args.provider))) {
              fail(local(`Provider is disabled: ${args.provider}`, `服务商已禁用：${args.provider}`))
              return
            }
            if (known) {
              const count = Object.keys(known.models).length
              fail(
                local(
                  `Provider is not connected: ${args.provider} (${count} catalog ${count === 1 ? "model" : "models"} available; configure credentials or run \`opencorvus auth login\` to connect)`,
                  `服务商未连接：${args.provider}（目录中有 ${count} 个可用模型；请配置凭据或运行 \`opencorvus auth login\` 进行连接）`,
                ),
              )
              return
            }
            fail(local(`Provider not found: ${args.provider}`, `未找到服务商：${args.provider}`))
            return
          }

          if (asJson) {
            process.stdout.write(
              JSON.stringify(
                {
                  provider: args.provider,
                  ...(refreshed ? { refreshed: true } : {}),
                  models: collectModels(args.provider),
                },
                null,
                2,
              ) + EOL,
            )
            return
          }

          printModels(args.provider, args.verbose)
          return
        }

        const providerIDs = Object.keys(providers).sort((a, b) => {
          const aIsOpenCorvus = a.startsWith("opencorvus")
          const bIsOpenCorvus = b.startsWith("opencorvus")
          if (aIsOpenCorvus && !bIsOpenCorvus) return -1
          if (!aIsOpenCorvus && bIsOpenCorvus) return 1
          return a.localeCompare(b)
        })

        if (asJson) {
          process.stdout.write(
            JSON.stringify(
              {
                ...(refreshed ? { refreshed: true } : {}),
                models: providerIDs.flatMap((providerID) => collectModels(providerID)),
              },
              null,
              2,
            ) + EOL,
          )
          return
        }

        for (const providerID of providerIDs) {
          printModels(providerID, args.verbose)
        }
      },
    })
  },
})
