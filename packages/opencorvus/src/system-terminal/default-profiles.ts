import path from "path"
import type { Config } from "@/config/config"
import { unwrapCommandQuotes } from "@/util/command"
import { resolveExecutableFile } from "@/util/which"

type TerminalProfileIcon = "terminal" | "powershell" | "command-prompt" | "bash"

const GENERATED_TERMINAL_ENV = {
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
} as const

type PlatformScope = NodeJS.Platform | "non-win32" | "all"

interface SystemProfileDefinition {
  id: string
  label: string
  scope: PlatformScope
  commands: string[]
  args: string[]
  icon: TerminalProfileIcon
  acceptResolvedCommand?: (command: string) => boolean
}

export interface SystemProfileOptions {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  resolveCommand: (command: string, env: NodeJS.ProcessEnv) => string | undefined
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.map((value) => value?.trim()).filter((value): value is string => !!value))]
}

function windowsGitBashPathsFromRoot(root: string | undefined): string[] {
  if (!root?.trim()) return []
  return [path.win32.join(root, "bin", "bash.exe"), path.win32.join(root, "usr", "bin", "bash.exe")]
}

function windowsGitRootsFromGitCommand(command: string): string[] {
  const directory = path.win32.dirname(command)
  return uniqueStrings([path.win32.resolve(directory, ".."), path.win32.resolve(directory, "..", "..")])
}

function isGitForWindowsBashPath(command: string): boolean {
  const normalized = command.replace(/\\/g, "/").toLowerCase()
  return (
    normalized.includes("/git/") && (normalized.endsWith("/bin/bash.exe") || normalized.endsWith("/usr/bin/bash.exe"))
  )
}

function windowsGitBashCommands(options: SystemProfileOptions): string[] {
  const resolvedGitCommands = uniqueStrings(
    ["git.exe", "git"].map((command) => options.resolveCommand(command, options.env)).filter(Boolean) as string[],
  )
  const rootsFromGit = resolvedGitCommands.flatMap(windowsGitRootsFromGitCommand)
  return uniqueStrings([
    options.env.OPENCORVUS_SYSTEM_TERMINAL_GIT_BASH_BIN,
    ...rootsFromGit.flatMap(windowsGitBashPathsFromRoot),
    ...windowsGitBashPathsFromRoot(
      options.env.ProgramFiles ? path.win32.join(options.env.ProgramFiles, "Git") : undefined,
    ),
    ...windowsGitBashPathsFromRoot(
      options.env["ProgramFiles(x86)"] ? path.win32.join(options.env["ProgramFiles(x86)"], "Git") : undefined,
    ),
    ...windowsGitBashPathsFromRoot(
      options.env.LOCALAPPDATA ? path.win32.join(options.env.LOCALAPPDATA, "Programs", "Git") : undefined,
    ),
    "bash.exe",
    "bash",
  ])
}

const GENERATED_SYSTEM_PROFILE_DEFINITIONS: readonly SystemProfileDefinition[] = [
  {
    id: "powershell",
    label: "Windows PowerShell",
    scope: "win32",
    commands: ["powershell.exe", "powershell"],
    args: ["-NoLogo"],
    icon: "powershell",
  },
  {
    id: "pwsh",
    label: "PowerShell",
    scope: "win32",
    commands: ["pwsh.exe", "pwsh"],
    args: ["-NoLogo"],
    icon: "powershell",
  },
  {
    id: "cmd",
    label: "Command Prompt",
    scope: "win32",
    commands: ["cmd.exe", "cmd"],
    args: [],
    icon: "command-prompt",
  },
  {
    id: "git-bash",
    label: "Git Bash",
    scope: "win32",
    commands: [],
    args: [],
    icon: "bash",
    acceptResolvedCommand: isGitForWindowsBashPath,
  },
  {
    id: "bash",
    label: "Bash",
    scope: "non-win32",
    commands: ["bash"],
    args: [],
    icon: "bash",
  },
  {
    id: "zsh",
    label: "Zsh",
    scope: "non-win32",
    commands: ["zsh"],
    args: [],
    icon: "terminal",
  },
  {
    id: "fish",
    label: "Fish",
    scope: "non-win32",
    commands: ["fish"],
    args: [],
    icon: "terminal",
  },
]

