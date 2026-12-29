import { configEffects } from "@/application/execution"
import path from "path"
import { isDeepStrictEqual } from "node:util"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import type { LocalEnvironment } from "./schema"
import fs from "fs/promises"
import { Flag } from "../flag/flag"
import { ProjectInstanceContext } from "../project/instance-context"
import { configGenerationOwner, ConfigGenerationReentrantMutationError, withConfigGenerationWrite } from "./generation"
import { type ProjectMergePatch, TestHooks, ProjectConfigCommittedReconcileError } from "./core"
import { type Source, Info, assertProjectOwnedConfigSource } from "./schema"
import { assertCanonicalProjectConfig, resolveProjectCandidate, get } from "./read"
import { writeConfigFile } from "./file"
import { state, settleProjectRuntimeTransition, currentProjectState, runtimeConfigsEqual } from "./peers"
import { resetProjectState } from "./project"
import { global } from "./global"
import { envVarIdentity } from "@/shell/environment"

// Catalog/reference readers may read Config while retaining their owners.
// A writer must acquire those owners before excluding Config readers, or a
// Skill projection and a concurrent Project initialization form a cycle.
export async function withConfigMutationAuthority<T>(mutate: () => Promise<T>): Promise<T> {
  if (configGenerationOwner.getStore()?.active) throw new ConfigGenerationReentrantMutationError()
  return withMutationOwner(() => withConfigGenerationWrite(mutate))
}

/** Own one complete configuration mutation, including staged effects that
 * precede the actual file writer. Generation writes remain the writer's job. */
export async function withMutationOwner<T>(mutate: () => Promise<T>): Promise<T> {
  const [{ withConversationCapabilityReferenceMutation }, { withSkillCatalogMutation }, { withCatalogMutationOwner }] =
    await Promise.all([
      import("@/conversation/capability-transaction"),
      import("@/skill/reference-lock"),
      import("@/skill/publication-owner"),
    ])
  return withSkillCatalogMutation(() =>
    withConversationCapabilityReferenceMutation(() => withCatalogMutationOwner(mutate)),
  )
}

export const ProjectConfigDisabledError = NamedError.create(
  "ProjectConfigDisabledError",
  z.object({
    message: z.string(),
  }),
)

export function assertProjectConfigWritable(): void {
  if (!Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) return
  throw new ProjectConfigDisabledError({
    message:
      "Project configuration is disabled (OPENCORVUS_DISABLE_PROJECT_CONFIG); project-scoped configuration mutations cannot take effect. Update global configuration instead.",
  })
}

export async function writeProjectPatch(
  patch: ProjectMergePatch | ((currentProject: Source) => ProjectMergePatch | Promise<ProjectMergePatch>),
  options?: { literalField?: "mcp"; validate?: (candidate: Info) => Promise<void> },
) {
  assertProjectConfigWritable()
  if (configGenerationOwner.getStore()?.active) throw new ConfigGenerationReentrantMutationError()
  return withMutationOwner(async () => {
    const committed = await withConfigGenerationWrite(async () => {
      const projectDirectory = ProjectInstanceContext.use().directory
      const target = await assertCanonicalProjectConfig()
      await fs.mkdir(path.dirname(target), { recursive: true })
      return writeConfigFile(target, patch, {
        literalField: options?.literalField,
        resolve: resolveProjectCandidate,
        scope: "project",
        async commit(merged, persist, explicitVariant, existing) {
          assertProjectOwnedConfigSource(merged, target, { projectOwnedSource: "project" })
          await state.reset()
          const before = structuredClone(await get())
          const candidate = await resolveProjectCandidate(merged)
          const { validate: validateConfigCandidate } = configEffects.get()
          await validateConfigCandidate({
            config: candidate,
            previousConfig: before,
            authoredProjectSource: merged,
            previousProjectSource: existing,
            explicitVariant,
            root: "config",
            projectDirectory,
            projectOwnedCapabilities: true,
          })
          await options?.validate?.(candidate)
          await persist()
          await resetProjectState()
          global.reset()
          return { source: merged, effective: candidate, before, projectDirectory }
        },
      })
    })
    const { projectDirectory, before, effective: candidate, source } = committed
    try {
      // Ensure the owning project row is persisted before runtime listeners
      // (such as ProjectMemoryOrganizer) react to Config.Event.ProjectChanged.
      if (ProjectInstanceContext.tryUse()?.persisted === false) {
        const { Instance } = await import("@/project/instance")
        await Instance.ensureRegistered()
      }
      await TestHooks.beforeProjectRuntimeSettlement?.({ directory: projectDirectory, config: candidate })
      await settleProjectRuntimeTransition({ directory: projectDirectory, before, after: candidate })
      // Project Config writers already own the exact project identity
      // required by assertCanonicalProjectConfig(). Re-entering the
      // Instance here is both redundant and invalid while Project open
      // is preparing that same Instance. Reread the source generation
      // under the current identity so a peer write that won after our
      // commit still receives one ordered runtime transition.
      const current = await currentProjectState()
      if (!runtimeConfigsEqual(current.config, candidate)) {
        await settleProjectRuntimeTransition({
          directory: projectDirectory,
          before: candidate,
          after: current.config,
        })
      }
    } catch (error) {
      if (error instanceof ProjectConfigCommittedReconcileError) throw error
      throw new ProjectConfigCommittedReconcileError([error], candidate)
    }
    return { source, effective: candidate }
  })
}

