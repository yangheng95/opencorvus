import { sql, type Database } from "@/storage/db"
import type { Message } from "@/session/message"
import type { GenerationBasis } from "./generation-basis"
import type { EffectiveGenome } from "./effective-genome"
import type { FrozenPlan, Run } from "./evaluation-plan"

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
  return targets(basis).map((name) => {
    const skill = genome.skills.get(name)
    const visible = !!db.get(sql`SELECT 1 FROM session_event e, json_each(e.payload,'$.baseline_names') n
      WHERE e.session_id=${sessionID} AND e.kind='session_control'
      AND json_extract(e.payload,'$.control_kind')='skill_surface_baseline' AND n.value=${name}`)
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

type MeasuredRun = Pick<Run, "arm" | "rep" | "state" | "evidence_ref" | "pair_id"> & { context_ref: string }
export function intervention(plan: FrozenPlan, rows: MeasuredRun[]) {
  const pairs = new Map<string, Set<string>>()
  for (const name of targets(plan.basis)) {
    const tested = new Set<string>()
    const exposure = (row: MeasuredRun): SkillExposure | undefined =>
      JSON.parse(row.evidence_ref ?? "{}").skills?.find((s: SkillExposure) => s.name === name)
    for (const base of rows.filter((r) => r.arm === "base")) {
      const other = rows.find((r) => r.arm === "candidate" && r.rep === base.rep && r.pair_id === base.pair_id)
      if (!other) continue
      const a = exposure(base),
        b = exposure(other)
      if (
        !a?.complete ||
        !b?.complete ||
        a.bundle === b.bundle ||
        (plan.purpose === "ablation" && a.bundle !== plan.bundleOID)
      )
        continue
      tested.add(JSON.stringify([base.pair_id, base.rep]))
    }
    pairs.set(name, tested)
  }
  const valid = (row: MeasuredRun) =>
    [...pairs.values()].every((set) => set.has(JSON.stringify([row.pair_id, row.rep])))
  const families = new Set(rows.filter((r) => r.arm === "base" && valid(r)).map((r) => r.pair_id))
  for (const row of rows) if (!valid(row)) families.delete(row.pair_id)
  const tested = rows.filter((r) => families.has(r.pair_id))
  const complete =
    !pairs.size ||
    (tested.length > 0 &&
      (plan.purpose !== "publication" ||
        (tested.some((r) => JSON.parse(r.context_ref).bucket === "hot") &&
          tested.some((r) => JSON.parse(r.context_ref).bucket !== "hot"))))
  return { complete, families }
}
