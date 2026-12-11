import { installProcessShims } from "@/runtime/shims"

installProcessShims()

import yargs from "yargs"
import { hideBin } from "yargs/helpers"
import { RunCommand } from "./cli/cmd/run"
import { GenerateCommand } from "./cli/cmd/generate"
import { Log } from "./util/log"
import { AuthCommand } from "./cli/cmd/auth"
import { UpgradeCommand } from "./cli/cmd/upgrade"
import { UninstallCommand } from "./cli/cmd/uninstall"
import { ModelsCommand } from "./cli/cmd/models"
import { UI } from "./cli/ui"
import { Installation } from "./installation"
import { NamedError } from "@opencorvus-ai/util/error"
import { FormatError } from "./cli/error"
import { ServeCommand } from "./cli/cmd/serve"
import { DebugCommand } from "./cli/cmd/debug"
import { StatsCommand } from "./cli/cmd/stats"
import { DoctorCommand } from "./cli/cmd/doctor"
import { SandboxCommand } from "./cli/cmd/sandbox"
import { McpCommand } from "./cli/cmd/mcp"
import { GithubCommand } from "./cli/cmd/github"
import { ExportCommand } from "./cli/cmd/export"
import { ImportCommand } from "./cli/cmd/import"
import { AcpCommand } from "./cli/cmd/acp"
import { EOL } from "os"
import { PrCommand } from "./cli/cmd/pr"
import { SessionCommand } from "./cli/cmd/session"
import { DbCommand } from "./cli/cmd/db"
import { MissionCommand } from "./cli/cmd/mission"
import { PermissionCommand } from "./cli/cmd/permission"
import { QuestionCommand } from "./cli/cmd/question"
import { TaskCommand } from "./cli/cmd/task"
import { LedgerCommand } from "./cli/cmd/ledger"
import { installProcessErrorLogging } from "./util/process-error-logging"
import { errorDiagnostic } from "./util/error-diagnostics"
import { isJsonRun, writeRunError } from "./cli/run-error"
import { resolveRuntimeProfile } from "./runtime/extension-host"

installProcessErrorLogging()

let cli = yargs(hideBin(process.argv))
  .parserConfiguration({ "populate--": true })
  .scriptName("opencorvus")
  .wrap(100)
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
  .option("profile", {
    describe: "runtime profile (cli-minimal or studio-full)",
    type: "string",
    choices: ["cli-minimal", "studio-full"],
  })
  .middleware(async (opts) => {
    if (opts.profile) {
      const resolved = resolveRuntimeProfile(opts.profile)
      process.env.OPENCORVUS_RUNTIME_PROFILE = resolved.id
    }
    await Log.init({
      print: process.argv.includes("--print-logs"),
      dev: Installation.isLocal(),
      level: (() => {
        if (opts.logLevel) return opts.logLevel as Log.Level
        if (Installation.isLocal()) return "DEBUG"
        return "INFO"
      })(),
    })

    Log.Default.info("opencorvus", {
      version: Installation.VERSION,
      args: process.argv.slice(2),
    })
  })
  .usage("\n" + UI.logo())
  .completion("completion", "generate shell completion script")
  .command(AcpCommand)
  .command(McpCommand)
  .command(RunCommand)
  .command(GenerateCommand)
  .command(DebugCommand)
  .command(AuthCommand)
  .command(UpgradeCommand)
  .command(UninstallCommand)
  .command(ServeCommand)
  .command(ModelsCommand)
  .command(DoctorCommand)
  .command(SandboxCommand)
  .command(StatsCommand)
  .command(ExportCommand)
  .command(ImportCommand)
  .command(GithubCommand)
  .command(PrCommand)
  .command(SessionCommand)
  .command(DbCommand)
  .command(MissionCommand)
  .command(TaskCommand)
  .command(LedgerCommand)
  .command(PermissionCommand)
  .command(QuestionCommand)

cli = cli
  .fail((msg, err) => {
    if (isJsonRun(hideBin(process.argv))) throw err ?? new Error(msg)
    if (
      msg?.startsWith("Unknown argument") ||
      msg?.startsWith("Not enough non-option arguments") ||
      msg?.startsWith("Invalid values:")
    ) {
      if (err) throw err
      cli.showHelp("log")
    }
    if (err) throw err
    process.exit(1)
  })
  .strict()

try {
  await cli.parseAsync()
} catch (e) {
  let data: Record<string, any> = {}
  if (e instanceof NamedError) {
    const obj = e.toObject()
    Object.assign(data, {
      ...obj.data,
    })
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
  if (isJsonRun(hideBin(process.argv))) {
    writeRunError(e)
  } else {
    const formatted = FormatError(e)
    if (formatted) UI.error(formatted)
    if (formatted === undefined) {
      UI.error("Unexpected error, check log file at " + Log.file() + " for more details" + EOL)
      process.stderr.write((e instanceof Error ? e.message : String(e)) + EOL)
    }
  }
  process.exitCode = 1
}
