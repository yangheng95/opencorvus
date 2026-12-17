import path from "node:path"
import z from "zod"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"

export const ExternalSkillEcosystem = z.enum(["agents", "claude", "codex", "dsh"])
export type ExternalSkillEcosystem = z.infer<typeof ExternalSkillEcosystem>

export const EXTERNAL_PROJECT_DIRS = [".agents", ".claude", ".codex", ".dsh"] as const

export function expandHomePath(rawPath: string, home = Global.Path.home): string {
  const trimmed = rawPath.trim()
  if (trimmed === "~") return home
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(home, trimmed.slice(2))
  }
  return trimmed
}

export function resolveExternalEnvHome(
  envVarName: string,
  defaultSubdir: string,
  env: NodeJS.ProcessEnv = process.env,
  home = Global.Path.home,
): string {
  const configured = env[envVarName]?.trim()
  if (configured) {
    const expanded = expandHomePath(configured, home)
    return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(home, expanded)
  }
  return path.resolve(home, defaultSubdir)
}

export function codexHome(env: NodeJS.ProcessEnv = process.env, home = Global.Path.home): string {
  return resolveExternalEnvHome("CODEX_HOME", ".codex", env, home)
}

export function dshHome(env: NodeJS.ProcessEnv = process.env, home = Global.Path.home): string {
  return resolveExternalEnvHome("DSH_HOME", ".dsh", env, home)
}

export function dshAgentsHome(env: NodeJS.ProcessEnv = process.env, home = Global.Path.home): string {
  return resolveExternalEnvHome("DSH_AGENTS_HOME", ".agents", env, home)
}

export function claudeHome(home = Global.Path.home): string {
  return path.resolve(home, ".claude")
}

export function ecosystemForDirectoryName(dirName: string): ExternalSkillEcosystem | undefined {
  switch (dirName.toLowerCase()) {
    case ".agents":
      return "agents"
    case ".claude":
      return "claude"
    case ".codex":
      return "codex"
    case ".dsh":
      return "dsh"
    default:
      return undefined
  }
}

export function inferExternalEcosystemFromPath(
  filePath: string,
  env: NodeJS.ProcessEnv = process.env,
  home = Global.Path.home,
): ExternalSkillEcosystem | undefined {
  const resolved = path.resolve(filePath)
  const roots: ReadonlyArray<{ dir: string; ecosystem: ExternalSkillEcosystem }> = [
    { dir: dshAgentsHome(env, home), ecosystem: "agents" },
    { dir: claudeHome(home), ecosystem: "claude" },
    { dir: codexHome(env, home), ecosystem: "codex" },
    { dir: dshHome(env, home), ecosystem: "dsh" },
  ]
  for (const root of roots) {
    if (Filesystem.contains(root.dir, resolved)) return root.ecosystem
  }
  const normalized = resolved.replaceAll("\\", "/")
  for (const segment of normalized.split("/").toReversed()) {
    const matched = ecosystemForDirectoryName(segment)
    if (matched) return matched
  }
  return undefined
}

export function isExternalSkillLocation(
  targetPath: string,
  env: NodeJS.ProcessEnv = process.env,
  home = Global.Path.home,
): boolean {
  if (inferExternalEcosystemFromPath(targetPath, env, home) !== undefined) return true
  const normalized = path.resolve(targetPath).replaceAll("\\", "/")
  return (
    normalized.includes("/.opencorvus/skill/") ||
    normalized.includes("/.opencorvus/skills/") ||
    normalized.endsWith("/.opencorvus/skill") ||
    normalized.endsWith("/.opencorvus/skills")
  )
}
