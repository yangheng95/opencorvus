import type { TraceEvent } from "./evidence-model"
import { comparePromptComposition, type PromptCompositionFingerprint } from "../../../src/session/prompt-composition"
import { type ProviderUsageRow } from "./provider-usage"

/**
 * Context-economics metric definitions.
 *
 * Defined in Phase 0 rather than in the phase that finally reports them: a
 * metric invented after the change it is meant to judge is a metric chosen to
 * flatter the change. `computable` says whether sealed evidence can answer it
 * today; the rest name what has to exist first.
 *
 * Every entry is a ratio, a count, or a share. None is a token ceiling — a
 * truncation gate buys its own metric by discarding the exact dates, URLs,
 * amounts and recipients strict scoring depends on.
 */
export const CONTEXT_ECONOMICS_METRICS = [
  {
    id: "fresh_input_per_case",
    unit: "tokens",
    direction: "lower_is_better",
    source: "provider_usage_ledger.input_tokens",
    computable: true,
  },
  {
    id: "cache_read_over_fresh_input",
    unit: "ratio",
    direction: "higher_is_better",
    source: "provider_usage_ledger.cache_read_tokens / input_tokens",
    computable: true,
  },
  {
    id: "agent_cache_hit",
    unit: "ratio",
    direction: "higher_is_better",
    source: "result.opencorvus.tokens_by_agent",
    computable: true,
  },
  {
    id: "model_calls_per_case",
    unit: "count",
    direction: "lower_is_better",
    source: "result.opencorvus.tokens.modelCalls",
    computable: true,
  },
  {
    id: "resent_prefix_tokens",
    unit: "tokens",
    direction: "lower_is_better",
    source: "trace.llm_request.promptComposition, consecutive calls per Session",
    computable: true,
  },
  {
    id: "stable_prefix_share",
    unit: "ratio",
    direction: "higher_is_better",
    source: "trace.llm_request.promptComposition, consecutive calls per Session",
    computable: true,
  },
  {
    id: "artifact_reads_per_agent",
    unit: "count",
    direction: "lower_is_better",
    source: "runtime-database-snapshot part projection, tool=artifact_read",
    computable: true,
  },
  {
    id: "first_business_write_share",
    unit: "ratio",
    direction: "lower_is_better",
    source: "automationbench-events.jsonl write operations against run duration",
    computable: true,
  },
  {
    id: "last_write_to_terminal_ms",
    unit: "milliseconds",
    direction: "lower_is_better",
    source: "automationbench-events.jsonl last write against terminal board time",
    computable: true,
  },
  {
    id: "repeat_obligation_cycles",
    unit: "count",
    direction: "lower_is_better",
    source: "obligation ledger",
    computable: false,
  },
] as const

type LLMRequestTraceEvent = {
  kind?: unknown
  sessionID?: unknown
  agentName?: unknown
  payload?: { promptComposition?: PromptCompositionFingerprint }
}

/**
 * Per-Session prompt reuse, derived from consecutive `llm_request` fingerprints.
 *
 * "Duplicated input" is defined here as tokens the Session had already sent in
 * an earlier call and paid for again because a block ahead of them changed.
 * That is a Host-side account of what *could* have been cached, not a claim
 * about what the Provider did cache — a cache read is a property of one common
 * prefix and cannot be decomposed per block. Comparing this series against the
 * ledger's own `cache_read_tokens` is what confirms or refutes the hypothesis.
 */
