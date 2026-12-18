export function reviewJudgment(kind: string, value: unknown): "accepted" | "rejected" | "inconclusive" {
  if (kind === "integrity_review")
    return value === "pass" ? "accepted" : value === "needs_correction" ? "rejected" : "inconclusive"
  if (kind === "visual_review") return value === true ? "accepted" : value === false ? "rejected" : "inconclusive"
  if (kind === "fact_check_review")
    return value === "clean" ? "accepted" : value === "needs_orchestrator_action" ? "rejected" : "inconclusive"
  return "inconclusive"
}
