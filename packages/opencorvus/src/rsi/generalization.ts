import { KernelLimits } from "./kernel-limits"
import { sql, type Database } from "@/storage/db"
import { evolutionLimits, releaseRequirements } from "./operator-policy"
import type { CapsuleRevision } from "./eval-bank"
import { intervention } from "./skill-exposure"
import { type FrozenPlan } from "./evaluation-plan"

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
export function lowerBound(groups: number[][], confidence: 95 | 99, seedKey: string) {
  if (!groups.length || groups.some((g) => !g.length)) return 0
  // FNV-1a over UTF-8 includes group boundaries as well as the candidate identity.
  let seed = 0x811c9dc5
  for (const byte of new TextEncoder().encode(JSON.stringify([seedKey, groups])))
    seed = Math.imul(seed ^ byte, 0x01000193) >>> 0
  // Mulberry32, local to this comparison.
  function draw(n: number) {
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return Math.floor(n * (((t ^ (t >>> 14)) >>> 0) / 4294967296))
  }
  const resamples = 10_000
  const values = Array.from({ length: resamples }, () => {
    let total = 0
    for (let i = 0; i < groups.length; i++) {
      const families = groups[draw(groups.length)]!
      for (let j = 0; j < families.length; j++) total += families[draw(families.length)]! / families.length
    }
    return total / groups.length
  })
  const index = Math.max(0, Math.floor((resamples * (100 - confidence)) / 100) - 1)
  return values.sort((a, b) => a - b)[index]!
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
  const projectMeans = groups.map(mean)
  const holdoutProjectMeans = projectMeans.filter((_, i) => !training.has(projectIDs[i]!))
  const gain = projectMeans.length ? mean(projectMeans) : 0
  const holdoutGain = holdoutProjectMeans.length ? mean(holdoutProjectMeans) : 0
  const minHoldoutGain = holdoutProjectMeans.length ? Math.min(...holdoutProjectMeans) : 0
  const lower99 = lowerBound(groups, 99, bundleOID)
  const qualified =
    valid &&
    projectIDs.length >= Math.max(minProjects, evolutionLimits.minProjects) &&
    families.size >= 3 &&
    holdouts.length >= 2 &&
    gain > 0 &&
    holdoutGain > 0 &&
    minHoldoutGain >= 0 &&
    lower99 >= 0
  return {
    qualified,
    projectIDs,
    taskFamilies: [...families],
    holdouts,
    occurrences: seen.size,
    gain,
    holdoutGain,
    lower99,
  }
}