export function analyzePromptComposition(traceEvents: unknown[]) {
  const bySession = new Map<string, PromptCompositionFingerprint[]>()
  for (const raw of traceEvents) {
    const event = raw as LLMRequestTraceEvent
    if (event?.kind !== "llm_request") continue
    const fingerprint = event.payload?.promptComposition
    if (!fingerprint || typeof event.sessionID !== "string") continue
    const current = bySession.get(event.sessionID) ?? []
    current.push(fingerprint)
    bySession.set(event.sessionID, current)
  }
  const sessions = [...bySession.entries()].map(([sessionID, fingerprints]) => {
    let stableTokens = 0
    let divergentTokens = 0
    let resentTokens = 0
    let appendOnlyCalls = 0
    let physicalSystemChanges = 0
    const firstDivergentLabels: Record<string, number> = {}
    const seenDigests = new Set<string>()
    for (const [index, fingerprint] of fingerprints.entries()) {
      const divergence = comparePromptComposition(index === 0 ? undefined : fingerprints[index - 1], fingerprint)
      if (
        index > 0 &&
        fingerprints[index - 1]?.physicalSystem?.sha256 !== undefined &&
        fingerprint.physicalSystem?.sha256 !== undefined &&
        fingerprints[index - 1]!.physicalSystem!.sha256 !== fingerprint.physicalSystem.sha256
      ) {
        physicalSystemChanges += 1
      }
      stableTokens += divergence.stablePrefixTokensEst
      divergentTokens += divergence.divergentTokensEst
      if (divergence.appendOnly) appendOnlyCalls += 1
      if (divergence.comparable && divergence.firstDivergentLabel) {
        firstDivergentLabels[divergence.firstDivergentLabel] =
          (firstDivergentLabels[divergence.firstDivergentLabel] ?? 0) + 1
      }
      for (const [blockIndex, block] of fingerprint.blocks.entries()) {
        // A block at or past the divergence point is re-sent as fresh input.
        // If its exact digest was already sent by this Session, the Host paid
        // twice for text that never changed.
        if (blockIndex >= divergence.firstDivergentIndex && seenDigests.has(block.sha256)) {
          resentTokens += block.tokensEst
        }
        seenDigests.add(block.sha256)
      }
    }
    const total = stableTokens + divergentTokens
    return {
      session_id: sessionID,
      calls: fingerprints.length,
      stable_prefix_tokens_est: stableTokens,
      divergent_tokens_est: divergentTokens,
      resent_prefix_tokens_est: resentTokens,
      stable_prefix_share: total === 0 ? null : stableTokens / total,
      append_only_calls: appendOnlyCalls,
      physical_system_changes: physicalSystemChanges,
      first_divergent_labels: firstDivergentLabels,
    }
  })
  const totals = sessions.reduce(
    (sum, item) => ({
      calls: sum.calls + item.calls,
      stable: sum.stable + item.stable_prefix_tokens_est,
      divergent: sum.divergent + item.divergent_tokens_est,
      resent: sum.resent + item.resent_prefix_tokens_est,
      physicalSystemChanges: sum.physicalSystemChanges + item.physical_system_changes,
    }),
    { calls: 0, stable: 0, divergent: 0, resent: 0, physicalSystemChanges: 0 },
  )
  return {
    sessions: sessions.sort((left, right) => right.divergent_tokens_est - left.divergent_tokens_est),
    calls: totals.calls,
    stable_prefix_tokens_est: totals.stable,
    divergent_tokens_est: totals.divergent,
    resent_prefix_tokens_est: totals.resent,
    physical_system_changes: totals.physicalSystemChanges,
    stable_prefix_share:
      totals.stable + totals.divergent === 0 ? null : totals.stable / (totals.stable + totals.divergent),
  }
}

/**
 * Fail-closed coverage receipt for a run produced by the instrumented runner.
 * `LLM.stream` emits `llm_request` before invoking the Provider, while a
 * session-purpose usage row exists only when that attempt returns usage. A
 * timed-out or otherwise failed attempt therefore has a fingerprint and no
 * usage row. The unsafe direction is the inverse: usage attributed to a
 * Session/Agent without a fingerprinted request attempt.
 */
