import type { Argv } from "yargs"
import { commands } from "../command-info"
import { cmd } from "./cmd"
import { turnOptions } from "./run"

export function reviewTarget(args: { uncommitted?: boolean; base?: string; commit?: string }) {
  if ([args.uncommitted, args.base !== undefined, args.commit !== undefined].filter(Boolean).length > 1)
    throw new Error("Choose one of --uncommitted, --base or --commit")
  if (args.commit !== undefined) {
    if (!/^[a-fA-F0-9]{4,64}$/.test(args.commit)) throw new Error("--commit requires a Git object ID")
    return "Review only commit " + args.commit + " (git show " + args.commit + ")."
  }
  if (args.base !== undefined) {
    if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.\/-]*$/u.test(args.base) || args.base.includes(".."))
      throw new Error("--base requires a branch name")
    return "Review only the changes from the merge base (git diff " + args.base + "...HEAD)."
  }
  return "Review only uncommitted changes (staged, unstaged and untracked files)."
}

export const ReviewCommand = cmd({
  ...commands.review,
  builder: (parser: Argv) =>
    parser
      .positional("prompt", { type: "string", array: true, default: [] })
      .options({
        ...turnOptions,
        uncommitted: { type: "boolean" },
        base: { type: "string" },
        commit: { type: "string" },
        title: { type: "string" },
      })
      .check((args) => Boolean(reviewTarget(args))),
  handler: async (args) => {
    const { run } = await import("../execution/run")
    await run({
      ...args,
      command: "review",
      review: reviewTarget(args),
      words: [...args.prompt, ...(args["--"] ?? [])],
    })
  },
})
