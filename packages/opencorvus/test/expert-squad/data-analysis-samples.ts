import type { DataAnalysisArtifactType } from "@squads/data-analysis/lib/data-analysis/artifacts"

const evidence = {
  id: "source-1",
  source: "operations.csv",
  observed_at: "2026-08-10",
  statement: "Revenue and customer counts are available by month and segment.",
  limitation: "Test dataset",
}
const finding = {
  claim: "Revenue increased",
  method: "Quarter-over-quarter comparison",
  result: "Ten percent increase",
  evidence_ids: ["source-1"],
  confidence: "high" as const,
}
const action = {
  action: "Review the strongest segment",
  rationale: "It contributed most of the observed increase",
  owner: "Operations lead",
  timing: "Next planning cycle",
  success_measure: "Sustained contribution margin",
}
function payload<T extends DataAnalysisArtifactType>(artifactType: T, details: unknown) {
  return {
    as_of_date: "2026-08-10",
    summary: `Complete ${artifactType} evidence`,
    evidence: [evidence],
    findings: [finding],
    actions: [action],
    unknowns: ["Later-period performance"],
    details,
  }
}

export const samples = {
  "data-analysis/analysis-charter": payload("data-analysis/analysis-charter", {
    objective: "Explain operating performance",
    audience: "Operating leadership",
    scope: ["Monthly operations"],
    decision_questions: ["Which segment drove change?"],
    source_policy: ["Use supplied data and definitions"],
    stopping_conditions: ["All named periods reconcile"],
  }),
  "data-analysis/data-dossier": payload("data-analysis/data-dossier", {
    sources: [evidence],
    coverage: ["Monthly revenue and customers"],
    data_quality: ["Metric definitions reconcile"],
    conflicts: ["No material conflict"],
    gaps: ["Later period unavailable"],
  }),
  "data-analysis/performance-analysis": payload("data-analysis/performance-analysis", {
    analytical_frame: "Trend and variance",
    comparisons: ["Current quarter against prior quarter"],
    calculations: ["Revenue growth equals ten percent"],
    implications: ["Growth quality needs segment review"],
  }),
  "data-analysis/segment-analysis": payload("data-analysis/segment-analysis", {
    analytical_frame: "Segment contribution",
    comparisons: ["Enterprise against small business"],
    calculations: ["Enterprise supplied sixty percent of growth"],
    implications: ["Concentration risk remains"],
  }),
  "data-analysis/insight-brief": payload("data-analysis/insight-brief", {
    priorities: ["Protect contribution margin"],
    tradeoffs: ["Growth against concentration"],
    recommended_sequence: ["Validate segment", "Run retention experiment"],
    measurement_plan: ["Review monthly cohort retention"],
  }),
  "data-analysis/audit": payload("data-analysis/audit", {
    audited_claims: ["Revenue increased ten percent"],
    numerical_checks: ["Growth calculation reproduced"],
    source_checks: ["Metric definition matched"],
    required_corrections: ["Label test data"],
    publication_guidance: "Publish after labeling the dataset",
  }),
  "data-analysis/report": payload("data-analysis/report", {
    title: "Operating Insight Report",
    sections: ["Executive summary", "Analysis", "Actions"],
    audit_resolution: ["Test data label added"],
    markdown_path: "artifacts/data-analysis/report.md",
    interactive_renderer: "document@1" as const,
  }),
} as const
