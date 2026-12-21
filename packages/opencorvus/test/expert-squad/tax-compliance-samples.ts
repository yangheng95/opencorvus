import type { TaxComplianceArtifactType } from "@squads/tax-compliance/lib/tax-compliance/artifacts"

export const workflowID = "tax-compliance-assessment"
export const charter = {
  workflow_id: workflowID,
  entities: ["Example Software Company"],
  jurisdictions: ["Mainland China"],
  reporting_framework: "Applicable enterprise accounting standards",
  periods: ["2026 Q2"],
  as_of_date: "2026-08-10",
  transactions: ["Domestic software subscriptions", "Cross-border technical service purchase"],
  taxes_in_scope: ["Value-added tax", "Enterprise income tax", "Withholding"],
  currencies: ["Chinese yuan"],
  materiality_rules: ["Prioritize filing exposure and unsupported deductions"],
  data_cutoff: "2026-07-31",
  questions: ["Which records, filings, and corrections are required?"],
  assumptions: ["The entity is a resident enterprise"],
  unknowns: ["Cross-border service performance location"],
}

export const dossier = {
  workflow_id: workflowID,
  as_of_date: "2026-08-10",
  authorities: [
    {
      id: "tax-authority-1",
      title: "Official tax administration authority",
      issuer: "National tax authority",
      jurisdiction: "Mainland China",
      authority_level: "Administrative authority",
      status: "Effective",
      effective_date: "2026-01-01",
      applicable_period: "2026 Q2",
      url: "https://example.gov.cn/tax-authority-1",
      supported_propositions: ["Tax treatment must follow the effective rule for the reporting period"],
      limitations: ["Exact treatment depends on transaction facts"],
    },
  ],
  accounting_records: [
    {
      id: "record-1",
      record_type: "Revenue ledger",
      period: "2026 Q2",
      provenance: "Entity-provided general ledger extract",
      observed_value: "1000000",
      currency_or_unit: "Chinese yuan",
      limitations: ["Invoice-level reconciliation is pending"],
    },
  ],
  filing_facts: ["Quarterly filing receipt was supplied"],
  reconciled_definitions: ["Revenue means recognized subscription revenue for 2026 Q2"],
  conflicts: [],
  evidence_gaps: ["Cross-border service contract was not supplied"],
}

const calculation = {
  id: "calculation-1",
  subject: "Revenue reconciliation",
  inputs: ["Ledger revenue: 1000000 Chinese yuan", "Adjustment: 0 Chinese yuan"],
  formula: "Ledger revenue plus adjustment",
  result: "1000000",
  currency_or_unit: "Chinese yuan",
  rounding: "Nearest Chinese yuan",
  authority_ids: ["tax-authority-1"],
}

