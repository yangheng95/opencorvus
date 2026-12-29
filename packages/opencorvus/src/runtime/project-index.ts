import fs from "node:fs/promises"
import path from "node:path"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { isCompiledBinaryRuntime } from "./compiled-binary"

export const ProjectIndexUnavailableError = NamedError.create(
  "ProjectIndexUnavailableError",
  z.object({
    message: z.string(),
    path: z.string(),
    hint: z.string().optional(),
  }),
)

export function projectIndexExecutableName(platform: string = process.platform): string {
  return platform === "win32" || platform.startsWith("windows")
    ? "opencorvus-project-index.exe"
    : "opencorvus-project-index"
}

export function projectIndexSourceDirectory(): string {
  return path.resolve(import.meta.dir, "../../native/project-index")
}

export function sourceProjectIndexExecutable(platform: string = process.platform): string {
  return path.join(projectIndexSourceDirectory(), "target", "release", projectIndexExecutableName(platform))
}

export async function resolveProjectIndexRuntime(input: {
  execPath?: string
  platform?: string
  compiled?: boolean
  env?: NodeJS.ProcessEnv
} = {}): Promise<string> {
  const env = input.env ?? process.env
  const configured = env.OPENCORVUS_PROJECT_INDEX?.trim()
  if (configured) {
    const resolved = path.resolve(configured)
    if ((await fs.stat(resolved).catch(() => undefined))?.isFile()) return resolved
    throw new ProjectIndexUnavailableError({
      message: `Configured OPENCORVUS_PROJECT_INDEX runtime is missing at ${resolved}.`,
      path: resolved,
      hint: "Point OPENCORVUS_PROJECT_INDEX to an existing opencorvus-project-index executable or unset it.",
    })
  }
  const compiled = input.compiled ?? isCompiledBinaryRuntime()
  const platform = input.platform ?? process.platform
  const filename = compiled
    ? path.join(path.dirname(input.execPath ?? process.execPath), "bin", projectIndexExecutableName(platform))
    : sourceProjectIndexExecutable(platform)
  if ((await fs.stat(filename).catch(() => undefined))?.isFile()) return filename
  const hint = compiled
    ? undefined
    : "Run bun run --cwd packages/opencorvus prepare:project-index first or set OPENCORVUS_PROJECT_INDEX."
  throw new ProjectIndexUnavailableError({
    message: `Project index runtime is missing at ${filename}.${hint ? ` ${hint}` : ""}`,
    path: filename,
    ...(hint ? { hint } : {}),
  })
}