export function globalEvidence(
  db: Database.TxOrDb,
  plan: FrozenPlan,
  minProjects: number,
  families: ReadonlySet<string>,
) {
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
    if (!families.has(c.familyID)) continue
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

type Group = Pick<CapsuleRevision, "familyID" | "bucket">
export function assistedCoverage(members: readonly Group[]) {
  const development = new Set(members.filter((m) => m.bucket === "hot").map((m) => m.familyID))
  const holdout = new Set(
    members.filter((m) => m.bucket === "anchor_holdout" || m.bucket === "ood_holdout").map((m) => m.familyID),
  )
  const minimum = releaseRequirements.assistedPerGroup
  return development.size >= minimum && holdout.size >= minimum && [...development].every((k) => !holdout.has(k))
    ? "sufficient"
    : "insufficient_evidence"
}

export function publicationFamilies(plan: FrozenPlan, rows: Parameters<typeof intervention>[1]) {
  const measured = intervention(plan, rows)
  if (!measured.complete || !plan.basis.limits || measured.families.size < plan.basis.limits.minEvidence) return
  const groups = new Map<string, Group>()
  for (const row of rows) {
    if (measured.families.has(row.pair_id) && !groups.has(row.pair_id))
      groups.set(row.pair_id, JSON.parse(row.context_ref))
  }
  if (assistedCoverage([...groups.values()]) === "sufficient") return measured.families
}

export type FamilyResult = Group & {
  base: number
  candidate: number
  repeats: number
  baseCost: number | null
  candidateCost: number | null
}
export function projectBenefit(
  results: readonly FamilyResult[],
  families: ReadonlySet<string>,
  seedKey = JSON.stringify([...families].sort()),
  release: "automatic" | "assisted" = "automatic",
) {
  const members = results.filter((m) => families.has(m.familyID))
  const policy = releaseRequirements
  const hot = members.filter((m) => m.bucket === "hot")
  const holdout = members.filter((m) => m.bucket === "anchor_holdout" || m.bucket === "ood_holdout")
  if (
    members.length !== families.size ||
    hot.length < (release === "automatic" ? policy.automaticDevelopment : policy.assistedPerGroup) ||
    holdout.length < (release === "automatic" ? policy.automaticHoldout : policy.assistedPerGroup) ||
    new Set(members.map((m) => m.familyID)).size !== members.length ||
    members.some(
      (m) =>
        m.baseCost === null ||
        m.candidateCost === null ||
        m.repeats < KernelLimits.regularRepeats ||
        m.candidate < m.base ||
        (m.candidate !== 0 && m.candidate !== m.repeats) ||
        (m.base !== 0 && m.base !== m.repeats) ||
        m.candidate > m.repeats ||
        m.base < 0,
    )
  )
    return "insufficient"
  // Charge all attempts, including unsolved tasks, against actual successes.
  function costPerSuccess(group: FamilyResult[], arm: "base" | "candidate") {
    const passed = group.reduce((sum, m) => sum + m[arm], 0)
    if (passed <= 0) return null
    return group.reduce((sum, m) => sum + m[`${arm}Cost`]!, 0) / passed
  }
  const before = costPerSuccess(members, "base")
  const after = costPerSuccess(members, "candidate")
  if (before === null || after === null) return "insufficient"
  const holdoutBefore = costPerSuccess(holdout, "base")
  const holdoutAfter = costPerSuccess(holdout, "candidate")
  const gains = holdout.map((m) => (m.candidate - m.base) / m.repeats)
  const mean = gains.reduce((a, b) => a + b, 0) / gains.length
  if (
    mean >= policy.minimumGain &&
    after <= before * (1 + policy.maxCostGrowth) &&
    (holdoutBefore === null || holdoutAfter === null || holdoutAfter <= holdoutBefore * (1 + policy.maxCostGrowth)) &&
    lowerBound([gains], 95, seedKey) > 0
  )
    return "quality"
  if (
    before > 0 &&
    after <= before * (1 - policy.minimumSavings) &&
    holdoutBefore !== null &&
    holdoutBefore > 0 &&
    holdoutAfter !== null &&
    holdoutAfter <= holdoutBefore * (1 - policy.minimumSavings)
  )
    return "efficiency"
  return "insufficient"
}

export function automaticProjectBenefit(db: Database.TxOrDb, planID: string, families: ReadonlySet<string>) {
  // Aggregate each attempt before joining the plan. A run may have many
  // billed calls, and a retried run still contributes its actual cost.
  const members = db.all<FamilyResult>(sql`WITH attempts AS (
    SELECT r.id,r.pair_id,r.arm,r.state,sum(coalesce(u.micro,res.resolved_micro)) cost FROM rsi_capsule_run r
    LEFT JOIN rsi_budget_reservation b ON b.run_id=r.id
    LEFT JOIN rsi_usage_link u USING(call_id)
    LEFT JOIN rsi_budget_resolution res ON res.call_id=b.call_id AND res.kind='settle_uncertain'
    WHERE r.plan_id=${planID} GROUP BY r.id
  )
  SELECT m.pair_id familyID,json_extract(m.context_ref,'$.bucket') bucket,m.repeats,
    count(*) FILTER(WHERE r.arm='base' AND r.state='pass') base,
    count(*) FILTER(WHERE r.arm='candidate' AND r.state='pass') candidate,
    sum(r.cost) FILTER(WHERE r.arm='base') baseCost,
    sum(r.cost) FILTER(WHERE r.arm='candidate') candidateCost
  FROM rsi_plan_member m JOIN attempts r USING(pair_id)
  WHERE m.plan_id=${planID} GROUP BY m.pair_id`)
  const plan = db.get<{ candidateTreeOID: string }>(
    sql`SELECT json_extract(frozen,'$.candidateTreeOID') candidateTreeOID FROM rsi_evaluation_plan WHERE id=${planID}`,
  )
  return !!plan && projectBenefit(members, families, plan.candidateTreeOID) !== "insufficient"
}
