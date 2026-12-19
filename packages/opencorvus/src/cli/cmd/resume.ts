import type { Argv } from "yargs"
import { commands } from "../command-info"
import { cmd } from "./cmd"
import { sessionOptions } from "./run"

export function continuationOptions(parser: Argv) {
  return parser
    .positional("sessionID", { type: "string" })
    .positional("prompt", { type: "string", array: true, default: [] })
    .options(sessionOptions)
    .option("json", { type: "boolean", describe: "emit JSON instead of opening the terminal" })
}
export const ResumeCommand = cmd({
  ...commands.resume,
  builder: continuationOptions,
  handler: async (args) => {
    const { interactive } = await import("./interactive")
    await interactive(args, true)
  },
})
