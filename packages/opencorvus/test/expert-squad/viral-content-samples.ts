import { VIRAL_CONTENT_WORKFLOW_ID } from "@squads/viral-content/lib/viral-content/artifacts"

export const samples = {
  "viral-content/campaign-brief": {
    workflow_id: VIRAL_CONTENT_WORKFLOW_ID,
    campaign_name: "OpenCorvus launch",
    goal: "Explain evidence-backed Expert Squads",
    audience_hypotheses: ["Independent developers need verifiable delegation"],
    offer: "OpenCorvus desktop runtime",
    channels: ["blog", "linkedin"],
    constraints: ["No promised engagement"],
    evidence_questions: ["Which workflow outcomes are observable?"],
    success_hypotheses: ["Concrete Artifact evidence improves qualified reading"],
  },
  "viral-content/audience-dossier": {
    workflow_id: VIRAL_CONTENT_WORKFLOW_ID,
    segments: [
      { name: "Independent developers", need: "Reviewable agent work", evidence_urls: ["https://opencorvus.org/"] },
    ],
    tensions: ["Delegation speed versus evidence quality"],
    language_patterns: ["Show the work"],
    unknowns: ["Channel-specific baseline engagement"],
  },
  "viral-content/trend-dossier": {
    workflow_id: VIRAL_CONTENT_WORKFLOW_ID,
    observed_patterns: [
      {
        pattern: "Evidence-led product demonstrations",
        evidence_urls: ["https://opencorvus.org/"],
        observed_at: "2026-08-10",
      },
    ],
    lifecycle_assessment: "Current but requires product-specific proof",
    imitation_risks: ["Generic agent montage"],
    unknowns: ["Sustained channel performance"],
  },
  "viral-content/concept-set": {
    workflow_id: VIRAL_CONTENT_WORKFLOW_ID,
    concepts: [
      {
        id: "show-the-chain",
        hook: "Agents are easy; evidence is hard",
        promise: "Trace one Task to delivery",
        proof_points: ["Typed Artifacts"],
        distribution_hypothesis: "Concrete evidence earns saves",
        why_now: "Agent workflows are crowded",
      },
      {
        id: "parallel-with-proof",
        hook: "Parallel work without invisible handoffs",
        promise: "See explicit dependency joins",
        proof_points: ["Binding workflow"],
        distribution_hypothesis: "Architecture clarity earns qualified clicks",
        why_now: "Teams need reliable coordination",
      },
    ],
    selected_id: "show-the-chain",
    selection_rationale: "It maps directly to observable product evidence",
  },
  "viral-content/copy-pack": {
    workflow_id: VIRAL_CONTENT_WORKFLOW_ID,
    concept_id: "show-the-chain",
    title: "Agents are easy; evidence is hard",
    long_form_markdown: "# Agents are easy; evidence is hard\n\nOpenCorvus binds work to typed evidence.",
    short_variants: [
      { channel: "linkedin", copy: "Trace the work, not just the answer.", call_to_action: "Inspect OpenCorvus" },
    ],
    claim_source_map: [{ claim: "OpenCorvus uses Expert Squads", source_urls: ["https://opencorvus.org/"] }],
    disclosed_inferences: ["Evidence-led framing may improve qualified attention"],
    unresolved_claims: ["No engagement lift has been measured"],
  },
  "viral-content/review": {
    workflow_id: VIRAL_CONTENT_WORKFLOW_ID,
    verdict: "approved" as const,
    checks: [
      { area: "claim support", result: "pass" as const, finding: "The product claim has a source", correction: null },
    ],
    required_corrections: [],
    accepted_limitations: ["Engagement is unmeasured"],
    publication_guidance: "Publish as a hypothesis-led campaign",
  },
  "viral-content/delivery": {
    workflow_id: VIRAL_CONTENT_WORKFLOW_ID,
    campaign_name: "OpenCorvus launch",
    canonical_markdown_path: "artifacts/viral-content/campaign.md",
    canonical_json_path: "artifacts/viral-content/campaign.json",
    included_assets: ["campaign.md", "campaign.json"],
    copy_count: 2,
    review_resolution: ["All required checks passed"],
    release_boundary: "Text-led campaign only; no promised engagement",
  },
}
