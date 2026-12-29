import { commands } from "../command-info"
import { targetOptions } from "../run-options"
import { local } from "../interactive/i18n"
import type { Argv } from "yargs"
import path from "node:path"
import { ExitCode } from "../exit"
import { CliValidationTypeError } from "../error"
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
      .option("dir", targetOptions.dir)
  },
  handler: async (args) => {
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
        if (args.refresh) {
          const result = await Provider.refreshCatalog()
          if (!result.ok) {
            process.exitCode = ExitCode.FAILURE
            UI.error(`Models cache refresh failed: ${result.error}`)
            return
          }
          UI.println(UI.Style.TEXT_SUCCESS_BOLD + "Provider registry cache refreshed" + UI.Style.TEXT_NORMAL)
        }

        const config = await Config.get()
        const { providers, database, issues } = await Provider.catalog({ config })
        const catalogIssues = issues.filter((issue) => issue.phase === "catalog.read" || issue.phase.startsWith("catalog."))
        if (catalogIssues.length > 0) {
          process.exitCode = ExitCode.FAILURE
          const summary = catalogIssues
            .map((issue) => issue.message.trim())
            .filter(Boolean)
            .join("; ")
          UI.error(
            local(
              `Failed to read model catalog: ${summary || "catalog is unreadable"}`,
              `读取模型目录失败：${summary || "目录不可读"}`,
            ),
          )
          return
        }
        const { publicModel } = await import("../../provider/provider-declarations")

        function printModels(providerID: string, verbose?: boolean) {
          const provider = providers[providerID]
          const sortedModels = Object.entries(provider.models).sort(([a], [b]) => a.localeCompare(b))
          for (const [modelID, model] of sortedModels) {
            process.stdout.write(`${providerID}/${modelID}`)
            process.stdout.write(EOL)
            if (verbose) {
              process.stdout.write(JSON.stringify(publicModel(model), null, 2))
              process.stdout.write(EOL)
            }
          }
        }

        if (args.provider) {
          const provider = providers[args.provider]
          if (!provider) {
            process.exitCode = ExitCode.FAILURE
            const disabled = new Set(config.disabled_providers ?? [])
            const enabled = config.enabled_providers ? new Set(config.enabled_providers) : undefined
            const known = database[args.provider]
            if (disabled.has(args.provider) || (known && enabled && !enabled.has(args.provider))) {
              UI.error(local(`Provider is disabled: ${args.provider}`, `服务商已禁用：${args.provider}`))
              return
            }
            if (known) {
              const count = Object.keys(known.models).length
              UI.error(
                local(
                  `Provider is not connected: ${args.provider} (${count} catalog ${count === 1 ? "model" : "models"} available; configure credentials or run \`opencorvus auth login\` to connect)`,
                  `服务商未连接：${args.provider}（目录中有 ${count} 个可用模型；请配置凭据或运行 \`opencorvus auth login\` 进行连接）`,
                ),
              )
              return
            }
            UI.error(local(`Provider not found: ${args.provider}`, `未找到服务商：${args.provider}`))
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

        for (const providerID of providerIDs) {
          printModels(providerID, args.verbose)
        }
      },
    })
  },
})
