import type { Argv } from "yargs"
import { commands } from "../command-info"
import { ExitCode } from "../exit"
import { local } from "../interactive/i18n"
import { cmd } from "./cmd"
import { targetOptions } from "./run"

const PROJECT_PROBE_IDS = [
  "config.get",
  "vcs.get",
  "provider.list",
  "mcp.status",
  "permission.list",
  "question.list",
  "session.list",
] as const

export const StatusCommand = cmd({
  ...commands.status,
  builder: (parser: Argv) =>
    parser.options({
      ...targetOptions,
      json: { type: "boolean" },
      strict: {
        type: "boolean",
        default: false,
        describe: local("exit non-zero if any status probe fails", "若任意状态探针失败则返回非零退出码"),
      },
    }),
  handler: async (args) => {
    const { status, summary } = await import("../execution/diagnostics")
    const report = await status(args)
    console.log(args.json ? JSON.stringify(report, null, 2) : summary(report))
    const failedIDs = new Set(report.failures.map((item) => item.id))
    const allProjectProbesFailed = PROJECT_PROBE_IDS.every((id) => failedIDs.has(id))
    if (allProjectProbesFailed || (args.strict && !report.workspaceReady)) {
      process.exitCode = ExitCode.FAILURE
    }
  },
})
