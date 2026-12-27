import { sanitizeShellEnvironment } from "@/shell/environment"
import { NamedError } from "@opencorvus-ai/util/error"
import { existsSync } from "fs"
import fs from "fs/promises"
import os from "os"
import path from "path"
import z from "zod"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { which } from "@/util/which"
import {
  createSystemTerminalProfileConfig,
  setupDefaultTerminalProfiles,
  type SystemProfileOptions,
} from "./default-profiles"

export namespace TerminalProfile {
  export const ConfigError = NamedError.create(
    "TerminalProfileConfigError",
    z.object({
      message: z.string(),
    }),
  )

  export interface Resolved {
    id: string
    label: string
    command: string
    args: string[]
    env: Record<string, string>
    icon: Icon
  }

  export const Icon = z.enum(["terminal", "powershell", "command-prompt", "bash"])
  export type Icon = z.infer<typeof Icon>

  export const PublicInfo = z
    .object({
      id: z.string().min(1),
      label: z.string().min(1),
      icon: Icon,
      available: z.boolean().optional(),
      unavailableReason: z.string().min(1).optional(),
    })
    .meta({ ref: "TerminalProfile" })

  export type PublicInfo = z.infer<typeof PublicInfo>

  export const ListResponse = z
    .object({
      defaultProfileID: z.string().min(1),
      profiles: z.array(PublicInfo),
    })
    .meta({ ref: "TerminalProfileList" })

  export type ListResponse = z.infer<typeof ListResponse>

  export async function validateCwd(cwd: string): Promise<string> {
    if (!path.isAbsolute(cwd)) {
      throw new ConfigError({ message: `Terminal cwd must be absolute: ${cwd}` })
    }
    const rootRealPath = await fs.realpath(Instance.directory)
    let candidateRealPath: string
    try {
      candidateRealPath = await fs.realpath(cwd)
    } catch {
      throw new ConfigError({ message: `Terminal cwd does not exist or is inaccessible: ${cwd}` })
    }
    let stat: Awaited<ReturnType<typeof fs.stat>>
    try {
      stat = await fs.stat(candidateRealPath)
    } catch {
      throw new ConfigError({ message: `Terminal cwd does not exist or is inaccessible: ${cwd}` })
    }
    if (!stat.isDirectory()) {
      throw new ConfigError({ message: `Terminal cwd must be a directory: ${cwd}` })
    }
    if (!Filesystem.contains(rootRealPath, candidateRealPath)) {
      throw new ConfigError({
        message: `Terminal cwd ${cwd} must be inside project directory ${Instance.directory}`,
      })
    }
    return Filesystem.normalizeWindowsPath(candidateRealPath)
  }

  function resolveCommand(command: string): string {
    if (path.isAbsolute(command)) {
      if (!existsSync(command)) {
        throw new ConfigError({ message: `Terminal profile command does not exist: ${command}` })
      }
      return command
    }

    const resolved = which(command)
    if (!resolved) {
      throw new ConfigError({ message: `Terminal profile command is not resolvable: ${command}` })
    }
    return resolved
  }

  function configuredProfileIcon(profile: Config.TerminalProfile): Icon {
    return profile.icon ?? "terminal"
  }

  async function declaredRegistry(): Promise<{ defaultProfileID: string; profiles: Record<string, Config.TerminalProfile> }> {
    const config = await Config.get()
    const configured = config.terminal
    const terminal =
      configured?.profiles && Object.keys(configured.profiles).length > 0
        ? configured
        : configured?.default_profile_id
          ? configured
          : setupDefaultProfile()
    if (!terminal?.profiles || Object.keys(terminal.profiles).length === 0) {
      throw new ConfigError({ message: "Terminal profiles are not configured" })
    }
    if (!terminal.default_profile_id || !terminal.default_profile_id.trim()) {
      throw new ConfigError({ message: "Terminal default_profile_id is not configured" })
    }
    if (!Object.hasOwn(terminal.profiles, terminal.default_profile_id)) {
      throw new ConfigError({
        message: `Terminal default_profile_id references unknown profile: ${terminal.default_profile_id}`,
      })
    }

    const profiles: Record<string, Config.TerminalProfile> = Object.create(null)
    for (const [id, profile] of Object.entries(terminal.profiles)) {
      if (!id.trim()) {
        throw new ConfigError({ message: "Terminal profile id must not be empty or whitespace" })
      }
      profiles[id] = profile
    }
    return { defaultProfileID: terminal.default_profile_id, profiles }
  }

  export function environment(profile?: Resolved, overrides: Record<string, string> = {}) {
    return sanitizeShellEnvironment(process.env, overrides, profile?.env ?? {})
  }

  export async function resolve(profileID: string): Promise<Resolved> {
    const { profiles } = await declaredRegistry()
    const profile = Object.hasOwn(profiles, profileID) ? profiles[profileID] : undefined
    if (!profile) {
      throw new ConfigError({ message: `Unknown terminal profile: ${profileID}` })
    }
    return {
      id: profileID,
      label: profile.label,
      command: resolveCommand(profile.command),
      args: [...profile.args],
      env: { ...profile.env },
      icon: configuredProfileIcon(profile),
    }
  }

  export async function list(): Promise<ListResponse> {
    const result = await declaredRegistry()
    return {
      defaultProfileID: result.defaultProfileID,
      profiles: Object.entries(result.profiles).map(([id, profile]) => {
        try {
          resolveCommand(profile.command)
          return {
            id,
            label: profile.label,
            icon: configuredProfileIcon(profile),
          }
        } catch (error) {
          return {
            id,
            label: profile.label,
            icon: configuredProfileIcon(profile),
            available: false,
            unavailableReason: error instanceof ConfigError ? error.data.message : String(error),
          }
        }
      }),
    }
  }

  export function createSystemTerminalProfilesForTest(options: SystemProfileOptions): Config.Terminal | undefined {
    return createSystemTerminalProfileConfig(options)
  }

  export function setupDefaultProfile(): Config.Terminal | undefined {
    return setupDefaultTerminalProfiles()
  }

  export async function ensureProjectDefaultProfile(): Promise<void> {
    const config = await Config.get()
    if (
      (config.terminal?.profiles && Object.keys(config.terminal.profiles).length > 0) ||
      config.terminal?.default_profile_id
    ) {
      return
    }

    const terminal = setupDefaultProfile()
    if (!terminal) {
      throw new ConfigError({
        message: `Cannot initialize terminal profile: ${os.platform()} has no configured system shell`,
      })
    }
  }
}
