import { sql } from "@/storage/db"

// The absence of a projection version identifies pre-provenance capsules.
// Keep the historical measurements and holdout ownership, never replay them.
export const evidenceProjection = 2
export const currentEvidence = sql`coalesce(json_extract(spec_ref,'$.evidenceProjection'),0)=${evidenceProjection}`
