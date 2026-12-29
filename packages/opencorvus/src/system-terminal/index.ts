import { NamedError } from "@opencorvus-ai/util/error"
import { launchDetached, LaunchReceipt, type CommandSpec } from "./launch"
import z from "zod"
import { Plugin } from "@/plugin"
import { TerminalProfile } from "@/system-terminal/profile"
import { unwrapCommandQuotes } from "@/util/command"
import { resolveExecutableFile } from "@/util/which"

export namespace SystemTerminal {
  export const ConfigError = NamedError.create(
    "SystemTerminalConfigError",
    z.object({
      message: z.string(),
    }),
  )

  export const OpenInput = z
    .object({
      cwd: z.string().min(1),
      profileID: z.string().min(1).optional(),
    })
    .strict()
  export type OpenInput = z.infer<typeof OpenInput>

  export const OpenResponse = LaunchReceipt
  export type OpenResponse = LaunchReceipt

  export interface BuildOptions {
    platform: NodeJS.Platform
    cwd: string
    terminalApp: string
    profile?: Pick<TerminalProfile.Resolved, "command" | "args" | "icon">
    command?: string
    args?: string[]
    keepOpen?: boolean
    defaultShell?: string
  }

  function resolveExecutable(command: string): string {
    const resolved = resolveExecutableFile(command)
    if (!resolved) {
      throw new ConfigError({ message: `System terminal executable is not an executable file: ${command}` })
    }
    return resolved
  }

  function terminalApp(): string {
    const configured = process.env.OPENCORVUS_SYSTEM_TERMINAL_BIN?.trim()
    if (configured) return resolveExecutable(configured)
    if (process.platform === "win32") return resolveExecutable(process.env.ComSpec?.trim() || "cmd.exe")
    if (process.platform === "darwin") return resolveExecutable("/usr/bin/osascript")
    return resolveExecutable("x-terminal-emulator")
  }

  async function validateCwd(cwd: string): Promise<string> {
    try {
      return await TerminalProfile.validateCwd(cwd)
    } catch (error) {
      if (error instanceof TerminalProfile.ConfigError) {
        throw new ConfigError({ message: error.data.message })
      }
      throw error
    }
  }

  async function resolveProfile(profileID: string): Promise<TerminalProfile.Resolved> {
    try {
      return await TerminalProfile.resolve(profileID)
    } catch (error) {
      if (error instanceof TerminalProfile.ConfigError) {
        throw new ConfigError({ message: error.data.message })
      }
      throw error
    }
  }

  function shellQuote(value: string): string {
    if (value.includes("\0")) {
      throw new ConfigError({ message: "System terminal shell argument cannot contain NUL bytes" })
    }
    return `'${value.replaceAll("'", "'\"'\"'")}'`
  }

  function powerShellQuote(value: string): string {
    if (value.includes("\0")) {
      throw new ConfigError({ message: "System terminal PowerShell argument cannot contain NUL bytes" })
    }
    return `'${value.replaceAll("'", "''")}'`
  }

  function cmdQuote(value: string): string {
    if (value.includes("\0") || value.includes("\r") || value.includes("\n")) {
      throw new ConfigError({
        message: "System terminal cmd.exe argument cannot contain NUL or newline characters",
      })
    }
    const escaped = value.replaceAll("^", "^^").replaceAll("%", "%%").replaceAll("!", "^!").replaceAll('"', '""')
    return `"${escaped}"`
  }