export const values: Record<TaxComplianceArtifactType, unknown> = {
  "tax-compliance/engagement-charter": charter,
  "tax-compliance/evidence-dossier": dossier,
  "tax-compliance/accounting-controls-analysis": {
    workflow_id: workflowID,
    treatments: [
      {
        subject: "Subscription revenue",
        reporting_period: "2026 Q2",
        accounting_treatment: "Recognize according to performance of the subscription obligation",
        journal_entry_logic: ["Debit receivable or cash", "Credit subscription revenue"],
        authority_ids: ["tax-authority-1"],
        source_record_ids: ["record-1"],
        book_tax_difference: "No difference established from supplied evidence",
      },
    ],
    reconciliations: [calculation],
    document_chain_findings: ["Invoice-level reconciliation remains incomplete"],
    control_findings: [
      {
        control: "Quarterly invoice-to-ledger reconciliation",
        finding: "The supplied file lacks invoice-level linkage",
        risk_level: "medium",
        action: "Complete and approve an invoice-to-ledger reconciliation",
      },
    ],
    assumptions: ["The ledger extract is complete for the period"],
    unresolved_questions: ["Whether any credit notes were issued after period end"],
  },
  "tax-compliance/tax-obligation-analysis": {
    workflow_id: workflowID,
    obligations: [
      {
        tax: "Value-added tax",
        jurisdiction: "Mainland China",
        period: "2026 Q2",
        taxable_event: "Domestic software subscription supply",
        tax_base: "Source-backed taxable consideration after verified adjustments",
        rate_or_treatment: "Apply the officially effective treatment after taxpayer-status confirmation",
        filing_deadline: "Confirm from the official calendar for the filing period",
        payment_deadline: "Confirm from the official calendar for the filing period",
        authority_ids: ["tax-authority-1"],
        conclusion: "A filing obligation exists; rate and deadline require the missing taxpayer-status evidence",
      },
    ],
    calculations: [calculation],
    withholding_and_indirect_tax: ["Assess withholding after obtaining the cross-border service contract"],
    filing_positions: ["Do not finalize the rate without taxpayer-status evidence"],
    evidence_requirements: ["Taxpayer-status record", "Cross-border service contract"],
    unresolved_questions: ["Cross-border service performance location"],
  },
  "tax-compliance/compliance-plan": {
    workflow_id: workflowID,
    executive_position:
      "Complete invoice reconciliation and cross-border evidence before finalizing amended positions.",
    priority_risks: [
      {
        id: "tax-risk-1",
        subject: "Unsupported filing position",
        risk_level: "high",
        factual_basis: ["Taxpayer-status evidence was not supplied"],
        authority_ids: ["tax-authority-1"],
        consequence: "Incorrect rate or treatment may be applied",
        remediation: "Obtain status evidence and recompute before filing correction",
        residual_exposure: "Professional review remains required",
      },
    ],
    book_tax_reconciliation: [calculation],
    remediation_actions: [
      {
        action: "Complete invoice-to-ledger reconciliation",
        owner: "Financial controller",
        due: "Before the next filing",
        evidence_required: ["Approved reconciliation schedule"],
      },
    ],
    filing_calendar: [
      {
        obligation: "Value-added tax filing",
        jurisdiction: "Mainland China",
        period: "2026 Q2",
        due: "Official calendar date to be confirmed",
        owner: "Tax manager",
      },
    ],
    retention_plan: ["Retain official authority, ledgers, invoices, reconciliations, and filing receipts"],
    residual_exposures: ["Cross-border treatment remains unresolved pending the contract"],
    disclaimer: "Compliance research and planning; obtain qualified accounting and tax professional review.",
  },
  "tax-compliance/audit": {
    workflow_id: workflowID,
    reviewed_artifact_type: "tax-compliance/compliance-plan",
    checks: [
      {
        subject: "Revenue reconciliation",
        result: "verified",
        evidence: ["calculation-1", "record-1"],
        recalculation: "1000000 plus 0 equals 1000000 Chinese yuan",
        explanation: "The stated result follows the declared inputs and rounding.",
      },
    ],
    required_corrections: ["Label the filing due date as unconfirmed"],
    accepted_limitations: ["Taxpayer status and cross-border contract are missing"],
    coverage_summary: "The synthesized compliance plan and calculation were reviewed.",
    publication_guidance: "Publish after incorporating the stated correction.",
  },
  "tax-compliance/report": {
    workflow_id: workflowID,
    title: "Tax Compliance Assessment",
    as_of_date: "2026-08-10",
    entities: ["Example Software Company"],
    jurisdictions: ["Mainland China"],
    periods: ["2026 Q2"],
    executive_summary: "Complete reconciliation and missing evidence before finalizing amended positions.",
    section_inventory: ["Scope", "Authority", "Accounting", "Tax obligations", "Remediation"],
    calculation_count: 1,
    citation_count: 1,
    audit_resolution: ["The filing due date is explicitly marked unconfirmed"],
    markdown_path: "artifacts/tax-compliance/report.md",
    disclaimer: "Compliance research and planning; obtain qualified accounting and tax professional review.",
  },
}
