import { commands } from "../command-info"
import type { Argv } from "yargs"
import { ExitCode } from "../exit"
import { cmd } from "./cmd"
import { UI } from "../ui"
import { EOL } from "os"

export const ModelsCommand = cmd({
  ...commands.models,
  builder: (yargs: Argv) => {
    return yargs
      .positional("provider", {
        describe: "provider ID to filter models by",
        type: "string",
        array: false,
      })
      .option("verbose", {
        describe: "use more verbose model output (includes metadata like costs)",
        type: "boolean",
      })
      .option("refresh", {
        describe: "refresh the provider registry cache",
        type: "boolean",
      })
  },
  handler: async (args) => {
    const { Instance } = await import("../../project/instance")
    const { Provider } = await import("../../provider/provider")
    await Instance.provide({
      directory: process.cwd(),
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

        const providers = await Provider.list()

        function printModels(providerID: string, verbose?: boolean) {
          const provider = providers[providerID]
          const sortedModels = Object.entries(provider.models).sort(([a], [b]) => a.localeCompare(b))
          for (const [modelID, model] of sortedModels) {
            process.stdout.write(`${providerID}/${modelID}`)
            process.stdout.write(EOL)
            if (verbose) {
              process.stdout.write(JSON.stringify(model, null, 2))
              process.stdout.write(EOL)
            }
          }
        }

        if (args.provider) {
          const provider = providers[args.provider]
          if (!provider) {
            process.exitCode = ExitCode.FAILURE
            UI.error(`Provider not found: ${args.provider}`)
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