function definitionAppliesToPlatform(scope: PlatformScope, platform: NodeJS.Platform): boolean {
  if (scope === "all") return true
  if (scope === "non-win32") return platform !== "win32"
  return scope === platform
}

function systemProfileDefinitions(options: SystemProfileOptions): SystemProfileDefinition[] {
  return GENERATED_SYSTEM_PROFILE_DEFINITIONS.filter((definition) =>
    definitionAppliesToPlatform(definition.scope, options.platform),
  ).map((definition) => {
    if (definition.id === "cmd") {
      return {
        ...definition,
        commands: uniqueStrings([options.env.ComSpec, ...definition.commands]),
      }
    }
    if (definition.id === "git-bash") {
      return {
        ...definition,
        commands: windowsGitBashCommands(options),
      }
    }
    const shell = unwrapCommandQuotes(options.env.SHELL ?? "")
    if (shell && path.posix.basename(shell) === definition.id) {
      return { ...definition, commands: uniqueStrings([shell, ...definition.commands]) }
    }
    return { ...definition }
  })
}

export function createSystemTerminalProfileConfig(options: SystemProfileOptions): Config.Terminal | undefined {
  const profiles: Record<string, Config.TerminalProfile> = {}
  for (const definition of systemProfileDefinitions(options)) {
    const command = definition.commands
      .map((command) => options.resolveCommand(command, options.env))
      .find(
        (resolved) => !!resolved && (!definition.acceptResolvedCommand || definition.acceptResolvedCommand(resolved)),
      )
    if (!command) continue
    profiles[definition.id] = {
      label: definition.label,
      command,
      args: definition.args,
      env: { ...GENERATED_TERMINAL_ENV },
      icon: definition.icon,
    }
  }
  const defaultProfileID = profiles.powershell ? "powershell" : Object.keys(profiles)[0]
  if (!defaultProfileID) return
  return {
    default_profile_id: defaultProfileID,
    profiles,
  }
}

export function setupDefaultTerminalProfiles(): Config.Terminal | undefined {
  return createSystemTerminalProfileConfig({
    platform: process.platform,
    env: process.env,
    resolveCommand: resolveExecutableFile,
  })
}

/**
 * Single source of truth for merging a user-supplied terminal configuration
 * with system-discovered default profiles. When `profiles` is omitted (for
 * example `{ default_profile_id: "cmd" }`), system defaults remain populated
 * and the requested `default_profile_id` selects from them.
 */
export function resolveEffectiveTerminalConfig(
  configured?: Config.Terminal,
  defaults: Config.Terminal | undefined = setupDefaultTerminalProfiles(),
): Config.Terminal | undefined {
  if (!configured) return defaults
  if (configured.profiles !== undefined) return configured
  if (!defaults) return configured
  return {
    ...defaults,
    ...(configured.default_profile_id !== undefined ? { default_profile_id: configured.default_profile_id } : {}),
  }
}

export type TerminalRegistryInspection =
  | {
      ok: true
      defaultProfileID: string
      profiles: Record<string, Config.TerminalProfile>
    }
  | {
      ok: false
      message: string
    }

export function inspectTerminalConfigRegistry(
  configured?: Config.Terminal,
  defaults?: Config.Terminal,
): TerminalRegistryInspection {
  const terminal = resolveEffectiveTerminalConfig(configured, defaults)
  if (!terminal?.profiles || Object.keys(terminal.profiles).length === 0) {
    return { ok: false, message: "Terminal profiles are not configured" }
  }
  if (!terminal.default_profile_id || !terminal.default_profile_id.trim()) {
    return { ok: false, message: "Terminal default_profile_id is not configured" }
  }
  if (!Object.hasOwn(terminal.profiles, terminal.default_profile_id)) {
    return {
      ok: false,
      message: `Terminal default_profile_id references unknown profile: ${terminal.default_profile_id}`,
    }
  }
  const profiles: Record<string, Config.TerminalProfile> = Object.create(null)
  for (const [id, profile] of Object.entries(terminal.profiles)) {
    if (!id.trim()) {
      return { ok: false, message: "Terminal profile id must not be empty or whitespace" }
    }
    profiles[id] = profile
  }
  return { ok: true, defaultProfileID: terminal.default_profile_id, profiles }
}
