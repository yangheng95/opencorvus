import type { SalesStrategyArtifactType } from "@squads/sales-strategy/lib/sales-strategy/artifacts"

const evidence = {
  id: "source-1",
  source: "accounts.csv",
  observed_at: "2026-08-10",
  statement: "Account needs and sales outcomes are available by segment.",
  limitation: "Test dataset",
}
const finding = {
  claim: "Qualified pipeline increased",
  method: "Segment opportunity comparison",
  result: "Enterprise segment has the strongest fit",
  evidence_ids: ["source-1"],
  confidence: "high" as const,
}
const action = {
  action: "Prioritize the strongest customer segment",
  rationale: "It contributed most of the observed increase",
  owner: "Sales lead",
  timing: "Next planning cycle",
  success_measure: "Qualified opportunity conversion",
}
function payload<T extends SalesStrategyArtifactType>(artifactType: T, details: unknown) {
  return {
    as_of_date: "2026-08-10",
    summary: `Complete ${artifactType} evidence`,
    evidence: [evidence],
    findings: [finding],
    actions: [action],
    unknowns: ["Unobserved account outcomes"],
    details,
  }
}

export const samples = {
  "sales-strategy/research-charter": payload("sales-strategy/research-charter", {
    objective: "Prioritize sales opportunities and positioning",
    audience: "Sales leadership",
    scope: ["Named customer segments"],
    decision_questions: ["Which segment has the strongest evidenced fit?"],
    source_policy: ["Use supplied data and definitions"],
    stopping_conditions: ["All named periods reconcile"],
  }),
  "sales-strategy/customer-dossier": payload("sales-strategy/customer-dossier", {
    sources: [evidence],
    coverage: ["Customer needs, buying signals, and outcomes"],
    data_quality: ["Metric definitions reconcile"],
    conflicts: ["No material conflict"],
    gaps: ["Later period unavailable"],
  }),
  "sales-strategy/opportunity-analysis": payload("sales-strategy/opportunity-analysis", {
    analytical_frame: "Trend and variance",
    comparisons: ["Current quarter against prior quarter"],
    calculations: ["Enterprise fit ranks highest on stated criteria"],
    implications: ["Opportunity priority must reflect reachability"],
  }),
  "sales-strategy/positioning-analysis": payload("sales-strategy/positioning-analysis", {
    analytical_frame: "Segment contribution",
    comparisons: ["Enterprise against small business"],
    calculations: ["Enterprise supplied sixty percent of growth"],
    implications: ["Concentration risk remains"],
  }),
  "sales-strategy/strategy-brief": payload("sales-strategy/strategy-brief", {
    priorities: ["Focus the highest-fit reachable segment"],
    tradeoffs: ["Growth against concentration"],
    recommended_sequence: ["Validate segment", "Run retention experiment"],
    measurement_plan: ["Review monthly cohort retention"],
  }),
  "sales-strategy/audit": payload("sales-strategy/audit", {
    audited_claims: ["Qualified pipeline increased ten percent"],
    numerical_checks: ["Opportunity score reproduced"],
    source_checks: ["Metric definition matched"],
    required_corrections: ["Label test data"],
    publication_guidance: "Publish after labeling the dataset",
  }),
  "sales-strategy/playbook": payload("sales-strategy/playbook", {
    title: "Sales Strategy Playbook",
    sections: ["Executive summary", "Analysis", "Actions"],
    audit_resolution: ["Test data label added"],
    markdown_path: "artifacts/sales-strategy/playbook.md",
    interactive_renderer: "document@1" as const,
  }),
} as const
