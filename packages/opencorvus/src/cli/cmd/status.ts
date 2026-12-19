import type { Argv } from "yargs"
import { commands } from "../command-info"
import { cmd } from "./cmd"
import { targetOptions } from "./run"

export const StatusCommand = cmd({
  ...commands.status,
  builder: (parser: Argv) => parser.options({ ...targetOptions, json: { type: "boolean" } }),
  handler: async (args) => {
    const { status, summary } = await import("../execution/diagnostics")
    const report = await status(args)
    console.log(args.json ? JSON.stringify(report, null, 2) : summary(report))
  },
})
