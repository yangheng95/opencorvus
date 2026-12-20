import fuzzysort from "fuzzysort"
import {
  type ArtifactCatalogEntry,
  type ArtifactSearchInput,
  type ArtifactSearchPage,
} from "@opencorvus-ai/plugin/artifact-catalog"
import {
  type CatalogCandidate,
  ARTIFACT_FUZZY_SCORE_MINIMUM,
  CATALOG_SOURCE_ORDER,
  compareCodeUnits,
  type CatalogSourceSnapshot,
  sha256,
  stableJSON,
  CATALOG_FACET_VALUE_LIMIT,
} from "./model"

const MATCH_MODE_RANK: Record<NonNullable<ArtifactCatalogEntry["match"]>["tier"], number> = {
  exact_identity: 0,
  exact_label: 1,
  exact_metadata_value: 2,
  label_prefix: 3,
  label_substring: 4,
  metadata_substring: 5,
  fuzzy_label: 6,
  fuzzy_metadata: 7,
}

export function candidateMatch(
  candidate: CatalogCandidate,
  query: NonNullable<ArtifactSearchInput["query"]>,
): NonNullable<ArtifactCatalogEntry["match"]> | undefined {
  const needle = query.text.normalize("NFKC").toLowerCase()
  if (candidate.identitySearchText.split("\n").includes(needle)) {
    return { tier: "exact_identity", matched_fields: ["identity"] }
  }
  if (candidate.labelSearchText === needle) {
    return { tier: "exact_label", matched_fields: ["label"] }
  }
  if (candidate.searchText.split("\n").includes(needle)) {
    return { tier: "exact_metadata_value", matched_fields: ["metadata"] }
  }
  if (candidate.labelSearchText.startsWith(needle)) {
    return { tier: "label_prefix", matched_fields: ["label"] }
  }
  if (candidate.labelSearchText.includes(needle)) {
    return { tier: "label_substring", matched_fields: ["label"] }
  }
  if (candidate.searchText.includes(needle)) {
    return { tier: "metadata_substring", matched_fields: ["metadata"] }
  }
  if (query.mode !== "fuzzy") return undefined
  const label = fuzzysort.single(needle, candidate.labelSearchText)
  if (label && label.score >= ARTIFACT_FUZZY_SCORE_MINIMUM) {
    return { tier: "fuzzy_label", score: label.score, matched_fields: ["label"] }
  }
  const metadata = fuzzysort.single(needle, candidate.searchText)
  if (metadata && metadata.score >= ARTIFACT_FUZZY_SCORE_MINIMUM) {
    return { tier: "fuzzy_metadata", score: metadata.score, matched_fields: ["metadata"] }
  }
  return undefined
}

function candidateTime(candidate: CatalogCandidate): number {
  return candidate.entry.updated_at_ms ?? candidate.entry.created_at_ms
}

function compareStableIdentity(left: CatalogCandidate, right: CatalogCandidate): number {
  return (
    CATALOG_SOURCE_ORDER[left.entry.source] - CATALOG_SOURCE_ORDER[right.entry.source] ||
    compareCodeUnits(left.stableID, right.stableID)
  )
}

export function compareCandidates(
  left: CatalogCandidate,
  right: CatalogCandidate,
  sort: NonNullable<ArtifactSearchInput["sort"]>,
): number {
  if (sort === "relevance") {
    const leftMatch = left.match
    const rightMatch = right.match
    return (
      (leftMatch ? MATCH_MODE_RANK[leftMatch.tier] : Number.MAX_SAFE_INTEGER) -
        (rightMatch ? MATCH_MODE_RANK[rightMatch.tier] : Number.MAX_SAFE_INTEGER) ||
      (rightMatch?.score ?? 0) - (leftMatch?.score ?? 0) ||
      candidateTime(right) - candidateTime(left) ||
      compareStableIdentity(left, right)
    )
  }
  if (sort === "name") {
    return (
      compareCodeUnits(
        left.exactLabel.normalize("NFKC").toLowerCase(),
        right.exactLabel.normalize("NFKC").toLowerCase(),
      ) ||
      compareCodeUnits(left.exactLabel, right.exactLabel) ||
      candidateTime(right) - candidateTime(left) ||
      compareStableIdentity(left, right)
    )
  }
  return (
    (sort === "oldest" ? candidateTime(left) - candidateTime(right) : candidateTime(right) - candidateTime(left)) ||
    compareStableIdentity(left, right)
  )
}

