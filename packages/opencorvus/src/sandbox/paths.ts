import fs from "node:fs"
import path from "node:path"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"

export function isSyntheticPosixPath(value: string): boolean {
  return process.platform === "win32" && value.startsWith("/") && !value.startsWith("//")
}

function joinSandboxPath(base: string, relativePart: string, forcePosixSeparators = false): string {
  if (isSyntheticPosixPath(base)) {
    return path.posix.resolve(base, relativePart.replaceAll("\\", "/"))
  }
  const normalizedRelative =
    forcePosixSeparators && process.platform !== "win32" ? relativePart.replaceAll("\\", "/") : relativePart
  return Filesystem.normalizeWindowsPath(path.resolve(base, normalizedRelative))
}

export function resolveSandboxConfiguredPath(rawPath: string, workspaceRoot: string, homeDir?: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ""
  const effectiveHome = Filesystem.windowsPath(homeDir ?? Global.Path.home)
  if (trimmed === "~") return effectiveHome
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const forcePosixSeparators = trimmed.startsWith("~\\")
    const relativePart = trimmed.slice(2).replace(/^[\\/]+/, "")
    if (!relativePart) return effectiveHome
    return joinSandboxPath(effectiveHome, relativePart, forcePosixSeparators)
  }
  const translated = Filesystem.windowsPath(trimmed)
  if (isSyntheticPosixPath(translated)) {
    return path.posix.normalize(translated)
  }
  if (path.isAbsolute(translated)) {
    return Filesystem.normalizeWindowsPath(path.resolve(translated))
  }
  const anchor = Filesystem.windowsPath(workspaceRoot)
  return joinSandboxPath(anchor, translated, false)
}

export function resolveCanonicalConfiguredPath(rawPath: string, workspaceRoot: string, homeDir?: string): string {
  const resolved = resolveSandboxConfiguredPath(rawPath, workspaceRoot, homeDir)
  if (!resolved || isSyntheticPosixPath(resolved)) return resolved
  return resolveCanonicalPathSync(resolved)
}

/**
 * Resolve a filesystem path through its nearest existing ancestor using native
 * realpath so symlinks inside the workspace cannot escape sandbox boundaries.
 */
export function resolveCanonicalPathSync(targetPath: string): string {
  const translated = Filesystem.windowsPath(targetPath)
  let current = Filesystem.normalizeWindowsPath(path.resolve(translated))
  const missingSegments: string[] = []
  while (true) {
    try {
      const real = fs.realpathSync.native(current)
      return Filesystem.normalizeWindowsPath(path.resolve(real, ...missingSegments))
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error
      }
      const parent = path.dirname(current)
      if (parent === current) return Filesystem.normalizeWindowsPath(path.resolve(translated))
      missingSegments.unshift(path.basename(current))
      current = parent
    }
  }
}

export function extractPathBasename(targetPath: string): string {
  return (targetPath.split(/[\\/]/).filter(Boolean).pop() ?? "").toLowerCase()
}

export function isProtectedDotenvPath(targetPath: string): boolean {
  const base = extractPathBasename(targetPath)
  return base === ".env" || (base.startsWith(".env.") && base !== ".env.example" && base !== ".env.sample" && base !== ".env.template")
}
