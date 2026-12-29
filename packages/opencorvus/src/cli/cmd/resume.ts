import type { Argv } from "yargs"
import { local } from "../interactive/i18n"
import { commands } from "../command-info"
import { assertCanonicalCliSessionID } from "../error"
import { cmd } from "./cmd"
import { sessionOptions } from "./run"

export function continuationOptions(parser: Argv) {
  return parser
    .positional("sessionID", { type: "string" })
    .positional("prompt", { type: "string", array: true, default: [] })
    .options(sessionOptions)
    .option("json", {
      type: "boolean",
      describe: local("emit JSON instead of opening the terminal", "输出 JSON 并退出"),
    })
    .check((args) => {
      if (args.sessionID !== undefined && !args.last) {
        assertCanonicalCliSessionID(args.sessionID, "sessionID")
      }
      return true
    })
}
export const ResumeCommand = cmd({
  ...commands.resume,
  builder: continuationOptions,
  handler: async (args) => {
    const { interactive } = await import("./interactive")
    await interactive(args, true)
  },
})
