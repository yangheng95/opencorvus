import { sql, type Database } from "@/storage/db"
import type { Message } from "@/session/message"
import type { GenerationBasis } from "./generation-basis"
import type { EffectiveGenome } from "./effective-genome"
import type { FrozenPlan, Run, ReplayReceipt } from "./evaluation-plan"

export interface SkillExposure {
  name: string
  bundle: string | null
  visible: boolean
  load?: string
  uses: string[]
  complete: boolean
}
function targets(basis: GenerationBasis) {
  const changes = basis.deploymentChangedAssets ?? basis.effectiveChangedAssets ?? []
  return [...new Set(changes.filter((c) => c.kind === "skill").map((c) => c.key.split("/")[1]!))]
}

export function skillExposure(
  db: Database.TxOrDb,
  basis: GenerationBasis,
  genome: EffectiveGenome.Compiled,
  sessionID: string,
  parts: Message.ToolPart[],
): SkillExposure[] {
  const names = targets(basis)
  if (!names.length) return []
  // Match the first delivered catalog per agent and tool in this window,
  // even when an imported history contains later attempts for the same ref.
  const visibleNames = new Set(db.all<{ name: string }>(sql`
    WITH first_delivery AS (
      SELECT min(seq) AS seq FROM session_event
      WHERE session_id=${sessionID} AND kind='session_control'
        AND json_extract(payload,'$.control_kind')='skill_surface_baseline'
        AND seq > (SELECT coalesce(max(seq),0) FROM session_event
          WHERE session_id=${sessionID} AND kind='compaction_checkpoint')
      GROUP BY ref_id
    )
    SELECT DISTINCT json_extract(n.value,'$.name') AS name
    FROM first_delivery f JOIN session_event e ON e.session_id=${sessionID} AND e.seq=f.seq,
      json_each(e.payload,'$.baseline_entries') n`).map(row => row.name))
  return names.map((name) => {
    const skill = genome.skills.get(name)
    const visible = visibleNames.has(name)
    const load = parts.find(
      (p) =>
        (p.tool === "skill" || p.tool === "mission_skill") &&
        p.state.status === "completed" &&
        p.state.metadata.name === name &&
        p.state.metadata.genomeBundle === skill?.bundleKey &&
        p.state.metadata.file === undefined,
    )
    const after = load ? parts.slice(parts.indexOf(load) + 1) : []
    const uses = (skill?.requiredTools ?? []).flatMap((tool) => {
      const use = after.find((p) => p.tool === tool && p.state.status === "completed")
      return use ? [use.id] : []
    })
    return {
      name,
      bundle: skill?.bundleKey ?? null,
      visible,
      load: load?.id,
      uses,
      complete: skill ? !!load && uses.length === skill.requiredTools.length : !visible && !load,
    }
  })
}

export interface MicroToolExposure {
  name: string
  present: boolean
  calls: string[]
}
function toolTargets(basis: GenerationBasis) {
  const changes = basis.deploymentChangedAssets ?? basis.effectiveChangedAssets ?? []
  return [
    ...new Set(changes.filter((c) => c.kind === "micro_tool").map((c) => c.key.split("/").at(-1)!.split(".")[0]!)),
  ]
}
export function microToolExposure(
  basis: GenerationBasis,
  genome: EffectiveGenome.Compiled,
  parts: Message.ToolPart[],
): MicroToolExposure[] {
  return toolTargets(basis).map((name) => {
    const tool = genome.microTools.get(name)
    const calls = parts.flatMap((part) => {
      if (part.tool !== name || part.state.status !== "completed") return []
      const meta = part.state.metadata.genomeMicroTool
      return meta?.id === name && meta.source === tool?.source && meta.readonly === tool?.spec.readonly ? [part.id] : []
    })
    return { name, present: !!tool, calls }
  })
}

type MeasuredRun = Pick<Run, "arm" | "rep" | "state" | "evidence_ref" | "pair_id"> & { context_ref: string }
export function intervention(plan: FrozenPlan, rows: MeasuredRun[]) {
  const skills = targets(plan.basis)
  const tools = toolTargets(plan.basis)
  const validPairs = new Set<string>()
  const key = (row: MeasuredRun) => JSON.stringify([row.pair_id, row.rep])
  const candidates = new Map(rows.filter((r) => r.arm === "candidate").map((r) => [key(r), r]))
  for (const base of rows.filter((r) => r.arm === "base")) {
    const other = candidates.get(key(base))
    if (!other) continue
    const first: ReplayReceipt = JSON.parse(base.evidence_ref ?? "{}")
    const next: ReplayReceipt = JSON.parse(other.evidence_ref ?? "{}")
    const skillsUsed = skills.every((name) => {
      const a = first.skills?.find((s) => s.name === name)
      const b = next.skills?.find((s) => s.name === name)
      return (
        a?.complete &&
        b?.complete &&
        a.bundle !== b.bundle &&
        (plan.purpose !== "ablation" || a.bundle === plan.bundleOID)
      )
    })
    const toolsUsed = tools.every((name) => {
      const a = first.microTools?.find((t) => t.name === name)
      const b = next.microTools?.find((t) => t.name === name)
      return (
        a && b && (a.present || b.present) && (!a.present || a.calls.length > 0) && (!b.present || b.calls.length > 0)
      )
    })
    if (skillsUsed && toolsUsed) validPairs.add(key(base))
  }
  const valid = (row: MeasuredRun) => validPairs.has(key(row))
  const families = new Set(rows.filter((r) => r.arm === "base" && valid(r)).map((r) => r.pair_id))
  for (const row of rows) if (!valid(row)) families.delete(row.pair_id)
  const tested = rows.filter((r) => families.has(r.pair_id))
  const complete =
    (!skills.length && !tools.length) ||
    (tested.length > 0 &&
      (plan.purpose !== "publication" ||
        (tested.some((r) => JSON.parse(r.context_ref).bucket === "hot") &&
          tested.some((r) => JSON.parse(r.context_ref).bucket !== "hot"))))
  return { complete, families }
}
