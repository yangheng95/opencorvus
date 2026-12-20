import { ExitCode } from "../exit"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import { targetOptions } from "./run"
import { cmd } from "./cmd"
import { local } from "../interactive/i18n"
export const DoctorCommand = cmd({
  ...commands.doctor,
  builder: (yargs: Argv) => {
    return yargs
      .options(targetOptions)
      .option("json", {
        describe: local("print doctor report as JSON", "以 JSON 输出诊断报告"),
        type: "boolean",
      })
      .option("refresh", {
        describe: local("force a fresh capability probe", "刷新能力检测"),
        type: "boolean",
      })
      .option("strict", {
        describe: local("return non-zero if warnings are present", "存在警告时返回非零退出码"),
        type: "boolean",
      })
  },
  handler: async (args) => {
    const { diagnose, doctorText } = await import("../execution/diagnostics")
    const report = await diagnose(args)
    if (args.json) {
      process.stdout.write(JSON.stringify(report, null, 2) + EOL)
    } else {
      process.stdout.write(doctorText(report) + EOL)
    }
    const bad = report.total.fail > 0
    const strict = Boolean(args.strict) && report.total.warn > 0
    if (bad || strict) process.exitCode = ExitCode.FAILURE
  },
})
