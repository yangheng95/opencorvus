import "@/application/composition"
import { EOL } from "node:os"
import { VERSION } from "../installation/version"
import { FormatError } from "./error"
import { ExitCode } from "./exit"
import { commandHelp, registerCommands } from "./registry"
import { renderLogo } from "./logo"
import { localized, local, language } from "./interactive/i18n"

const help = { alias: "h", describe: "show help" }
const version = { alias: "v", describe: "show version number" }
const options = {
  "print-logs": { describe: "print logs to stderr", type: "boolean" },
  "log-level": { describe: "log level", type: "string", choices: ["DEBUG", "INFO", "WARN", "ERROR"] },
  profile: {
    describe: "runtime profile ID (built-in: cli-minimal, studio-full; or any registered custom profile)",
    type: "string",
    requiresArg: true,
  },
} as const

function usage() {
  return (
    renderLogo() +
    local(
      "\n\nUsage: opencorvus [prompt..] [options]\n       opencorvus <command> [options]\n\nExamples:\n  opencorvus -p \"Summarize this repo\"                 Run a headless prompt\n  opencorvus run --attach http://127.0.0.1:7878 \"Hi\"  Attach to a running server (flag, not subcommand)\n",
      "\n\n用法：opencorvus [提示词..] [选项]\n      opencorvus <命令> [选项]\n\n示例：\n  opencorvus -p \"总结当前仓库\"                          执行无头提示词\n  opencorvus run --attach http://127.0.0.1:7878 \"你好\"  连接到已有服务（使用 --attach 选项，而非子命令）\n",
    ) +
    commandHelp()
  )
}

function rootHelp() {
  const lines = [
    usage(),
    "",
    localized("Options"),
    "  -p, --print               " + localized("print", "run a headless turn (same flags as run)"),
    "  -m, --model <id>          " + localized("model", "provider/model") + " · --variant <name> · --agent <id>",
    "  -f, --file <path>         " + localized("file", "attach files") + " · -i, --image <path>",
    "  -c, --last                " + localized("last", "continue latest") + " · -s, --session <id>",
    "  -r, --resume [id]         " + local("pick or resume a session", "选择或继续会话"),
    "  -w, --worktree            " + local("new managed Git worktree", "新建托管 Git 工作树"),
    "  -C, --cd <path>           " + localized("dir", "workspace") + " · --attach <url>",
    "      --preset <name>       --permission-mode <mode> · --sandbox <mode>",
  ]
  for (const [key, option] of Object.entries({ help, version, ...options })) {
    const alias = "alias" in option ? "-" + option.alias + ", " : "    "
    const value = "type" in option && option.type === "string" ? " <value>" : ""
    const choices = "choices" in option ? " (" + option.choices.join(", ") + ")" : ""
    lines.push("  " + (alias + "--" + key + value).padEnd(26) + localized(key, option.describe) + choices)
  }
  return lines.join("\n")
}

export async function runCli(args = process.argv.slice(2)) {
  if (args.length === 1) {
    if (args[0] === "--version" || args[0] === "-" + version.alias) return console.log(VERSION)
    if (args[0] === "--help" || args[0] === "-" + help.alias) return console.log(rootHelp())
  }
  const startedAt = Date.now()
  const { assertValidCliBooleanFlags, executionInvocation, writeRunError } = await import("./run-error")
  const invocation = executionInvocation(args)
  args = invocation.args
  const { default: yargs } = await import("yargs")
  let reportFailure: ((error: unknown) => Promise<string>) | undefined
  const cli = yargs(args)
    .parserConfiguration({ "populate--": true })
    .locale(language() === "zh-CN" ? "zh_CN" : "en")
    .scriptName("opencorvus")
    .wrap(100)
    .help("help", localized("help", help.describe))
    .alias("help", help.alias)
    .version("version", localized("version", version.describe), VERSION)
    .alias("version", version.alias)
    .options(
      Object.fromEntries(
        Object.entries(options).map(([key, opt]) => [key, { ...opt, describe: localized(key, opt.describe) }]),
      ),
    )
    .usage(usage())
    .fail((message, error) => {
      throw error ?? new Error(message)
    })
    .strict()

  registerCommands(cli, args.includes("--get-yargs-completions"), async (options, command) => {
    const { startRuntime } = await import("./startup")
    const flags = new Set<string>()
    for (const arg of args) {
      if (arg === "--") break
      const name = /^--?([\w-]+)(?:=|$)/.exec(arg)?.[1]
      if (name && Object.hasOwn(options, name)) flags.add(name)
    }
    if (options.timeout !== undefined) options.startedAt = startedAt
    reportFailure = await startRuntime(options, command, [...flags])
  })

  try {
    assertValidCliBooleanFlags(args)
    await cli.parseAsync()
  } catch (error) {
    if (error && typeof error === "object" && "name" in error && error.name === "UICancelledError") return
    process.exitCode =
      error && typeof error === "object" && "name" in error && error.name === "InteractionRequired"
        ? ExitCode.INTERACTION_REQUIRED
        : ExitCode.FAILURE
    const log = await reportFailure?.(error)
    if (invocation.json) return writeRunError(error)
    const formatted =
      FormatError(error) ??
      (error &&
      typeof error === "object" &&
      "data" in error &&
      error.data &&
      typeof error.data === "object" &&
      "message" in error.data
        ? String(error.data.message)
        : undefined)
    if (!log) {
      const message = formatted ?? (error instanceof Error ? error.message : String(error))
      if (message) process.stderr.write(message + EOL)
      return
    }
    const { UI } = await import("./ui")
    if (formatted !== undefined) {
      if (formatted) UI.error(formatted)
      return
    }
    UI.error(local("Unexpected error. See the log at ", "发生意外错误，请查看日志 ") + log + EOL)
    process.stderr.write((error instanceof Error ? error.message : String(error)) + EOL)
  }
}
