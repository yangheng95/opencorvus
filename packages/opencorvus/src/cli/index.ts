import { EOL } from "node:os"
import { VERSION } from "../installation/version"
import { FormatError } from "./error"
import { ExitCode } from "./exit"
import { commandHelp, registerCommands } from "./registry"
import { renderLogo } from "./logo"
import { localized } from "./interactive/i18n"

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
    renderLogo() + "\n\nUsage: opencorvus [prompt..] [options]\n       opencorvus <command> [options]\n" + commandHelp()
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
    "  -c, --last                " + localized("last", "continue latest") + " · -s, --session <id> · --worktree",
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
  // Only a root print flag selects headless execution. Preserve subcommand
  // options (including resume -p) and literal values following --.
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "--" || !arg.startsWith("-")) break
    if (arg === "-p" || arg === "--print") {
      args = ["run", ...args.slice(0, index), ...args.slice(index + 1)]
      break
    }
    if (
      [
        "--profile",
        "--log-level",
        "--format",
        "--model",
        "-m",
        "-C",
        "--dir",
        "--cd",
        "--attach",
        "--url",
        "--color",
        "--agent",
        "--variant",
      ].includes(arg)
    )
      index++
  }
  const { default: yargs } = await import("yargs")
  let reportFailure: ((error: unknown) => Promise<string>) | undefined
  const cli = yargs(args)
    .parserConfiguration({ "populate--": true })
    .scriptName("opencorvus")
    .wrap(100)
    .help("help", help.describe)
    .alias("help", help.alias)
    .version("version", version.describe, VERSION)
    .alias("version", version.alias)
    .options(options)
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
    reportFailure = await startRuntime(options, command, [...flags])
  })

  try {
    await cli.parseAsync()
  } catch (error) {
    process.exitCode = ExitCode.FAILURE
    const log = await reportFailure?.(error)
    const { isJsonRun, writeRunError } = await import("./run-error")
    if (isJsonRun(args)) return writeRunError(error)
    const formatted = FormatError(error)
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
    UI.error("Unexpected error, check log file at " + log + " for more details" + EOL)
    process.stderr.write((error instanceof Error ? error.message : String(error)) + EOL)
  }
}
