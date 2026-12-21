import type { CommercialLegalArtifactType } from "@squads/commercial-legal/lib/commercial-legal/artifacts"

export const workflowID = "commercial-legal-review"
export const charter = {
  workflow_id: workflowID,
  matter: {
    client_position: "Supplier",
    counterparties: ["Enterprise customer"],
    jurisdictions: ["Mainland China"],
    as_of_date: "2026-08-10",
    transaction: "Business-to-business software subscription",
    documents: ["Subscription agreement"],
    decision_context: "Pre-signing review",
  },
  questions: ["Which clauses require revision before signature?"],
  source_policy: ["Use current official authority"],
  materiality_rules: ["Prioritize enforceability and uncapped exposure"],
  deliverable_sections: ["Risk register", "Proposed revisions"],
  assumptions: ["Both parties are domestic companies"],
  unknowns: ["Customer security classification"],
}

export const dossier = {
  workflow_id: workflowID,
  as_of_date: "2026-08-10",
  authorities: [
    {
      id: "authority-1",
      title: "Official commercial law authority",
      issuer: "National legislature",
      jurisdiction: "Mainland China",
      authority_level: "Statute",
      status: "Effective",
      effective_date: "2021-01-01",
      url: "https://example.gov.cn/authority-1",
      supported_propositions: ["Agreements bind the parties according to law"],
      limitations: ["Application depends on exact facts"],
    },
  ],
  document_clauses: [
    {
      document: "Subscription agreement",
      clause_id: "12.1",
      heading: "Liability",
      text: "Supplier liability is unlimited.",
      parties_affected: ["Supplier", "Enterprise customer"],
    },
  ],
  factual_record: ["The supplier provides hosted software"],
  conflicts: [],
  evidence_gaps: ["No data appendix was supplied"],
}

export const values: Record<CommercialLegalArtifactType, unknown> = {
  "commercial-legal/matter-charter": charter,
  "commercial-legal/authority-dossier": dossier,
  "commercial-legal/contract-analysis": {
    workflow_id: workflowID,
    clause_assessments: [
      {
        document: "Subscription agreement",
        clause_id: "12.1",
        issue: "Unlimited supplier liability",
        rule: "Contractual risk allocation is interpreted from the agreed text and mandatory law",
        application: "The clause allocates all covered loss to the supplier without a cap",
        conclusion: "The clause creates material uncapped exposure",
        authority_ids: ["authority-1"],
        risk_level: "high",
        recommendation: "Add a defined aggregate cap and stated exclusions",
        proposed_language: "Aggregate liability is capped at fees paid during the preceding twelve months.",
      },
    ],
    cross_clause_conflicts: [],
    assumptions: ["No mandatory rule prohibits the proposed allocation"],
    unresolved_questions: ["Whether special regulated data is processed"],
  },
  "commercial-legal/regulatory-analysis": {
    workflow_id: workflowID,
    domains: [
      {
        domain: "Data protection",
        applicability: "uncertain",
        factual_basis: ["The service is hosted", "No data appendix was supplied"],
        authority_ids: ["authority-1"],
        obligations: ["Confirm processing roles before signature"],
        exposure: ["Unallocated compliance responsibility"],
        actions: ["Obtain a completed data-flow schedule"],
      },
    ],
    cross_domain_dependencies: ["Data classification affects security obligations"],
    evidence_gaps: ["Data categories are unknown"],
  },
  "commercial-legal/legal-strategy": {
    workflow_id: workflowID,
    executive_position: "Revise liability and complete the data schedule before signature.",
    priority_risks: [
      {
        id: "risk-1",
        subject: "Unlimited liability",
        risk_level: "high",
        factual_basis: ["Clause 12.1 has no cap"],
        authority_ids: ["authority-1"],
        consequence: "Unbounded contractual exposure",
        recommendation: "Negotiate an aggregate cap",
        residual_risk: "Carve-outs remain subject to negotiation",
      },
    ],
    proposed_revisions: [
      {
        document: "Subscription agreement",
        clause_id: "12.1",
        current_effect: "Unlimited supplier liability",
        proposed_language: "Aggregate liability is capped at fees paid during the preceding twelve months.",
        rationale: "Align exposure with transaction value",
        authority_ids: ["authority-1"],
      },
    ],
    negotiation_positions: [
      {
        issue: "Liability cap",
        preferred_position: "One times annual fees",
        alternative_position: "Two times annual fees",
        walk_away_condition: "Uncapped ordinary breach liability",
      },
    ],
    signing_actions: [{ action: "Complete the data schedule", owner: "Legal operations", due: "Before signature" }],
    residual_risks: ["Final enforceability depends on negotiated text and facts"],
    disclaimer: "Legal research and risk analysis; obtain qualified local counsel advice.",
  },
  "commercial-legal/audit": {
    workflow_id: workflowID,
    reviewed_artifact_type: "commercial-legal/legal-strategy",
    checks: [
      {
        subject: "Liability strategy traceability",
        result: "verified",
        evidence: ["risk-1", "authority-1"],
        explanation: "The recommendation maps to the supplied clause and authority record.",
      },
    ],
    required_corrections: ["State that the data classification remains unknown"],
    accepted_limitations: ["No data appendix was supplied"],
    coverage_summary: "All material strategy items were reviewed.",
    publication_guidance: "Publish after incorporating the stated correction.",
  },
  "commercial-legal/report": {
    workflow_id: workflowID,
    title: "Commercial Legal Review",
    as_of_date: "2026-08-10",
    jurisdictions: ["Mainland China"],
    executive_summary: "Revise liability and complete the data schedule before signature.",
    section_inventory: ["Scope", "Authority", "Clause analysis", "Regulatory analysis", "Strategy"],
    citation_count: 1,
    audit_resolution: ["The unknown data classification is stated explicitly"],
    markdown_path: "artifacts/commercial-legal/report.md",
    disclaimer: "Legal research and risk analysis; obtain qualified local counsel advice.",
  },
}
