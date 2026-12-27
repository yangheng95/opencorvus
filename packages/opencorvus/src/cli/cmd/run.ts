import { SandboxModeSchema } from "@/sandbox/mode"
import { coerceOptionalSingleChoice } from "./attach-options"
import { executionFlags, turnOptions } from "../run-options"
import { local } from "../interactive/i18n"
export { targetOptions, turnOptions } from "../run-options"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { Identifier } from "../../id/id"

export { resolveRunAgent } from "../execution/agent"

export const sessionOptions = {
  ...turnOptions,
  worktree: executionFlags.worktree,
  file: executionFlags.file,
  image: executionFlags.image,
  "output-schema": executionFlags["output-schema"],
  title: executionFlags.title,
  last: { type: "boolean", describe: local("use the most recent eligible session", "选择最近的可用会话") },
  all: { type: "boolean", describe: local("search across projects", "跨项目搜索") },
  print: { type: "boolean", alias: "p", describe: local("print the result", "输出结果") },
} as const

export function executionOptions(yargs: Argv) {
  return yargs
    .options({
      ...executionFlags,
      sandbox: {
        ...executionFlags.sandbox,
        choices: SandboxModeSchema.options,
        coerce: coerceOptionalSingleChoice(SandboxModeSchema.options, "--sandbox"),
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
          throw new Error("--" + name + local(" requires one non-empty value", " 需要一个非空值"))
      }
      if (args.file?.some((path) => !path.trim())) throw new Error(local("--file requires a path", "--file 需要路径"))
      if (args.image?.some((path) => !path.trim()))
        throw new Error(local("--image requires a path", "--image 需要路径"))
      if (Array.isArray(args.title)) throw new Error(local("--title accepts one value", "--title 仅接受一个值"))
      if (args.resume !== undefined) {
        if (args.continue || args.session !== undefined || typeof args.resume !== "string")
          throw new Error(local("Choose one session selector", "请选择一种会话选择方式"))
        if (args.resume && !Identifier.schema("session").safeParse(args.resume).success)
          throw new Error(local("--resume requires a valid session ID", "--resume 需要有效的会话标识"))
      }
      if (args.session !== undefined) {
        if (args.continue)
          throw new Error(local("Cannot combine --continue and --session", "--continue 和 --session 不能同时使用"))
        if (!Identifier.schema("session").safeParse(args.session).success)
          throw new Error(local("--session requires a valid session ID", "--session 需要有效的会话标识"))
      }
      if (args.fork && !args.continue && !args.session && args.resume === undefined)
        throw new Error(local("--fork requires --continue or --session", "--fork 需要选择原会话"))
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