export function candidateSortTuple(
  candidate: CatalogCandidate,
  sort: NonNullable<ArtifactSearchInput["sort"]>,
): readonly (string | number)[] {
  const stableTail = [CATALOG_SOURCE_ORDER[candidate.entry.source], candidate.stableID] as const
  if (sort === "relevance") {
    return [
      candidate.match ? MATCH_MODE_RANK[candidate.match.tier] : Number.MAX_SAFE_INTEGER,
      -(candidate.match?.score ?? 0),
      -candidateTime(candidate),
      ...stableTail,
    ]
  }
  if (sort === "name") {
    return [
      candidate.exactLabel.normalize("NFKC").toLowerCase(),
      candidate.exactLabel,
      -candidateTime(candidate),
      ...stableTail,
    ]
  }
  return [sort === "oldest" ? candidateTime(candidate) : -candidateTime(candidate), ...stableTail]
}

export function sourceSnapshot(
  source: ArtifactCatalogEntry["source"],
  candidates: readonly CatalogCandidate[],
): CatalogSourceSnapshot {
  const membership = candidates
    .filter((candidate) => candidate.entry.source === source)
    .sort((left, right) => compareCodeUnits(left.stableID, right.stableID))
    .map((candidate) => ({
      entry: candidate.entry,
      engine_catalog_revision: candidate.engineCatalogRevision,
      snapshot_sequence: candidate.snapshotSequence,
      search_text: candidate.searchText,
      resource_media_types: candidate.resourceMediaTypes,
      search_metadata_truncated: candidate.searchMetadataTruncated,
    }))
  return {
    source,
    membershipSHA256: sha256(stableJSON(membership)),
    catalogTotal: membership.length,
  }
}

export function matchesFilters(candidate: CatalogCandidate, input: ArtifactSearchInput): boolean {
  const entry = candidate.entry
  if (input.sources && !input.sources.includes(entry.source)) return false
  if (input.kinds && !input.kinds.includes(entry.kind)) return false
  if (input.labels && !input.labels.includes(candidate.exactLabel)) return false
  if (input.artifact_types && (!entry.artifact_type || !input.artifact_types.includes(entry.artifact_type))) {
    return false
  }
  if (
    input.import_source_task_ids &&
    (!entry.import_source_task_id || !input.import_source_task_ids.includes(entry.import_source_task_id))
  ) {
    return false
  }
  if (input.media_types && !input.media_types.some((mediaType) => candidate.resourceMediaTypes.includes(mediaType))) {
    return false
  }
  if (input.goal_ids && (!entry.goal_id || !input.goal_ids.includes(entry.goal_id))) return false
  if (
    input.producer_agent_ids &&
    (!entry.producer ||
      (entry.producer.owner_kind !== "projected-scheduler" && entry.producer.owner_kind !== "projected-worker") ||
      !input.producer_agent_ids.includes(entry.producer.agent_id))
  ) {
    return false
  }
  if (
    input.producer_squad_ids &&
    (!entry.producer ||
      (entry.producer.owner_kind !== "projected-scheduler" && entry.producer.owner_kind !== "projected-worker") ||
      !input.producer_squad_ids.includes(entry.producer.expert_squad_id))
  ) {
    return false
  }
  if (
    input.producer_session_ids &&
    (!entry.producer ||
      entry.producer.owner_kind === "core" ||
      !input.producer_session_ids.includes(entry.producer.session_id))
  ) {
    return false
  }
  if (input.created_at_or_after_ms !== undefined && entry.created_at_ms < input.created_at_or_after_ms) {
    return false
  }
  if (input.created_before_ms !== undefined && entry.created_at_ms >= input.created_before_ms) return false
  return true
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareCodeUnits)
}

