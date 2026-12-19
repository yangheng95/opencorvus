import type { Argv } from "yargs"
import { commands } from "../command-info"
import { cmd } from "./cmd"
import { continuationOptions } from "./resume"

export const ForkCommand = cmd({
  ...commands.fork,
  builder: (parser: Argv) =>
    continuationOptions(parser)
      .options({
        through: { type: "string", requiresArg: true, describe: "include this message" },
        before: { type: "string", requiresArg: true, describe: "stop before this message" },
        title: { type: "string" },
        worktree: { type: "boolean" },
        "settled-only": { type: "boolean" },
        json: { type: "boolean" },
      })
      .conflicts("through", "before"),
  handler: async (args) => {
    const { continueSession } = await import("../execution/run")
    await continueSession({ ...args, fork: true, format: args.json ? "json" : args.format })
  },
})
