import { sql } from "drizzle-orm"
import { check, index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core"

import { Identifier } from "@/id/id"

export type UsagePurpose =
  | "session"
  | "rsi"
  | "project_memory"
  | "global-memory"
  | "provider-connectivity"
  | "vcs-commit-message"
  | "metric-judge"
  | "acceptance-translation"
  | "other"

export type UsageBillingStatus = "priced" | "unpriced" | "unknown"

export const ProviderUsageEventTable = sqliteTable(
  "provider_usage_event",
  {
    id: text()
      .primaryKey()
      .$default(() => Identifier.ascending("provider_usage")),
    occurred_at: integer().notNull(),
    provider_id: text().notNull(),
    model_id: text().notNull(),
    purpose: text().notNull().$type<UsagePurpose>(),
    input_tokens: integer().notNull(),
    output_tokens: integer().notNull(),
    reasoning_tokens: integer().notNull(),
    cache_read_tokens: integer().notNull(),
    cache_write_tokens: integer().notNull(),
    total_tokens: integer().notNull(),
    cost_usd: real().notNull(),
    billing_status: text().notNull().$type<UsageBillingStatus>(),
    /** Durable project identity bound when the usage event was recorded so physical
     *  session deletion preserves project-level historical accounting. */
    project_id: text(),
    /** Session that issued the Provider call, when one owns it. Non-Session purposes
     *  (Provider connectivity probes, commit-message helpers) leave both identities null.
     *  Without these, a multi-Agent Task's token cost can only be re-derived by matching
     *  transcript timestamps, which cannot separate concurrent workers. */
    session_id: text(),
    /** Projected Agent identity inside that Session. */
    agent_id: text(),
    /** Authoritative Provider activity request ID linking a measured receipt to its attempt. */
    provider_activity_id: text(),
    /** Zero-based physical step ordinal inside the owning stream/activity. */
    step_ordinal: integer(),
  },
  (table) => [
    index("provider_usage_event_time_idx").on(table.occurred_at, table.id),
    index("provider_usage_event_project_time_idx").on(table.project_id, table.occurred_at, table.id),
    index("provider_usage_event_session_time_idx").on(table.session_id, table.occurred_at, table.id),
    index("provider_usage_event_provider_time_idx").on(table.provider_id, table.occurred_at, table.id),
    index("provider_usage_event_model_time_idx").on(table.provider_id, table.model_id, table.occurred_at, table.id),
    index("provider_usage_event_activity_idx").on(table.provider_activity_id),
  ],
)

export type UnmeasuredProviderAttemptOutcome = "aborted" | "failed"

/** Content-free ledger of interrupted or failed provider attempts that produced
 *  no token usage receipt. Detached from session foreign keys so physical session
 *  deletion preserves global and project accounting parity with `provider_usage_event`. */
export const ProviderUnmeasuredAttemptTable = sqliteTable(
  "provider_unmeasured_attempt",
  {
    request_id: text().primaryKey(),
    occurred_at: integer().notNull(),
    project_id: text(),
    session_id: text(),
    outcome: text().notNull().$type<UnmeasuredProviderAttemptOutcome>(),
    /** Non-content model dimensions preserved across physical session deletion for per-model breakdowns. */
    provider_id: text(),
    model_id: text(),
    agent_id: text(),
  },
  (table) => [
    check("provider_unmeasured_attempt_outcome_check", sql`${table.outcome} IN ('aborted', 'failed')`),
    index("provider_unmeasured_attempt_time_idx").on(table.occurred_at, table.request_id),
    index("provider_unmeasured_attempt_session_time_idx").on(table.session_id, table.occurred_at, table.request_id),
    index("provider_unmeasured_attempt_project_time_idx").on(table.project_id, table.occurred_at, table.request_id),
    index("provider_unmeasured_attempt_model_time_idx").on(table.provider_id, table.model_id, table.occurred_at, table.request_id),
  ],
)