export function facets(candidates: readonly CatalogCandidate[]): ArtifactSearchPage["facets"] {
  const times = candidates.map((candidate) => candidate.entry.created_at_ms)
  const sources = sortedUnique(candidates.map((candidate) => candidate.entry.source))
  const kinds = sortedUnique(candidates.map((candidate) => candidate.entry.kind))
  const artifactTypes = sortedUnique(
    candidates.flatMap((candidate) => (candidate.entry.artifact_type ? [candidate.entry.artifact_type] : [])),
  )
  const producerAgentIDs = sortedUnique(
    candidates.flatMap((candidate) =>
      candidate.entry.producer &&
      (candidate.entry.producer.owner_kind === "projected-scheduler" ||
        candidate.entry.producer.owner_kind === "projected-worker")
        ? [candidate.entry.producer.agent_id]
        : [],
    ),
  )
  const producerSquadIDs = sortedUnique(
    candidates.flatMap((candidate) =>
      candidate.entry.producer &&
      (candidate.entry.producer.owner_kind === "projected-scheduler" ||
        candidate.entry.producer.owner_kind === "projected-worker")
        ? [candidate.entry.producer.expert_squad_id]
        : [],
    ),
  )
  const producerSessionIDs = sortedUnique(
    candidates.flatMap((candidate) =>
      candidate.entry.producer && candidate.entry.producer.owner_kind !== "core"
        ? [candidate.entry.producer.session_id]
        : [],
    ),
  )
  const goalIDs = sortedUnique(
    candidates.flatMap((candidate) => (candidate.entry.goal_id ? [candidate.entry.goal_id] : [])),
  )
  const importSourceTaskIDs = sortedUnique(
    candidates.flatMap((candidate) =>
      candidate.entry.import_source_task_id ? [candidate.entry.import_source_task_id] : [],
    ),
  )
  const mediaTypes = sortedUnique(candidates.flatMap((candidate) => candidate.resourceMediaTypes))
  const lists = [
    sources,
    kinds,
    artifactTypes,
    producerAgentIDs,
    producerSquadIDs,
    producerSessionIDs,
    goalIDs,
    importSourceTaskIDs,
    mediaTypes,
  ]
  return {
    sources: sources.slice(0, CATALOG_FACET_VALUE_LIMIT) as ArtifactSearchPage["facets"]["sources"],
    kinds: kinds.slice(0, CATALOG_FACET_VALUE_LIMIT),
    artifact_types: artifactTypes.slice(0, CATALOG_FACET_VALUE_LIMIT),
    producer_agent_ids: producerAgentIDs.slice(0, CATALOG_FACET_VALUE_LIMIT),
    producer_squad_ids: producerSquadIDs.slice(0, CATALOG_FACET_VALUE_LIMIT),
    producer_session_ids: producerSessionIDs.slice(0, CATALOG_FACET_VALUE_LIMIT),
    goal_ids: goalIDs.slice(0, CATALOG_FACET_VALUE_LIMIT),
    import_source_task_ids: importSourceTaskIDs.slice(0, CATALOG_FACET_VALUE_LIMIT),
    media_types: mediaTypes.slice(0, CATALOG_FACET_VALUE_LIMIT) as ArtifactSearchPage["facets"]["media_types"],
    created_at_min_ms: times.length > 0 ? Math.min(...times) : null,
    created_at_max_ms: times.length > 0 ? Math.max(...times) : null,
    truncated:
      lists.some((values) => values.length > CATALOG_FACET_VALUE_LIMIT) ||
      candidates.some((candidate) => candidate.entry.resource_media_types_truncated),
  }
}

function unmatchedValues(requested: readonly string[] | undefined, available: readonly string[]): string[] {
  if (!requested) return []
  const values = new Set(available)
  return requested.filter((value) => !values.has(value))
}

