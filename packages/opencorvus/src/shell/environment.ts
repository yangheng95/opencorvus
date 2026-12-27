import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { resolveOpenCorvusRuntimePaths } from "@opencorvus-ai/util/runtime-paths"

const FORBIDDEN_ENVIRONMENT_KEYS = new Set([
  "LD_PRELOAD",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_FORCE_FLAT_NAMESPACE",
])

const SERVER_AUTH_KEYS = new Set(["OPENCORVUS_SERVER_PASSWORD", "OPENCORVUS_SERVER_USERNAME"])

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const upper = key.toUpperCase()
  for (const [name, value] of Object.entries(env)) {
    if (name.toUpperCase() === upper) return value
  }
  return undefined
}

/**
 * Windows PowerShell resolves its default ModuleAnalysisCache beneath
 * `SpecialFolder.LocalApplicationData`. Under an isolated USERPROFILE lacking
 * `AppData\Local`, that known folder resolves to an empty string and PowerShell
 * writes `Microsoft\Windows\PowerShell\ModuleAnalysisCache` directly into the
 * current working directory (polluting the user's open Git repository).
 * Redirect the cache to OpenCorvus's managed cache directory whenever the
 * caller has not set `PSModuleAnalysisCachePath` and `AppData\Local` is absent.
 */
export function windowsPowerShellCacheEnv(
  currentEnv: NodeJS.ProcessEnv,
  options?: { platform?: NodeJS.Platform; hasLocalAppData?: (localAppDataDir: string) => boolean },
): Record<string, string> {
  const platform = options?.platform ?? process.platform
  if (platform !== "win32") return {}
  const existing = readEnvCaseInsensitive(currentEnv, "PSModuleAnalysisCachePath")?.trim()
  if (existing) return {}
  const userProfile = readEnvCaseInsensitive(currentEnv, "USERPROFILE")?.trim()
  const checkExists = options?.hasLocalAppData ?? existsSync
  if (userProfile && checkExists(path.join(userProfile, "AppData", "Local"))) return {}
  const explicitCacheDir = readEnvCaseInsensitive(currentEnv, "OPENCORVUS_CACHE_DIR")?.trim()
  const home = userProfile || readEnvCaseInsensitive(currentEnv, "HOME")?.trim() || os.homedir()
  const cacheDir =
    explicitCacheDir && path.win32.isAbsolute(explicitCacheDir)
      ? explicitCacheDir
      : resolveOpenCorvusRuntimePaths({ env: currentEnv, platform: "win32", home }).cache
  return {
    PSModuleAnalysisCachePath: path.join(cacheDir, "powershell", "ModuleAnalysisCache"),
  }
}

export function envVarIdentity(name: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? name.toUpperCase() : name
}

export function sanitizeShellEnvironment(base: NodeJS.ProcessEnv, ...overrides: Record<string, string>[]) {
  const environment: NodeJS.ProcessEnv = {}
  const names = new Map<string, string>()
  for (const [index, layer] of [base, ...overrides].entries()) {
    for (const [name, value] of Object.entries(layer)) {
      const identity = envVarIdentity(name)
      if (index === 0 && SERVER_AUTH_KEYS.has(identity)) continue
      const previous = names.get(identity)
      if (previous !== undefined) delete environment[previous]
      names.set(identity, name)
      environment[name] = value
    }
  }
  // These product text pipes are decoded as UTF-8. Set only the standard-stream
  // defaults; explicit host/plugin/project choices and file I/O stay intact.
  for (const [name, value] of [
    ["PYTHONIOENCODING", "utf-8"],
    ["WSL_UTF8", "1"],
  ]) {
    const encodingName = names.get(name) ?? name
    environment[encodingName] ??= value
  }
  for (const [name, value] of Object.entries(windowsPowerShellCacheEnv(environment))) {
    const identity = name.toUpperCase()
    const actual = names.get(identity) ?? name
    names.set(identity, actual)
    environment[actual] = value
  }
  for (const key of FORBIDDEN_ENVIRONMENT_KEYS) {
    const identity = process.platform === "win32" ? key.toUpperCase() : key
    const actual = names.get(identity)
    if (actual !== undefined) {
      delete environment[actual]
      names.delete(identity)
    } else {
      delete environment[key]
    }
  }
  return environment
}

export function windowsShellInteropEnv(shell: string, currentEnv: NodeJS.ProcessEnv): Record<string, string> {
  if (process.platform !== "win32") return {}
  const base = shell.trim().replace(/^["']|["']$/g, "").split(/[\\/]/).pop()?.toLowerCase() ?? ""
  if (base === "pwsh" || base === "pwsh.exe" || base === "powershell" || base === "powershell.exe" || base === "cmd" || base === "cmd.exe") {
    return {}
  }
  const existingKeys = new Set(Object.keys(currentEnv).map((key) => key.toUpperCase()))
  const defaults: Record<string, string> = {}
  if (!existingKeys.has("MSYS_NO_PATHCONV")) defaults.MSYS_NO_PATHCONV = "1"
  if (!existingKeys.has("MSYS2_ARG_CONV_EXCL")) defaults.MSYS2_ARG_CONV_EXCL = "*"
  return defaults
}

export function forbiddenShellEnvironmentKeys() {
  return Array.from(FORBIDDEN_ENVIRONMENT_KEYS)
}
