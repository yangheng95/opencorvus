import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import path from "path"
import { ProjectInstanceContext } from "../project/instance-context"
import { ConfigPaths } from "./paths"
import { Filesystem } from "@/util/filesystem"
import { currentProjectState } from "./peers"
import { type Source } from "./schema"
import { mergeOverlay } from "./overlay"
import { loadState } from "./project"
import { globalConfigFile } from "./core"
import { withConfigGenerationRead } from "./generation"
import { assertGlobalConfigFile } from "./global"
import { parseEffectiveConfig, parseSourceLayer } from "./parse"

export async function get() {
  return (await currentProjectState()).config
}

export async function snapshotForProject(directory: string, globalConfigOverride?: Source) {
  const resolvedDirectory = Filesystem.resolve(directory)
  const { Project } = await import("@/project/project")
  const worktree = await SkillReadDiagnostics.phase("config.snapshot.worktree", () =>
    Project.worktreeBoundary(resolvedDirectory),
  )
  return mergeOverlay((await readOnlyProjectSnapshot(resolvedDirectory, worktree, globalConfigOverride)).config, {})
}

export async function readOnlyProjectSnapshot(directory: string, worktree: string, globalConfigOverride?: Source) {
  return loadState({
    readOnly: true,
    directory,
    worktree,
    globalFileOverride: globalConfigOverride
      ? { filepath: globalConfigFile(), config: globalConfigOverride }
      : undefined,
  })
}

/** Returns only the project-owned writable config, without inherited global values. */
export async function getProject() {
  return withConfigGenerationRead(
    async () => (await loadState({ readOnly: true, inspectProjectSource: true })).projectSource,
  )
}

export async function resolveProjectCandidate(projectConfig: Source) {
  return (
    await loadState({
      readOnly: true,
      projectFileOverride: {
        filepath: projectConfigFile(),
        config: projectConfig,
      },
    })
  ).config
}

export async function resolveGlobalCandidate(globalConfig: Source) {
  const target = await assertGlobalConfigFile()
  return parseEffectiveConfig(parseSourceLayer(globalConfig, target), target)
}

export function projectConfigDirectory() {
  return path.join(ProjectInstanceContext.use().directory, ".opencorvus")
}

export function projectConfigFile() {
  return ConfigPaths.projectFile(ProjectInstanceContext.use().directory)
}

export async function resolveMcpConfigFile(input: { baseDirectory: string; worktree?: string; global?: boolean }) {
  if (input.global) return ConfigPaths.assertCanonicalDirectory(input.baseDirectory, ["config.json"])
  if (!input.worktree) {
    throw new Error("Project MCP config resolution requires the project worktree")
  }
  return ConfigPaths.assertCanonicalProject(input.baseDirectory, input.worktree)
}

export async function assertCanonicalProjectConfig() {
  const context = ProjectInstanceContext.use()
  return ConfigPaths.assertCanonicalProject(context.directory, context.worktree)
}
