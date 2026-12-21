import { OMNICHANNEL_WORKFLOW_ID } from "@squads/omnichannel-distribution/lib/omnichannel-distribution/artifacts"

export const samples = {
  "omnichannel-distribution/campaign-brief": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    campaign_name: "OpenCorvus evidence campaign",
    source_summary: "Explain typed Artifact evidence and binding Expert Squad workflows",
    objective: "Prepare channel-ready educational content",
    audience: "Independent developers",
    target_channels: ["blog", "linkedin"],
    constraints: ["No external posting"],
  },
  "omnichannel-distribution/channel-spec-dossier": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    captured_at: "2026-08-10",
    channels: [
      {
        channel: "blog",
        format: "Markdown article",
        character_limit: null,
        required_fields: ["title", "body"],
        evidence_urls: ["https://www.markdownguide.org/basic-syntax/"],
      },
      {
        channel: "linkedin",
        format: "Professional post",
        character_limit: 3000,
        required_fields: ["body"],
        evidence_urls: ["https://www.linkedin.com/help/linkedin/"],
      },
    ],
    unknowns: ["Future platform format changes"],
  },
  "omnichannel-distribution/rights-compliance-matrix": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    rights_status: [
      {
        asset_or_claim: "OpenCorvus product description",
        status: "cleared" as const,
        rationale: "Use the project's own public description",
      },
    ],
    required_disclosures: ["No guaranteed productivity outcome"],
    approval_requirements: ["Confirm final brand wording"],
    jurisdiction_notes: ["No regulated offer is included"],
  },
  "omnichannel-distribution/channel-pack": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    versions: [
      {
        channel: "blog",
        headline: "Evidence-backed agent work",
        body: "A complete article body",
        call_to_action: "Inspect the workflow",
        asset_roles: ["product screenshot"],
        disclosures: ["No guaranteed outcome"],
      },
      {
        channel: "linkedin",
        headline: "Trace the work",
        body: "A concise professional post",
        call_to_action: "Read the evidence",
        asset_roles: ["product screenshot"],
        disclosures: ["No guaranteed outcome"],
      },
    ],
    source_claim_map: [{ claim: "OpenCorvus has Expert Squads", source_urls: ["https://opencorvus.org/"] }],
    adaptation_notes: ["The same campaign truth is preserved"],
  },
  "omnichannel-distribution/measurement-plan": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    channel_metrics: [
      {
        channel: "blog",
        primary_metric: "qualified reads",
        supporting_metrics: ["time on page"],
        observation_window: "14 days",
      },
      {
        channel: "linkedin",
        primary_metric: "qualified clicks",
        supporting_metrics: ["saves"],
        observation_window: "7 days",
      },
    ],
    utm_naming: "utm_source=<channel>&utm_campaign=opencorvus-evidence",
    attribution_caveats: ["Cross-device journeys may not join"],
    reporting_cadence: "Weekly",
  },
  "omnichannel-distribution/distribution-plan": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    launch_order: ["blog", "linkedin"],
    schedule_slots: [
      { channel: "blog", timing: "Day 1", rationale: "Create the canonical long-form source" },
      { channel: "linkedin", timing: "Day 2", rationale: "Link to the canonical source" },
    ],
    channel_package_count: 2,
    measurement_checkpoints: ["Day 7 review"],
    unresolved_blockers: [],
    external_posting: "not-performed" as const,
  },
  "omnichannel-distribution/readiness-review": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    verdict: "ready" as const,
    checks: [
      {
        area: "channel coverage",
        result: "pass" as const,
        finding: "Both requested channels have complete packages",
        correction: null,
      },
    ],
    required_corrections: [],
    accepted_limitations: ["External posting is out of scope"],
    external_posting_boundary: "prepared-and-validated-only" as const,
  },
  "omnichannel-distribution/delivery": {
    workflow_id: OMNICHANNEL_WORKFLOW_ID,
    campaign_name: "OpenCorvus evidence campaign",
    canonical_manifest_path: "artifacts/omnichannel-distribution/manifest.json",
    canonical_schedule_path: "artifacts/omnichannel-distribution/schedule.csv",
    channel_directories: ["blog", "linkedin"],
    channel_count: 2,
    review_resolution: ["All readiness checks passed"],
    publish_mode: "prepared-not-posted" as const,
  },
}
