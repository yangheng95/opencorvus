import { sql, type Database } from "@/storage/db"
import { evolutionLimits } from "./operator-policy"
import type { CapsuleRevision } from "./eval-bank"
import type { FrozenPlan } from "./evaluation-plan"

export interface GeneralizationSample {
  projectID: string
  familyID: string
  occurrenceID: string
  bundleOID: string
  training: boolean
  authorized: boolean
  gain: number
}

// Each project gets equal weight. Resample projects and families, never the
// repeated executions of an individual task as independent observations.
function lowerBound(groups: number[][]) {
  let seed = 17
  function draw(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((n * seed) / 4294967296)
  }
  const values = Array.from({ length: 10000 }, () => {
    let total = 0
    for (let i = 0; i < groups.length; i++) {
      const families = groups[draw(groups.length)]!
      for (let j = 0; j < families.length; j++) total += families[draw(families.length)]! / families.length
    }
    return total / groups.length
  })
  return values.sort((a, b) => a - b)[99]!
}
export function generalization(
  samples: GeneralizationSample[],
  bundleOID: string,
  minProjects: number = evolutionLimits.minProjects,
  trained: ReadonlySet<string> = new Set(),
) {
  const projects = new Map<string, Map<string, number[]>>(),
    training = new Set(trained),
    families = new Set<string>(),
    seen = new Set<string>()
  let valid = !!bundleOID
  for (const sample of samples) {
    const { projectID, familyID, occurrenceID, gain } = sample
    if (
      !sample.authorized ||
      !projectID ||
      !familyID ||
      !occurrenceID ||
      sample.bundleOID !== bundleOID ||
      !Number.isFinite(gain)
    ) {
      valid = false
      continue
    }
    if (sample.training) training.add(projectID)
    if (seen.has(occurrenceID)) continue
    seen.add(occurrenceID)
    const project = projects.get(projectID) ?? new Map<string, number[]>()
    const values = project.get(familyID) ?? []
    values.push(gain)
    project.set(familyID, values)
    projects.set(projectID, project)
    families.add(familyID)
  }
  const projectIDs = [...projects.keys()],
    holdouts = projectIDs.filter((id) => !training.has(id))
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const groups = [...projects.values()].map((project) => {
    const count = [...project.values()].reduce((sum, x) => sum + x.length, 0)
    if (count < 10 || count > seen.size * 0.35) valid = false
    return [...project.values()].map(mean)
  })
  const gain = groups.length ? mean(groups.map(mean)) : 0
  const lower99 = groups.length ? lowerBound(groups) : 0
  const qualified =
    valid &&
    projectIDs.length >= Math.max(minProjects, evolutionLimits.minProjects) &&
    families.size >= 3 &&
    holdouts.length >= 2 &&
    gain > 0 &&
    lower99 >= 0
  return { qualified, projectIDs, taskFamilies: [...families], holdouts, occurrences: seen.size, gain, lower99 }
}

export function globalEvidence(db: Database.TxOrDb, plan: FrozenPlan, minProjects: number) {
  const samples: GeneralizationSample[] = []
  const trained = new Set<string>()
  const source = db.get<{ key: string | null }>(
    sql`SELECT json_extract(request,'$.source.scopeKey') key FROM rsi_operation WHERE id=${plan.operationID}`,
  )
  if (source?.key?.startsWith("project:")) trained.add(source.key.slice(8))
  for (const p of db.all<{ projectID: string }>(
    sql`SELECT DISTINCT json_extract(r.spec_ref,'$.workspace.projectID') projectID FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id WHERE f.bucket='hot' AND r.scope_key='global'`,
  ))
    trained.add(p.projectID)
  const members = db.all<{ context_ref: string; gain: number }>(sql`SELECT m.context_ref,
    avg(CASE WHEN r.arm='candidate' THEN (r.state='pass') END)-avg(CASE WHEN r.arm='base' THEN (r.state='pass') END) gain
   FROM rsi_plan_member m JOIN rsi_capsule_run r USING(plan_id,pair_id) WHERE plan_id=${plan.id} AND r.state IN ('pass','fail') GROUP BY m.pair_id`)
  for (const member of members) {
    const c: CapsuleRevision = JSON.parse(member.context_ref)
    for (const id of c.sourceOccurrenceIDs) {
      const authorized =
        !!db.get(sql`SELECT 1 FROM rsi_operation o JOIN session s ON s.id=json_extract(o.request,'$.sessionID')
    WHERE o.idem=${id} AND o.kind='observe' AND o.state='done' AND s.project_id=${c.workspace.projectID} AND o.scope_key='project:'||s.project_id`)
      samples.push({
        projectID: c.workspace.projectID,
        familyID: c.familyID,
        occurrenceID: id,
        training: c.bucket === "hot",
        authorized,
        gain: member.gain,
        bundleOID: plan.candidateTreeOID,
      })
    }
  }
  return generalization(samples, plan.candidateTreeOID, minProjects, trained)
}
