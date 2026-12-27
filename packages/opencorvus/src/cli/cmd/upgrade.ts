import { cmd } from "./cmd"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { UI } from "../ui"
import { ExitCode } from "../exit"

export const UpgradeCommand = cmd({
  ...commands.upgrade,
  builder: (yargs: Argv) => {
    return yargs.positional("target", {
      describe: "version to upgrade to, for ex '0.1.48' or 'v0.1.48'",
      type: "string",
    })
  },
  handler: async (args) => {
    const prompts = await import("@clack/prompts")
    const { Installation } = await import("../../installation")
    UI.empty()
    UI.println(UI.logo("  "))
    UI.empty()
    prompts.intro("Upgrade")
    const method = await Installation.method()
    if (method === "unknown") {
      process.exitCode = ExitCode.FAILURE
      prompts.log.error(`opencorvus is not running from a native installation: ${process.execPath}`)
      return
    }
    prompts.log.info("Using method: " + method)
    const rawTarget = args.target ?? (await Installation.latest())
    const parsedTarget = Installation.parseTargetVersion(rawTarget)
    const target = parsedTarget ?? rawTarget
    const installedVersion = Installation.parseTargetVersion(Installation.VERSION)

    if (parsedTarget && installedVersion === parsedTarget) {
      prompts.log.warn(`opencorvus upgrade skipped: ${parsedTarget} is already installed`)
      prompts.outro("Done")
      return
    }

    prompts.log.info(`From ${Installation.VERSION} → ${target}`)
    const spinner = prompts.spinner()
    spinner.start("Upgrading...")
    const outcome = await Installation.upgrade(method, target).then(
      (receipt) => ({ ok: true as const, receipt }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    if (!outcome.ok) {
      process.exitCode = ExitCode.FAILURE
      spinner.stop("Upgrade failed", 1)
      if (outcome.error instanceof Installation.UpgradeFailedError) {
        prompts.log.error(outcome.error.data.stderr || outcome.error.data.message)
      } else if (outcome.error instanceof Error) prompts.log.error(outcome.error.message)
      else prompts.log.error(String(outcome.error))
      return
    }
    spinner.stop(`Upgrade complete (${outcome.receipt.observedVersion})`)
    prompts.outro("Done")
  },
})