  function appleScriptString(value: string): string {
    if (value.includes("\0")) {
      throw new ConfigError({ message: "System terminal AppleScript argument cannot contain NUL bytes" })
    }
    return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\r", "\\r").replaceAll("\n", "\\n")}"`
  }

  function interactiveShellArgv(options: BuildOptions): string[] {
    if (options.profile) return [unwrapCommandQuotes(options.profile.command), ...options.profile.args]
    return [options.defaultShell?.trim() || process.env.SHELL?.trim() || "sh"]
  }

  function commandArgv(options: BuildOptions): string[] {
    if (options.command) return [unwrapCommandQuotes(options.command), ...(options.args ?? [])]
    if (options.profile) return [unwrapCommandQuotes(options.profile.command), ...options.profile.args]
    return []
  }

  function windowsInteractiveArgv(options: BuildOptions): string[] {
    if (options.profile) return [unwrapCommandQuotes(options.profile.command), ...options.profile.args]
    return [options.defaultShell ?? "cmd.exe", "/k"]
  }

  function cmdCommandLine(argv: string[]): string {
    return argv.map(cmdQuote).join(" ")
  }

  function windowsConsoleLauncher(options: BuildOptions, target: CommandSpec): CommandSpec {
    // cmd /k already has a verbatim, double-quoted command line.
    const args = target.windowsVerbatimArguments
      ? [...target.args.slice(0, -1).map(cmdQuote), target.args.at(-1)!]
      : target.args.map(cmdQuote)
    const line = [cmdQuote(target.command), ...args].join(" ")
    return {
      command: unwrapCommandQuotes(options.terminalApp),
      args: ["/d", "/s", "/c", `"start "" /D ${cmdQuote(options.cwd)} ${line}"`],
      windowsVerbatimArguments: true,
    }
  }

  function shellLine(options: BuildOptions): string {
    const argv = commandArgv(options)
    const prefix = `cd ${shellQuote(options.cwd)}`
    if (argv.length === 0) return `${prefix}; exec ${interactiveShellArgv(options).map(shellQuote).join(" ")}`
    const command = argv.map(shellQuote).join(" ")
    if (options.keepOpen) {
      return `${prefix} && ${command}; exec ${[...interactiveShellArgv(options), "-i"].map(shellQuote).join(" ")}`
    }
    return `${prefix}; exec ${command}`
  }

  function windowsExternalCommandSpec(options: BuildOptions, argv: string[]): CommandSpec {
    if (!options.profile) {
      throw new ConfigError({ message: "System terminal profile is required to open a command" })
    }
    const profileCommand = unwrapCommandQuotes(options.profile.command)
    if (options.profile.icon === "powershell") {
      const command = `& ${argv.map(powerShellQuote).join(" ")}`
      return {
        command: profileCommand,
        args: [...options.profile.args, "-Command", command],
      }
    }
    if (options.profile.icon === "bash") {
      return {
        command: profileCommand,
        args: [...options.profile.args, "-lc", shellLine({ ...options, keepOpen: true })],
      }
    }
    return {
      command: profileCommand,
      args: [...options.profile.args, "/d", "/s", "/k", `"${cmdCommandLine(argv)}"`],
      windowsVerbatimArguments: true,
    }
  }

  export function buildCommand(options: BuildOptions): CommandSpec {
    const argv = commandArgv(options)
    if (options.platform === "win32") {
      if (options.command) {
        return windowsExternalCommandSpec(options, argv)
      }
      const [command, ...args] = windowsInteractiveArgv(options)
      return windowsConsoleLauncher(options, { command, args })
    }

    if (options.platform === "darwin") {
      const script = [
        'tell application "Terminal"',
        "activate",
        `do script ${appleScriptString(shellLine(options))}`,
        "end tell",
      ].join("\n")
      return { command: options.terminalApp, args: ["-e", script] }
    }

    return {
      command: options.terminalApp,
      args: ["-e", "sh", "-lc", shellLine(options)],
    }
  }

  async function launch(options: BuildOptions & { profile?: TerminalProfile.Resolved }): Promise<OpenResponse> {
    const { cwd, profile, platform } = options
    const { env } = await Plugin.trigger("shell.env", { cwd }, { env: {} })
    const windows = platform === "win32"
    const [command, ...args] = options.command ? commandArgv(options)
      : windows ? windowsInteractiveArgv(options) : interactiveShellArgv(options)
    const environment = TerminalProfile.environment(profile, env)
    if (windows) environment.BUN_BE_BUN = "1"
    // Windows batch programs are executed by their command interpreter.
    // Keep the resolved program and its arguments in the existing cmd encoder.
    const target = windows && /\.(?:cmd|bat)$/i.test(command)
      ? {
          command: resolveExecutable(process.env.ComSpec?.trim() || "cmd.exe"),
          args: ["/d", "/s", "/c", `"${cmdCommandLine([command, ...args])}"`],
          windowsVerbatimArguments: true,
        }
      : { command, args }
    return launchDetached({
      cwd,
      env: environment,
      target,
      waitForLauncherExit: platform === "darwin" || windows,
      launcher(adapter) {
        // Terminal.app does not inherit the environment of osascript.
        const runtime = windows ? adapter : {
          command: "/usr/bin/env",
          args: ["BUN_BE_BUN=1", adapter.command, ...adapter.args],
        }
        if (options.command) {
          const spec = buildCommand({ ...options, ...runtime })
          if (!windows) return spec
          // Give the selected profile a real console before starting its foreground command.
          return windowsConsoleLauncher(options, spec)
        }
        return buildCommand({ ...options, profile: { ...runtime, icon: "terminal" } })
      },
    })
  }

  export async function open(input: OpenInput): Promise<OpenResponse> {
    const cwd = await validateCwd(input.cwd)
    const profile = input.profileID ? await resolveProfile(input.profileID) : undefined
    return launch({
      platform: process.platform,
      cwd,
      terminalApp: terminalApp(),
      profile,
      defaultShell: profile ? undefined : resolveExecutable(
        process.platform === "win32" ? process.env.ComSpec?.trim() || "cmd.exe" : process.env.SHELL?.trim() || "sh",
      ),
    })
  }

  export async function openCommand(input: {
    cwd: string
    terminalProfileID: string
    command: string
    args?: string[]
  }): Promise<OpenResponse> {
    const cwd = await validateCwd(input.cwd)
    const profile = await resolveProfile(input.terminalProfileID)
    return launch({
      platform: process.platform,
      cwd,
      terminalApp: terminalApp(),
      profile,
      command: input.command,
      args: input.args ?? [],
      keepOpen: true,
    })
  }
}
