import { expect, test } from "bun:test"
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
