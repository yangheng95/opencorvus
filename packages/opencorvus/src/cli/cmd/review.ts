import type { Argv } from "yargs"
import { commands } from "../command-info"
import { cmd } from "./cmd"
import { turnOptions } from "./run"

import { local } from "../interactive/i18n"
import { reviewTarget } from "../execution/review"

export const ReviewCommand = cmd({
  ...commands.review,
  builder: (parser: Argv) =>
    parser
      .positional("prompt", { type: "string", array: true, default: [] })
      .options({
        ...turnOptions,
        print: { type: "boolean", alias: "p", describe: local("print the review", "直接输出审查结果") },
        staged: { type: "boolean", describe: local("index changes", "已暂存变更") },
        unstaged: { type: "boolean", describe: local("working changes and untracked files", "未暂存与未跟踪文件") },
        uncommitted: { type: "boolean", describe: local("all uncommitted changes", "所有未提交变更") },
        base: { type: "string" },
        commit: { type: "string" },
        title: { type: "string" },
      })
      .check((args) => Boolean(reviewTarget(args))),
  handler: async (args) => {
    const { interactive } = await import("./interactive")
    await interactive({
      ...args,
      command: "review",
      review: reviewTarget(args),
    })
  },
})
