import { local } from "../interactive/i18n"
import type { Argv } from "yargs"
import { Identifier } from "../../id/id"
import { commands } from "../command-info"
import { CliValidationTypeError } from "../error"
import { cmd } from "./cmd"
import { continuationOptions } from "./resume"

export const ForkCommand = cmd({
  ...commands.fork,
  builder: (parser: Argv) =>
    continuationOptions(parser)
      .options({
        through: { type: "string", requiresArg: true, describe: local("include this message", "包含这条消息") },
        before: {
          type: "string",
          requiresArg: true,
          describe: local("stop before this message", "在这条消息之前停止"),
        },
        "settled-only": { type: "boolean", describe: local("include settled turns only", "仅包含已结束的轮次") },
      })
      .conflicts("through", "before")
      .check((args) => {
        if (args.through !== undefined && !Identifier.isCanonical("message", args.through)) {
          throw new CliValidationTypeError(`Invalid --through message ID: ${args.through}`)
        }
        if (args.before !== undefined && !Identifier.isCanonical("message", args.before)) {
          throw new CliValidationTypeError(`Invalid --before message ID: ${args.before}`)
        }
        return true
      }),
  handler: async (args) => {
    const { interactive } = await import("./interactive")
    await interactive({ ...args, fork: true }, true)
  },
})
