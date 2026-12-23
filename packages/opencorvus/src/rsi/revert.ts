import { type Database, sql } from "@/storage/db"
import { EffectiveGenome } from "./effective-genome"
import { GenomeRepository, computeChangedAssets, logicalAssetKey } from "./genome-repo"
import { GenomeTreeCache } from "./tree-cache"
import { deployment } from "./operator-policy"
import { RsiDomainError, type ScopeRef, type DeploymentRef } from "./types"

type Tree = ReadonlyMap<string, string>
type Snapshot = { id: string; tree: Tree }

function logical(asset: Parameters<typeof logicalAssetKey>[0]) {
  return logicalAssetKey(asset).replace(/^overrides\/models\/[^/]+\//, "")
}

// A file is the smallest merge unit. Bundles and their transitive dependents
// must remain coherent even if an intervening edit has since been undone.
export function threeWayApply(before: Tree, base: Snapshot, later: Snapshot[], project?: { id: string; global: Tree }) {
  const inverse = computeChangedAssets(before, base.tree).changed
  const closure = new Set(inverse.map(logical))
  const links = new Map<string, Set<string>>()
  const connect = (a: string, b: string) => {
    if (!links.has(a)) links.set(a, new Set())
    links.get(a)!.add(b)
  }
  const trees = [before, base.tree, ...later.map((s) => s.tree)]
  const families = new Set<string>(["general"])
  for (const tree of [...trees, ...(project ? [project.global] : [])]) {
    for (const key of tree.keys()) {
      const match = /^overrides\/models\/([^/]+)\//.exec(key)
      if (match?.[1]) families.add(match[1])
    }
  }
  for (const tree of trees) {
    for (const modelFamily of families) {
      const genome = EffectiveGenome.compile(project ? project.global : tree, project ? tree : new Map(), {
        projectID: project?.id ?? null,
        globalCommit: "factory",
        projectCommit: "factory",
        modelFamily,
        factoryRevision: GenomeTreeCache.factoryRevision(),
      })
      for (const edge of genome.dependencies) {
        const from = edge.from.startsWith("hooks/") ? "hooks/hooks.json" : edge.from
        const tool = "micro-tools/" + edge.to
        connect(from, tool)
        connect(tool, from)
        const prompt = "prompts/tools/" + edge.to + ".txt"
        connect(tool, prompt)
        connect(prompt, tool)
      }
      for (const id of genome.microTools.keys()) {
        connect("micro-tools/" + id, "prompts/tools/" + id + ".txt")
        connect("prompts/tools/" + id + ".txt", "micro-tools/" + id)
      }
    }
  }
  for (const key of closure) for (const related of links.get(key) ?? []) closure.add(related)
  const affectedAssets = new Set<string>(),
    subsequentActivations: string[] = []
  let current = base.tree
  for (const next of later) {
    const overlap = computeChangedAssets(current, next.tree).changed.filter((a) => closure.has(logical(a)))
    for (const a of overlap) affectedAssets.add(a.key)
    if (overlap.length) subsequentActivations.push(next.id)
    current = next.tree
  }
  if (affectedAssets.size)
    throw new RsiDomainError("revert_dependency_conflict", {
      affectedAssets: [...affectedAssets],
      subsequentActivations,
    })
  if (!inverse.length) throw new RsiDomainError("no_changes")
  const edits = inverse.map(({ key }) => ({ path: key, content: before.get(key) ?? null }))
  return edits
}

export function revertEdits(db: Database.TxOrDb, scope: ScopeRef, expected: DeploymentRef, id: string) {
  const read = (commitSha: string) => GenomeRepository.readTreeSync({ ...scope, commitSha })
  const later: Snapshot[] = []
  const seen = new Set<string>()
  let cursor: string | null = expected.activationID
  while (cursor) {
    if (seen.has(cursor)) throw new RsiDomainError("genome_corrupt")
    seen.add(cursor)
    const a: { id: string; prior_id: string | null; commit_sha: string } | undefined = db.get(
      sql`SELECT id,prior_id,commit_sha FROM rsi_activation WHERE scope_key=${expected.scopeKey} AND id=${cursor}`,
    )
    if (!a?.prior_id) break
    const snapshot = { id: a.id, tree: read(a.commit_sha) }
    if (a.id === id) {
      const prior = db.get<{ commit_sha: string }>(
        sql`SELECT commit_sha FROM rsi_activation WHERE scope_key=${expected.scopeKey} AND id=${a.prior_id}`,
      )
      if (!prior) throw new RsiDomainError("genome_corrupt")
      const project = scope.projectID
        ? {
            id: scope.projectID,
            global: GenomeRepository.readTreeSync({ scope: "global", commitSha: deployment(db, "global")!.commitSha }),
          }
        : undefined
      return threeWayApply(read(prior.commit_sha), snapshot, later.reverse(), project)
    }
    later.push(snapshot)
    cursor = a.prior_id
  }
  throw new RsiDomainError("generation_never_activated")
}
