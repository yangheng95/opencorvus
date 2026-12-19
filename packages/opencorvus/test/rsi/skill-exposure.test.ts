import { expect, test } from "bun:test"
import { publicationFamilies } from "../../src/rsi/generalization"
import { intervention } from "../../src/rsi/skill-exposure"
import type { FrozenPlan } from "../../src/rsi/evaluation-plan"

const plan = {
  purpose: "publication",
  basis: { deploymentChangedAssets: [{ kind: "skill", key: "skills/proof/SKILL.md" }] },
} as FrozenPlan
function run(arm: "base" | "candidate", bucket: string, rep: number, exposure: boolean) {
  const skill =
    arm === "candidate"
      ? { name: "proof", bundle: "new", visible: exposure, load: exposure ? "part" : undefined, complete: exposure }
      : { name: "proof", bundle: null, visible: false, complete: true }
  return {
    arm,
    rep,
    pair_id: bucket,
    state: "pass" as const,
    evidence_ref: JSON.stringify({ skills: [skill] }),
    context_ref: JSON.stringify({ bucket }),
  }
}
test("a skill intervention requires a complete family in both development and holdout", () => {
  const rows = ["hot", "anchor_holdout"].flatMap((bucket) =>
    [1, 2, 3].flatMap((rep) => [
      run("base", bucket, rep, false),
      run("candidate", bucket, rep, rep !== 2 || bucket === "hot"),
    ]),
  )
  expect([...intervention(plan, rows).families]).toEqual(["hot"])
  rows[9] = run("candidate", "anchor_holdout", 2, true)
  expect(intervention(plan, rows)).toEqual({ complete: true, families: new Set(["hot", "anchor_holdout"]) })
})

test("micro-tool intervention follows completed calls in both sample groups", () => {
  const change = {
    ...plan,
    basis: { ...plan.basis, deploymentChangedAssets: [{ kind: "micro_tool", key: "micro-tools/count.ts" }] },
  } as FrozenPlan
  const rows = ["hot", "anchor_holdout"].flatMap((bucket) =>
    (["base", "candidate"] as const).map((arm) => ({
      ...run(arm, bucket, 1, false),
      evidence_ref: JSON.stringify({
        microTools: [
          {
            name: "count",
            present: arm === "candidate",
            calls: arm === "candidate" && bucket === "hot" ? ["result"] : [],
          },
        ],
      }),
    })),
  )
  expect(intervention(change, rows)).toEqual({ complete: false, families: new Set(["hot"]) })
  rows[3]!.evidence_ref = JSON.stringify({ microTools: [{ name: "count", present: true, calls: ["independent"] }] })
  expect(intervention(change, rows)).toEqual({ complete: true, families: new Set(["hot", "anchor_holdout"]) })
})

test("publication measures independent families that used the skill in every comparison", () => {
  const tested = { ...plan, basis: { ...plan.basis, limits: { minEvidence: 20 } } } as FrozenPlan
  const families = Array.from({ length: 21 }, (_, i) => String(i))
  const rows = families.flatMap((familyID, i) => {
    const bucket = i < 10 ? "hot" : "anchor_holdout"
    return [1, 2, 3].flatMap((rep) =>
      (["base", "candidate"] as const).map((arm) => ({
        ...run(arm, bucket, rep, i !== 10 || rep !== 2),
        pair_id: familyID,
        context_ref: JSON.stringify({ bucket, familyID }),
      })),
    )
  })
  expect(publicationFamilies(tested, rows)).toEqual(new Set(families.filter((id) => id !== "10")))
})
