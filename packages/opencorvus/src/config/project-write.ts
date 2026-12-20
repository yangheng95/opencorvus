import path from "path"
import fs from "fs/promises"
import { ProjectInstanceContext } from "../project/instance-context"
import { configGenerationOwner, ConfigGenerationReentrantMutationError, withConfigGenerationWrite } from "./generation"
import { type ProjectMergePatch, TestHooks, ProjectConfigCommittedReconcileError } from "./core"
import { type Source, Info, assertProjectOwnedConfigSource } from "./schema"
import { assertCanonicalProjectConfig, resolveProjectCandidate, get } from "./read"
import { writeConfigFile } from "./file"
import { state, settleProjectRuntimeTransition, currentProjectState, runtimeConfigsEqual } from "./peers"
import { resetProjectState } from "./project"
import { global } from "./global"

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
  const [{ withConversationCapabilityReferenceMutation }, { withSkillCatalogMutation }, { SkillManager }] =
    await Promise.all([
      import("@/conversation/capability-transaction"),
      import("@/skill/reference-lock"),
      import("@/skill/manager"),
    ])
  return withSkillCatalogMutation(() =>
    withConversationCapabilityReferenceMutation(() => SkillManager.withCatalogMutationOwner(mutate)),
  )
}

export async function writeProjectPatch(
  patch: ProjectMergePatch | ((currentProject: Source) => ProjectMergePatch | Promise<ProjectMergePatch>),
  options?: { literalField?: "mcp"; validate?: (candidate: Info) => Promise<void> },
) {
  return withConfigMutationAuthority(async () => {
    const projectDirectory = ProjectInstanceContext.use().directory
    const target = await assertCanonicalProjectConfig()
    await fs.mkdir(path.dirname(target), { recursive: true })
    return writeConfigFile(target, patch, {
      literalField: options?.literalField,
      resolve: resolveProjectCandidate,
      async commit(merged, persist) {
        assertProjectOwnedConfigSource(merged, target, { projectOwnedSource: "project" })
        await state.reset()
        const before = structuredClone(await get())
        const candidate = await resolveProjectCandidate(merged)
        const { validateConfigCandidate } = await import("@/config/candidate-validation")
        await validateConfigCandidate({
          config: candidate,
          root: "config",
          projectDirectory,
          projectOwnedCapabilities: true,
        })
        await options?.validate?.(candidate)
        await persist()
        try {
          await resetProjectState()
          global.reset()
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
        return { source: merged, effective: candidate }
      },
    })
  })
}

export async function updateProjectPatch(patch: ProjectMergePatch, validate?: (candidate: Info) => Promise<void>) {
  return (await writeProjectPatch(patch, { validate })).effective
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
