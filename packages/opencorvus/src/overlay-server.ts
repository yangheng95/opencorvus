import "@/application/composition"
import { installProcessShims } from "@/runtime/shims"

installProcessShims()

import yargs, { type CommandModule } from "yargs"
import { hideBin } from "yargs/helpers"
import { Log } from "./util/log"
import { Installation } from "./installation"
import { NamedError } from "@opencorvus-ai/util/error"
import { FormatError } from "./cli/error"
import { commandNames } from "./cli/command-info"
import { EOL } from "os"
import { installProcessErrorLogging } from "./util/process-error-logging"
import { errorDiagnostic } from "./util/error-diagnostics"

installProcessErrorLogging()

const rawArgs = hideBin(process.argv)
const VALUE_TAKING_OPTIONS = new Set(["--log-level", "--port", "--hostname", "--cors"])
function firstTopLevelCommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (token === "--") return undefined
    if (token.startsWith("-")) {
      if (!token.includes("=") && VALUE_TAKING_OPTIONS.has(token)) i++
      continue
    }
    return token
  }
  return undefined
}
const firstPositional = firstTopLevelCommand(rawArgs)
const [{ DbCommand }, { McpCommand }, { DefaultServeCommand, ServeCommand }] = await Promise.all([
  import("./cli/cmd/db"),
  import("./cli/cmd/mcp"),
  import("./cli/cmd/serve"),
])
const WorkArtifactAcceptanceDebugCommand =
  firstPositional === "debug"
    ? (await import("./cli/cmd/debug/work-artifact")).WorkArtifactAcceptanceDebugCommand
    : undefined
const hasHelpFlag = rawArgs.includes("--help") || rawArgs.includes("-h")

const cli = yargs(rawArgs)
  .parserConfiguration({ "populate--": true })
  .scriptName("opencorvus")
  .help("help", "show help")
  .alias("help", "h")
  .version("version", "show version number", Installation.VERSION)
  .alias("version", "v")
  .option("print-logs", {
    describe: "print logs to stderr",
    type: "boolean",
  })
  .option("log-level", {
    describe: "log level",
    type: "string",
    choices: ["DEBUG", "INFO", "WARN", "ERROR"],
  })
  .middleware(async (opts) => {
    await Log.init({
      print: process.argv.includes("--print-logs"),
      dev: Installation.isLocal(),
      level: opts.logLevel as Log.Level | undefined,
    })

    Log.Default.info("opencorvus.overlay_server", {
      version: Installation.VERSION,
      args: process.argv.slice(2),
    })
  })
const knownTopLevelCommands = new Set<string>()
function mount<Output>(command: CommandModule<{}, Output>) {
  cli.command(command)
  for (const name of commandNames([command])) knownTopLevelCommands.add(name)
}
mount(DefaultServeCommand)
mount(ServeCommand)
mount(McpCommand)
mount(DbCommand)
if (WorkArtifactAcceptanceDebugCommand) mount(WorkArtifactAcceptanceDebugCommand)

cli
  .fail((msg, err) => {
    if (err) throw err
    if (msg) {
      process.stderr.write(`${msg}${EOL}`)
      cli.showHelp("error")
    }
    process.exit(1)
  })
  .strict()

if (firstPositional && !knownTopLevelCommands.has(firstPositional) && hasHelpFlag) {
  process.stderr.write(`Unknown command: ${firstPositional}${EOL}`)
  cli.showHelp("error")
  process.exit(1)
}

try {
  await cli.parseAsync()
} catch (e) {
  let data: Record<string, unknown> = {}
  if (e instanceof NamedError) {
    const obj = e.toObject()
    if (obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)) {
      Object.assign(data, obj.data)
    } else if (obj.data !== undefined) {
      data.data = obj.data
    }
  }

  if (e instanceof Error) {
    Object.assign(data, errorDiagnostic(e))
  }

  if (e instanceof ResolveMessage) {
    Object.assign(data, {
      name: e.name,
      message: e.message,
      code: e.code,
      specifier: e.specifier,
      referrer: e.referrer,
      position: e.position,
      importKind: e.importKind,
    })
  }
  Log.Default.error("fatal", data)
  const formatted = FormatError(e, knownTopLevelCommands)
  if (formatted) process.stderr.write(formatted + EOL)
  if (formatted === undefined) {
    process.stderr.write("Unexpected error, check log file at " + Log.file() + " for more details" + EOL)
    process.stderr.write((e instanceof Error ? e.message : String(e)) + EOL)
  }
  process.exitCode = 1
}
