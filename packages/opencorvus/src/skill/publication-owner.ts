import { projectLifecycle } from "@/application/execution"
import { Context } from "@/util/context"
import { SkillReplacementPublication } from "./replacement-publication"
import { SkillReadDiagnostics } from "./read-diagnostics"
import type { DurablePublicationSubjectOwner } from "@opencorvus-ai/util/durable-publication"

const replacementContext = Context.create<DurablePublicationSubjectOwner>("skill-catalog-replacement")

export async function withCatalogCallback<T>(run: (reentrant: boolean) => Promise<T>): Promise<T> {
  const inherited = replacementContext.tryUse()
  return SkillReplacementPublication.withCatalogOwner((owner) =>
    replacementContext.provide(owner, () => run(inherited?.isCurrent() === true)),
  )
}

export async function recoverOpenSkillReplacement() {
  const entry = await SkillReplacementPublication.open()
  if (!entry) return "absent"
  return projectLifecycle.get().recoverSkill(entry)
}

/** The global-config writer and Skill replacement share this exact lock
 * order: catalog owner, then config-file owner. Open replacement recovery
 * runs before a later global config mutation can inspect or change Skills. */
export async function withCatalogMutationOwner<T>(mutate: () => Promise<T>): Promise<T> {
  return withCatalogCallback(async (reentrant) => {
    if (reentrant) return SkillReadDiagnostics.phase("catalog.reentrant", mutate)
    await SkillReadDiagnostics.phase("catalog.recovery", recoverOpenSkillReplacement)
    assertCatalogOwner()
    return mutate()
  })
}

export function assertCatalogOwner() {
  replacementContext.use().assertCurrent()
}

/** Observe the inherited subject lease directly, including a still-active ancestor. */
export function hasCatalogOwner(): boolean {
  return replacementContext.tryUse()?.isCurrent() === true
}

/** Converge the one cross-process Skill catalog publication and keep its
 * owner through the reader's complete filesystem/config projection. */
export async function withCatalogProjection<T>(project: (revision: string) => Promise<T>): Promise<T> {
  return withCatalogCallback(async (reentrant) => {
    const read = async () => {
      if (!reentrant) await SkillReadDiagnostics.phase("catalog.recovery", recoverOpenSkillReplacement)
      const revision = await SkillReadDiagnostics.phase("catalog.revision", () => SkillReplacementPublication.revision())
      return project(revision)
    }
    return reentrant ? SkillReadDiagnostics.phase("catalog.reentrant", read) : read()
  })
}
