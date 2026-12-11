import { Lock, withKeyedLock } from "@/util/lock"
import { Context } from "@/util/context"
import { Filesystem } from "@/util/filesystem"

const skillSourceLocks = new Map<string, Promise<unknown>>()
const SKILL_CATALOG_REFERENCE_LOCK = "skill-catalog-reference"
const skillCatalogMutationContext = Context.create<boolean>("skill-catalog-mutation")
const skillCatalogReadContext = Context.create<boolean>("skill-catalog-read")
const SYNTHETIC_OR_URI_SOURCE_KEY = /^[a-z][a-z0-9+.-]+:/i

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function normalizeSkillSourceKey(source: string): string {
  if (SYNTHETIC_OR_URI_SOURCE_KEY.test(source)) return source
  return Filesystem.normalizeForCompare(source)
}

export function runOutsideSkillCatalogReferences<T>(run: () => T): T {
  return skillCatalogMutationContext.without(() => skillCatalogReadContext.without(run))
}

// Recovery under the durable catalog owner may itself write Config. Acquire
// that owner before either reference lock so recovery and ordinary writers
// use the same order, including when a reader discovers an unfinished journal.
async function withCatalogOwner<T>(run: () => Promise<T>): Promise<T> {
  const { SkillManager } = await import("./manager")
  return SkillManager.withCatalogMutationOwner(run)
}

export function withSkillSourceMutation<T>(source: string, run: () => Promise<T>): Promise<T> {
  return withKeyedLock(skillSourceLocks, normalizeSkillSourceKey(source), run)
}

export function withSkillCatalogMutation<T>(run: () => Promise<T>): Promise<T> {
  if (skillCatalogMutationContext.tryUse()) return run()
  if (skillCatalogReadContext.tryUse()) {
    throw new Error("Cannot mutate the Skill catalog while holding a catalog reference read.")
  }
  return withCatalogOwner(async () => {
    using _lock = await Lock.write(SKILL_CATALOG_REFERENCE_LOCK)
    return await skillCatalogMutationContext.provide(true, run)
  })
}

export function withSkillCatalogReferenceRead<T>(run: () => Promise<T>): Promise<T> {
  if (skillCatalogMutationContext.tryUse() || skillCatalogReadContext.tryUse()) return run()
  return withCatalogOwner(async () => {
    using _lock = await Lock.read(SKILL_CATALOG_REFERENCE_LOCK)
    return await skillCatalogReadContext.provide(true, run)
  })
}

export function withSkillSourceMutations<T>(sources: readonly string[], run: () => Promise<T>): Promise<T> {
  const ordered = [...new Set(sources.map(normalizeSkillSourceKey))].sort(compareCodePoints)
  const acquire = (index: number): Promise<T> => {
    const source = ordered[index]
    return source === undefined ? run() : withKeyedLock(skillSourceLocks, source, () => acquire(index + 1))
  }
  return acquire(0)
}
