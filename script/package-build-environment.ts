import path from "node:path"
import fs from "node:fs/promises"
import os from "node:os"
import { prepareTestProcessSupervisor } from "../packages/opencorvus/script/prepare-test-process-supervisor"
import { initializeOpenCorvusRuntimeDirectories } from "../packages/util/src/runtime-directories"
import { resolveOpenCorvusRuntimePaths } from "../packages/util/src/runtime-paths"

export const PACKAGE_RUNTIME_RELATIVE_PATH = path.join(".scratch", "package-runtime")

export interface PublicRuntimePackageBuildCommand {
  label: string
  cwd: string
  argv: string[]
}

export function publicRuntimePackageBuildCommands(repoRoot: string): PublicRuntimePackageBuildCommand[] {
  return [
    {
      label: "Util build",
      cwd: path.join(repoRoot, "packages", "util"),
      argv: ["bun", "run", "build"],
    },
    {
      label: "SDK build",
      cwd: repoRoot,
      argv: ["bun", "packages/sdk/js/script/build.ts"],
    },
    {
      label: "Plugin build",
      cwd: path.join(repoRoot, "packages", "plugin"),
      argv: ["bun", "run", "build"],
    },
  ]
}

async function preparePackageRuntimePaths(repoRoot: string, baseEnv: NodeJS.ProcessEnv) {
  // Runtime overrides belong to the application. Build-time module evaluation
  // and child processes always own this repository-local validation root.
  const root = path.join(path.resolve(repoRoot), PACKAGE_RUNTIME_RELATIVE_PATH)
  const paths = resolveOpenCorvusRuntimePaths({
    env: baseEnv,
    platform: process.platform,
    home: path.resolve(repoRoot),
    root,
  })
  await initializeOpenCorvusRuntimeDirectories(paths)
  return paths
}

export async function preparePackageBuildEnvironment(
  repoRoot: string,
  baseEnv: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const paths = await preparePackageRuntimePaths(repoRoot, baseEnv)
  // Source generators launch supervised commands before the packaged helper is built.
  const supervisor = baseEnv.OPENCORVUS_PROCESS_SUPERVISOR || prepareTestProcessSupervisor()
  return {
    ...baseEnv,
    ...(supervisor ? { OPENCORVUS_PROCESS_SUPERVISOR: supervisor } : {}),
    OPENCORVUS_HOME: paths.root,
    TEMP: paths.temporary,
    TMP: paths.temporary,
    TMPDIR: paths.temporary,
  }
}

export async function withPackageQualificationWorkspace<T>(
  repoRoot: string,
  prefix: string,
  run: (directory: string) => Promise<T>,
): Promise<T> {
  if (!prefix || path.basename(prefix) !== prefix) throw new TypeError("Qualification prefix must be a filename")
  const temporaryRoot = await fs.realpath(os.tmpdir())
  const directory = await fs.realpath(await fs.mkdtemp(path.join(temporaryRoot, prefix)))
  if (path.dirname(directory) !== temporaryRoot) throw new Error("Qualification workspace left its temporary root")
  let completed = false
  try {
    const result = await run(directory)
    completed = true
    return result
  } finally {
    if (completed) await fs.rm(directory, { recursive: true, force: true })
    else {
      console.error(`[package-qualification] Retained failed execution evidence: ${directory}`)
      try {
        const paths = await preparePackageRuntimePaths(repoRoot, process.env)
        const snapshot = await fs.mkdtemp(path.join(paths.temporary, prefix))
        await fs.cp(directory, path.join(snapshot, "workspace"), { recursive: true, errorOnExist: true, force: false })
        console.error(`[package-qualification] Retained failure snapshot: ${snapshot}`)
      } catch (error) {
        console.error("[package-qualification] Failure snapshot could not be saved; original evidence retained", error)
      }
    }
  }
}
