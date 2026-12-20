import { SandboxModeSchema } from "@/sandbox/mode"
import { serverAddress } from "./attach-options"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { Identifier } from "../../id/id"

export { resolveRunAgent } from "../execution/agent"

export const targetOptions = {
  attach: { alias: "url", coerce: serverAddress, type: "string", describe: "connect to a running server" },
  dir: { alias: ["C", "cd"], type: "string", describe: "workspace directory on the target" },
} as const

export const turnOptions = {
  ...targetOptions,
  model: { alias: "m", type: "string", describe: "provider/model" },
  agent: { type: "string", describe: "primary assistant" },
  variant: { type: "string", describe: "provider reasoning variant" },
  format: {
    type: "string",
    choices: ["default", "json"],
    default: "default",
    describe: "final text or newline-delimited JSON events",
  },
  thinking: { type: "boolean", describe: "include reasoning" },
  "output-last-message": {
    alias: "o",
    type: "string",
    requiresArg: true,
    describe: "atomically write the final result",
  },
  quiet: { alias: "q", type: "boolean", describe: "suppress progress" },
  color: { type: "string", choices: ["auto", "always", "never"], default: "auto", describe: "terminal color policy" },
  stream: { type: "boolean", default: true, describe: "use --no-stream to suppress intermediate output" },
  "show-usage": { type: "boolean", describe: "report tokens, cache, cost and elapsed time" },
} as const

export const sessionOptions = {
  ...turnOptions,
  last: { type: "boolean", describe: "use the most recent eligible session" },
  all: { type: "boolean", describe: "search across projects" },
  print: { type: "boolean", alias: "p", describe: "print the result" },
} as const

export function executionOptions(yargs: Argv) {
  return yargs
    .options({
      ...turnOptions,
      command: { type: "string", describe: "execute a named command" },
      continue: { type: "boolean", alias: ["c", "last"], describe: "continue the latest assistant session" },
      session: { type: "string", alias: "s", describe: "continue a session ID" },
      fork: { type: "boolean", describe: "fork the selected session" },
      worktree: { type: "boolean", describe: "fork into a new Git worktree" },
      file: { alias: "f", type: "string", array: true, requiresArg: true, describe: "attach local files" },
      image: { alias: "i", type: "string", array: true, requiresArg: true, describe: "attach local images" },
      title: { type: "string", describe: "session title (omit value to derive)" },
      preset: {
        type: "string",
        choices: ["read-only", "auto", "full-access"] as const,
        describe: "session security preset",
      },
      "permission-mode": {
        type: "string",
        choices: ["ask", "workspace_auto", "full_access"] as const,
        describe: "session authorization mode",
      },
      sandbox: {
        type: "string",
        choices: SandboxModeSchema.options,
        describe: "session sandbox mode",
      },
      "output-schema": {
        type: "string",
        requiresArg: true,
        describe: "validate structured output against a JSON Schema file",
      },
    })
    .check((args) => {
      for (const name of [
        "dir",
        "model",
        "agent",
        "variant",
        "command",
        "output-schema",
        "output-last-message",
      ] as const) {
        const value = args[name]
        if (value !== undefined && (typeof value !== "string" || !value.trim()))
          throw new Error("--" + name + " requires one non-empty value")
      }
      if (args.file?.some((path) => !path.trim())) throw new Error("--file requires a path")
      if (args.image?.some((path) => !path.trim())) throw new Error("--image requires a path")
      if (Array.isArray(args.title)) throw new Error("--title accepts one value")
      if (args.command && args.outputSchema) throw new Error("Cannot combine --command and --output-schema")
      if (args.session !== undefined) {
        if (args.continue) throw new Error("Cannot combine --continue and --session")
        if (!Identifier.schema("session").safeParse(args.session).success)
          throw new Error("--session requires a valid session ID")
      }
      if ((args.fork || args.worktree) && !args.continue && !args.session)
        throw new Error("--fork requires --continue or --session")
      return true
    })
}

export const RunCommand = cmd({
  ...commands.run,
  builder: (yargs: Argv) => executionOptions(yargs).positional("message", { type: "string", array: true, default: [] }),
  handler: async (args) => {
    const { run } = await import("../execution/run")
    await run({ ...args, words: [...args.message, ...(args["--"] ?? [])] })
  },
})
