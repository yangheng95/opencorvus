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
type SkillChanges = Pick<GenerationBasis, "deploymentChangedAssets" | "effectiveChangedAssets">

function targets(basis: SkillChanges) {
  const changes = basis.deploymentChangedAssets ?? basis.effectiveChangedAssets ?? []
  return [...new Set(changes.filter((c) => c.kind === "skill").map((c) => c.key.split("/")[1]!))]
}

export function skillExposure(
  db: Database.TxOrDb,
  basis: SkillChanges,
  genome: { skills: ReadonlyMap<string, { bundleKey: string; requiredTools: readonly string[] }> },
  sessionIDs: string[],
  parts: Message.ToolPart[],
): SkillExposure[] {
  const names = targets(basis)
  if (!names.length) return []
  // Match the first delivered catalog per agent and tool in this window,
  // even when an imported history contains later attempts for the same ref.
  const visibleNames = new Set(db.all<{ name: string }>(sql`
    WITH first_delivery AS (
      SELECT session_id, min(seq) AS seq FROM session_event AS delivery
      WHERE session_id IN (SELECT value FROM json_each(${JSON.stringify(sessionIDs)})) AND kind='session_control'
        AND json_extract(payload,'$.control_kind')='skill_surface_baseline'
        AND seq > (SELECT coalesce(max(seq),0) FROM session_event
          WHERE session_id=delivery.session_id AND kind='compaction_checkpoint')
      GROUP BY session_id, ref_id
    )
    SELECT DISTINCT json_extract(n.value,'$.name') AS name
    FROM first_delivery f JOIN session_event e ON e.session_id=f.session_id AND e.seq=f.seq,
      json_each(e.payload,'$.baseline_entries') n`).map(row => row.name))
  const byID = new Map(parts.map(part => [part.id, part]))
  const outcomes = db.all<{ sessionID: string; partID: string; seq: number; turn: string }>(sql`
    SELECT e.session_id sessionID, e.ref_id partID, e.seq, json_extract(m.data,'$.parentID') turn
    FROM session_event e JOIN tool_part_request q ON q.id=e.ref_id
    JOIN tool_part_outcome o ON o.request_part_id=q.id
    JOIN message m ON m.id=q.message_id AND m.session_id=e.session_id
    WHERE e.session_id IN (SELECT value FROM json_each(${JSON.stringify(sessionIDs)})) AND e.kind='tool_result'
      AND json_extract(o.data,'$.outcome')='completed' AND json_extract(m.data,'$.role')='assistant'
    ORDER BY e.session_id, e.seq`).flatMap(row => {
      const part = byID.get(row.partID)
      return part?.sessionID === row.sessionID && part.state.status === "completed" ? [{ ...row, part, metadata: part.state.metadata }] : []
    })
  return names.map(name => {
    const skill = genome.skills.get(name)
    const visible = visibleNames.has(name)
    const exposures = outcomes.filter(({ part, metadata }) =>
      (part.tool === "skill" || part.tool === "mission_skill") && metadata.name === name &&
      metadata.genomeBundle === skill?.bundleKey && metadata.file === undefined,
    ).map(load => {
      const uses = (skill?.requiredTools ?? []).flatMap(tool => {
        const use = outcomes.find(item => item.sessionID === load.sessionID && item.turn === load.turn && item.seq > load.seq && item.part.tool === tool)
        return use ? [use.partID] : []
      })
      return { load: load.partID, uses, complete: !!skill && uses.length === skill.requiredTools.length }
    })
    return {
      name, bundle: skill?.bundleKey ?? null, visible,
      ...(exposures.find(item => item.complete) ?? exposures[0] ?? { uses: [], complete: !skill && !visible }),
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