export function auditPromptCompositionCoverage(traceEvents: unknown[], providerRows: ProviderUsageRow[]) {
  const requests = traceEvents.filter((raw) => {
    const event = raw as LLMRequestTraceEvent
    return event?.kind === "llm_request" && typeof event.sessionID === "string"
  }) as LLMRequestTraceEvent[]
  const fingerprinted = requests.filter((event) => event.payload?.promptComposition !== undefined)
  const sessionUsageRows = providerRows.filter((row) => row.purpose === "session")
  const violations: string[] = []
  if (requests.length === 0) violations.push("no_llm_request_events")
  if (fingerprinted.length !== requests.length) {
    violations.push(`missing_fingerprints:${requests.length - fingerprinted.length}`)
  }
  const requestCounts = new Map<string, number>()
  for (const event of requests) {
    if (typeof event.agentName !== "string" || !event.agentName) {
      violations.push(`unattributed_request_event:${String(event.sessionID)}`)
      continue
    }
    const key = `${event.sessionID}\u0000${event.agentName}`
    requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1)
  }
  const usageCounts = new Map<string, number>()
  for (const [index, row] of sessionUsageRows.entries()) {
    if (!row.session_id || !row.agent_id) {
      violations.push(`unattributed_session_usage:${row.id || index}`)
      continue
    }
    const key = `${row.session_id}\u0000${row.agent_id}`
    usageCounts.set(key, (usageCounts.get(key) ?? 0) + 1)
  }
  for (const [key, usageCount] of [...usageCounts.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const requestCount = requestCounts.get(key) ?? 0
    if (usageCount <= requestCount) continue
    const [sessionID, agentID] = key.split("\u0000")
    violations.push(`usage_without_request_attempt:${sessionID}:${agentID}:${usageCount}:${requestCount}`)
  }
  const requestAttemptsWithoutUsage = [...requestCounts.entries()].reduce(
    (total, [key, requestCount]) => total + Math.max(0, requestCount - (usageCounts.get(key) ?? 0)),
    0,
  )
  return {
    passed: violations.length === 0,
    request_events: requests.length,
    fingerprinted_events: fingerprinted.length,
    session_usage_rows: sessionUsageRows.length,
    request_attempts_without_usage: requestAttemptsWithoutUsage,
    violations,
  }
}

/** Prompt fingerprints exist only on Task-bound AgentTrace; Mission usage remains ledger-only by architecture. */
export function auditTaskBoundPromptCompositionCoverage(input: {
  traceEvents: unknown[]
  providerRows: ProviderUsageRow[]
  missionSessionID: string
}) {
  const traceSessionIDs = new Set(
    input.traceEvents
      .map((raw) => (raw as TraceEvent)?.sessionID)
      .filter((value): value is string => typeof value === "string"),
  )
  const taskSessionUsage = input.providerRows.filter(
    (row) =>
      row.purpose === "session" && row.session_id !== input.missionSessionID && typeof row.session_id === "string",
  )
  const untracedTaskUsage = taskSessionUsage.filter((row) => !traceSessionIDs.has(row.session_id!))
  const tracedTaskUsage = taskSessionUsage.filter((row) => traceSessionIDs.has(row.session_id!))
  const hasTaskRequestEvents = input.traceEvents.some(
    (raw) => (raw as TraceEvent)?.kind === "llm_request" && (raw as TraceEvent)?.sessionID !== input.missionSessionID,
  )
  const coverage =
    tracedTaskUsage.length > 0 || hasTaskRequestEvents
      ? auditPromptCompositionCoverage(input.traceEvents, tracedTaskUsage)
      : {
          passed: true,
          request_events: 0,
          fingerprinted_events: 0,
          session_usage_rows: 0,
          request_attempts_without_usage: 0,
          violations: [] as string[],
        }
  const violations = [
    ...coverage.violations,
    ...untracedTaskUsage.map((row) => `task_usage_without_task_trace:${row.id}`),
  ]
  return {
    passed: violations.length === 0,
    scope: "task_bound_agent_trace",
    mission_session_id: input.missionSessionID,
    mission_usage_rows: input.providerRows.filter(
      (row) => row.purpose === "session" && row.session_id === input.missionSessionID,
    ).length,
    task_usage_rows: taskSessionUsage.length,
    traced_task_session_ids: [...traceSessionIDs].sort(),
    request_events: coverage.request_events,
    fingerprinted_events: coverage.fingerprinted_events,
    session_usage_rows: coverage.session_usage_rows,
    request_attempts_without_usage: coverage.request_attempts_without_usage,
    violations,
  }
}
