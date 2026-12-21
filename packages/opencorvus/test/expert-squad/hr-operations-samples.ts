import type { HrOperationsArtifactType } from "@squads/hr-operations/lib/hr-operations/artifacts"

const evidence = {
  id: "source-1",
  source: "aggregate-workforce.csv",
  observed_at: "2026-08-10",
  statement: "Aggregate headcount and people-process measures are available by function.",
  limitation: "Test dataset",
}
const finding = {
  claim: "Onboarding cycle time improved",
  method: "Function and period comparison",
  result: "Ten percent shorter cycle time",
  evidence_ids: ["source-1"],
  confidence: "high" as const,
}
const action = {
  action: "Standardize the strongest onboarding practice",
  rationale: "It contributed most of the cycle-time improvement",
  owner: "People operations lead",
  timing: "Next planning cycle",
  success_measure: "Sustained onboarding cycle-time improvement",
}
function payload<T extends HrOperationsArtifactType>(artifactType: T, details: unknown) {
  return {
    as_of_date: "2026-08-10",
    summary: `Complete ${artifactType} evidence`,
    evidence: [evidence],
    findings: [finding],
    actions: [action],
    unknowns: ["Later-period workforce outcomes"],
    details,
  }
}

export const samples = {
  "hr-operations/operating-charter": payload("hr-operations/operating-charter", {
    objective: "Improve aggregate workforce and people-process operations",
    audience: "Organization leadership",
    scope: ["Aggregate workforce and onboarding process"],
    decision_questions: ["Which workforce and process changes are evidenced?"],
    source_policy: ["Use supplied data and definitions"],
    stopping_conditions: ["All named periods reconcile"],
  }),
  "hr-operations/evidence-dossier": payload("hr-operations/evidence-dossier", {
    sources: [evidence],
    coverage: ["Aggregate headcount, movement, and onboarding cycle time"],
    data_quality: ["Metric definitions reconcile"],
    conflicts: ["No material conflict"],
    gaps: ["Later period unavailable"],
  }),
  "hr-operations/workforce-analysis": payload("hr-operations/workforce-analysis", {
    analytical_frame: "Trend and variance",
    comparisons: ["Current quarter against prior quarter"],
    calculations: ["Onboarding cycle time improved ten percent"],
    implications: ["Capacity and process evidence must be reconciled"],
  }),
  "hr-operations/process-analysis": payload("hr-operations/process-analysis", {
    analytical_frame: "Segment contribution",
    comparisons: ["Functions against organization aggregate"],
    calculations: ["One function supplied sixty percent of improvement"],
    implications: ["Concentration risk remains"],
  }),
  "hr-operations/operating-plan-draft": payload("hr-operations/operating-plan-draft", {
    priorities: ["Improve onboarding consistency"],
    tradeoffs: ["Process speed against control quality"],
    recommended_sequence: ["Validate segment", "Run retention experiment"],
    measurement_plan: ["Review monthly cohort retention"],
  }),
  "hr-operations/audit": payload("hr-operations/audit", {
    audited_claims: ["Onboarding cycle time improved ten percent"],
    numerical_checks: ["Cycle-time calculation reproduced"],
    source_checks: ["Metric definition matched"],
    required_corrections: ["Label test data"],
    publication_guidance: "Publish after labeling the dataset",
  }),
  "hr-operations/operating-plan": payload("hr-operations/operating-plan", {
    title: "Human Resources Operating Plan",
    sections: ["Executive summary", "Analysis", "Actions"],
    audit_resolution: ["Test data label added"],
    markdown_path: "artifacts/hr-operations/operating-plan.md",
    interactive_renderer: "document@1" as const,
  }),
} as const