export const ProjectEnvironmentConflict = NamedError.create("ProjectEnvironmentConflictError", z.object({
  fields: z.array(z.string()),
  message: z.string(),
}))

function readVariableByIdentity(
  variables: unknown,
  key: string,
  platform: NodeJS.Platform = process.platform,
): unknown {
  if (!variables || typeof variables !== "object" || Array.isArray(variables)) return undefined
  const record = variables as Record<string, unknown>
  if (Object.hasOwn(record, key)) return record[key]
  const target = envVarIdentity(key, platform)
  let matched: unknown
  for (const [existingKey, existingValue] of Object.entries(record)) {
    if (envVarIdentity(existingKey, platform) === target) matched = existingValue
  }
  return matched
}

/** Normalize Windows case-alias keys in `local_environment.variables` by retiring
 * shadowed aliases in the merge patch so updating `BK_DEMO` removes `bk_demo`. */
export function normalizeLocalEnvironmentVariablePatch(
  patch: ProjectMergePatch,
  currentSource: Source,
  platform: NodeJS.Platform = process.platform,
): ProjectMergePatch {
  if (platform !== "win32") return patch
  const localEnv = patch.local_environment
  if (!localEnv || typeof localEnv !== "object" || Array.isArray(localEnv)) return patch
  const patchVars = (localEnv as Record<string, unknown>).variables
  if (!patchVars || typeof patchVars !== "object" || Array.isArray(patchVars)) return patch
  const currentLocal = currentSource.local_environment
  const currentVars =
    currentLocal && typeof currentLocal === "object" && !Array.isArray(currentLocal)
      ? (currentLocal as Record<string, unknown>).variables
      : undefined
  const nextVars: Record<string, unknown> = {}
  const incomingByIdentity = new Map<string, string>()
  for (const [key, value] of Object.entries(patchVars as Record<string, unknown>)) {
    const id = envVarIdentity(key, platform)
    const prevKey = incomingByIdentity.get(id)
    if (prevKey && prevKey !== key) delete nextVars[prevKey]
    incomingByIdentity.set(id, key)
    nextVars[key] = value
  }
  if (currentVars && typeof currentVars === "object" && !Array.isArray(currentVars)) {
    for (const existingKey of Object.keys(currentVars as Record<string, unknown>)) {
      const winner = incomingByIdentity.get(envVarIdentity(existingKey, platform))
      if (winner && winner !== existingKey && !Object.hasOwn(nextVars, existingKey)) {
        nextVars[existingKey] = null
      }
    }
  }
  return {
    ...patch,
    local_environment: {
      ...(localEnv as Record<string, unknown>),
      variables: nextVars,
    },
  } as ProjectMergePatch
}

// Only compare leaves owned by the merge patch. A null deletion owns the entire
// subtree, including any variables added by a competing editor.
function changedFields(
  patch: unknown,
  expected: unknown,
  current: unknown,
  field: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (patch && typeof patch === "object" && !Array.isArray(patch)) {
    const isVariablesMap = field === "local_environment.variables"
    const child = (value: unknown, key: string) =>
      isVariablesMap
        ? readVariableByIdentity(value, key, platform)
        : value && typeof value === "object" && Object.hasOwn(value, key)
          ? (value as Record<string, unknown>)[key]
          : undefined
    return Object.entries(patch).flatMap(([key, value]) =>
      changedFields(value, child(expected, key), child(current, key), field + "." + key, platform),
    )
  }
  return isDeepStrictEqual(expected, current) ? [] : [field]
}

export async function updateProjectPatch(
  patch: ProjectMergePatch,
  validate?: (candidate: Info) => Promise<void>,
  expectedLocalEnvironment?: LocalEnvironment | null,
) {
  const resolvePatch = async (source: Source) => {
    if (expectedLocalEnvironment !== undefined) {
      const current = (await resolveProjectCandidate(source)).local_environment
      const fields = changedFields(patch.local_environment, expectedLocalEnvironment ?? undefined, current, "local_environment")
      if (fields.length) throw new ProjectEnvironmentConflict({
        fields, message: "Local environment fields changed since review",
      })
    }
    return normalizeLocalEnvironmentVariablePatch(patch, source)
  }
  return (await writeProjectPatch(resolvePatch, { validate })).effective
}

export async function updateProjectPatchAtomic(
  resolve: (currentProject: Source) => ProjectMergePatch | Promise<ProjectMergePatch>,
  options?: { literalField: "mcp" },
) {
  return writeProjectPatch(resolve, options)
}

export async function update(config: Info) {
  return updateProjectPatch(config as ProjectMergePatch)
}
