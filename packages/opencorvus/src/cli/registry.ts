import type { ArgumentsCamelCase, Argv, CommandModule } from "yargs"
import { commands, externalCommands, registeredCommandNames } from "./command-info"
import { local, localized } from "./interactive/i18n"

function lazy<Input, Output>(info: { command: string; describe: string }, load: () => Promise<CommandModule<Input, Output>>) {
  return {
    ...info,
    async load() {
      const command = await load()
      return {
        builder: command.builder,
        // yargs invokes this handler only after this command's builder ran.
        handler: (options: ArgumentsCamelCase<{}>) => command.handler(options as ArgumentsCamelCase<Output>),
      }
    },
  }
}

const groups = {
  Execution: [
    lazy(commands.run, async () => (await import("./cmd/run")).RunCommand),
    lazy(commands.review, async () => (await import("./cmd/review")).ReviewCommand),
    lazy(commands.github, async () => (await import("./cmd/github")).GithubCommand),
    lazy(commands.pr, async () => (await import("./cmd/pr")).PrCommand),
  ],
  Sessions: [
    lazy(commands.resume, async () => (await import("./cmd/resume")).ResumeCommand),
    lazy(commands.fork, async () => (await import("./cmd/fork")).ForkCommand),
    lazy(commands.session, async () => (await import("./cmd/session")).SessionCommand),
    lazy(commands.export, async () => (await import("./cmd/export")).ExportCommand),
    lazy(commands.import, async () => (await import("./cmd/import")).ImportCommand),
    lazy(commands.stats, async () => (await import("./cmd/stats")).StatsCommand),
  ],
  "Configuration & Diagnostics": [
    lazy(commands.config, async () => (await import("./cmd/config")).ConfigCommand),
    lazy(commands.status, async () => (await import("./cmd/status")).StatusCommand),
    lazy(commands.auth, async () => (await import("./cmd/auth")).AuthCommand),
    lazy(commands.models, async () => (await import("./cmd/models")).ModelsCommand),
    lazy(commands.project, async () => (await import("./cmd/project")).ProjectCommand),
    lazy(commands.agent, async () => (await import("./cmd/agent")).AgentCommand),
    lazy(commands.squad, async () => (await import("./cmd/squad")).SquadCommand),
    lazy(commands.skill, async () => (await import("./cmd/skill")).SkillCommand),
    lazy(commands.mcp, async () => (await import("./cmd/mcp")).McpCommand),
    lazy(commands.doctor, async () => (await import("./cmd/doctor")).DoctorCommand),
    // The external command supplies the complete option and subcommand tree.
    lazy(
      externalCommands.sandbox,
      async () => (await import("./cmd/sandbox")).SandboxCommand,
    ),
  ],
  "Server & Control Plane": [
    lazy(commands.serve, async () => (await import("./cmd/serve")).ServeCommand),
    lazy(commands.acp, async () => (await import("./cmd/acp")).AcpCommand),
    lazy(commands.mission, async () => (await import("./cmd/mission")).MissionCommand),
    lazy(commands.task, async () => (await import("./cmd/task")).TaskCommand),
    lazy(commands.ledger, async () => (await import("./cmd/ledger")).LedgerCommand),
    lazy(commands.permission, async () => (await import("./cmd/permission")).PermissionCommand),
    lazy(commands.question, async () => (await import("./cmd/question")).QuestionCommand),
  ],
  "Maintenance & Debug": [
    lazy(commands.upgrade, async () => (await import("./cmd/upgrade")).UpgradeCommand),
    lazy(commands.uninstall, async () => (await import("./cmd/uninstall")).UninstallCommand),
    lazy(commands.db, async () => (await import("./cmd/db")).DbCommand),
    lazy(commands.debug, async () => (await import("./cmd/debug")).DebugCommand),
    lazy(commands.generate, async () => (await import("./cmd/generate")).GenerateCommand),
  ],
}

const completion = externalCommands.completion

export { registeredCommandNames }

export function commandHelp() {
  const lines: string[] = []
  for (const [title, commands] of Object.entries(groups)) {
    lines.push("", localized(title))
    for (const { command, describe } of commands)
      lines.push("  " + String(command).padEnd(33) + localized(command.split(" ")[0]!, describe))
  }
  lines.push("  " + completion.command.padEnd(33) + localized("completion", completion.describe))
  return lines.join("\n")
}

export function registerCommands(
  cli: Argv,
  completing: boolean,
  activate: (options: Record<string, unknown>, command: string) => Promise<void>,
) {
  if (completing) {
    cli.completion(completion.command, completion.describe)
  } else {
    cli.command({
      command: completion.command,
      describe: false,
      builder(parser) {
        return parser
          .usage("$0 " + completion.command + "\n\n" + localized("completion", completion.describe))
          .strict()
          .check((argv) => {
            if (argv._.length > 1) {
              throw new Error(`Unknown argument: ${String(argv._[1])}`)
            }
            return true
          })
      },
      handler() {
        cli.showCompletionScript()
      },
    })
  }
  cli.command({
    command: commands.interactive.command,
    describe: false,
    async builder(parser) {
      const { executionOptions, sessionOptions } = await import("./cmd/run")
      return executionOptions(parser)
        .positional("prompt", { type: "string", array: true, default: [] })
        .option("print", sessionOptions.print)
        .option("strict-command", {
          type: "boolean",
          default: false,
          describe: local(
            "reject unregistered subcommands instead of dispatching positional words as a prompt",
            "拒绝未注册子命令，不作为提示词执行",
          ),
        })
        .middleware((options) => activate(options, "interactive"))
    },
    async handler(options) {
      const { interactive } = await import("./cmd/interactive")
      await interactive(options)
    },
  })
  for (const { command, describe, load } of Object.values(groups).flat()) {
    cli.command({
      command,
      aliases: command === commands.run.command ? ["exec"] : [],
      describe: completing && localized(command.split(" ")[0]!, describe),
      async builder(parser) {
        const descriptor = await load()
        parser.usage("$0 " + command + "\n\n" + localized(command.split(" ")[0]!, describe))
        if (typeof descriptor.builder === "function") await descriptor.builder(parser)
        // .check() is middleware too. Register activation last so rejected
        // invocations never initialize logging, proxies or the runtime.
        parser.middleware((options) => activate(options, command.split(" ")[0]!))
        return parser
      },
      async handler(options) {
        const descriptor = await load()
        await descriptor.handler(options)
      },
    })
  }
}