export function searchResolution(input: {
  parsed: ArtifactSearchInput
  sources: ArtifactCatalogEntry["source"][]
  candidates: readonly CatalogCandidate[]
  queryCandidates: readonly CatalogCandidate[]
  filteredTotal: number
  providerErrors: ArtifactSearchPage["provider_errors"]
}): ArtifactSearchPage["resolution"] {
  const available = {
    sources: sortedUnique(input.candidates.map((candidate) => candidate.entry.source)),
    kinds: sortedUnique(input.candidates.map((candidate) => candidate.entry.kind)),
    artifact_types: sortedUnique(
      input.candidates.flatMap((candidate) => (candidate.entry.artifact_type ? [candidate.entry.artifact_type] : [])),
    ),
    labels: sortedUnique(input.candidates.map((candidate) => candidate.exactLabel)),
    producer_agent_ids: sortedUnique(
      input.candidates.flatMap((candidate) =>
        candidate.entry.producer &&
        (candidate.entry.producer.owner_kind === "projected-scheduler" ||
          candidate.entry.producer.owner_kind === "projected-worker")
          ? [candidate.entry.producer.agent_id]
          : [],
      ),
    ),
    producer_squad_ids: sortedUnique(
      input.candidates.flatMap((candidate) =>
        candidate.entry.producer &&
        (candidate.entry.producer.owner_kind === "projected-scheduler" ||
          candidate.entry.producer.owner_kind === "projected-worker")
          ? [candidate.entry.producer.expert_squad_id]
          : [],
      ),
    ),
    producer_session_ids: sortedUnique(
      input.candidates.flatMap((candidate) =>
        candidate.entry.producer && candidate.entry.producer.owner_kind !== "core"
          ? [candidate.entry.producer.session_id]
          : [],
      ),
    ),
    goal_ids: sortedUnique(
      input.candidates.flatMap((candidate) => (candidate.entry.goal_id ? [candidate.entry.goal_id] : [])),
    ),
    import_source_task_ids: sortedUnique(
      input.candidates.flatMap((candidate) =>
        candidate.entry.import_source_task_id ? [candidate.entry.import_source_task_id] : [],
      ),
    ),
    media_types: sortedUnique(input.candidates.flatMap((candidate) => candidate.resourceMediaTypes)),
  }
  const limitations: ArtifactSearchPage["resolution"]["limitations"] = [
    ...(input.providerErrors.length > 0 ? ["provider_error" as const] : []),
    ...(input.parsed.query && input.queryCandidates.some((candidate) => candidate.searchMetadataTruncated)
      ? ["metadata_truncated" as const]
      : []),
  ]
  const unmatchedFilters = {
    sources: unmatchedValues(
      input.parsed.sources,
      available.sources,
    ) as ArtifactSearchPage["resolution"]["unmatched_filters"]["sources"],
    kinds: unmatchedValues(input.parsed.kinds, available.kinds),
    artifact_types: unmatchedValues(
      input.parsed.artifact_types,
      available.artifact_types,
    ) as ArtifactSearchPage["resolution"]["unmatched_filters"]["artifact_types"],
    labels: unmatchedValues(input.parsed.labels, available.labels),
    producer_agent_ids: unmatchedValues(input.parsed.producer_agent_ids, available.producer_agent_ids),
    producer_squad_ids: unmatchedValues(input.parsed.producer_squad_ids, available.producer_squad_ids),
    producer_session_ids: unmatchedValues(input.parsed.producer_session_ids, available.producer_session_ids),
    goal_ids: unmatchedValues(input.parsed.goal_ids, available.goal_ids),
    import_source_task_ids: unmatchedValues(input.parsed.import_source_task_ids, available.import_source_task_ids),
    media_types: unmatchedValues(
      input.parsed.media_types,
      available.media_types,
    ) as ArtifactSearchPage["resolution"]["unmatched_filters"]["media_types"],
  }
  const anyUnmatched = Object.values(unmatchedFilters).some((values) => values.length > 0)
  return {
    scope: { sources: input.sources, version_scope: input.parsed.version_scope },
    status:
      input.filteredTotal >= 2
        ? "ambiguous_candidates"
        : limitations.length > 0
          ? "incomplete_catalog"
          : input.filteredTotal === 0
            ? "no_match"
            : "unique_candidate",
    candidate_count: input.filteredTotal,
    unmatched_filters: unmatchedFilters,
    filter_intersection_empty: input.filteredTotal === 0 && !anyUnmatched,
    limitations,
  }
}
