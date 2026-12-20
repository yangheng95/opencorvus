import {
  type TaskArtifactReadAuthority,
  type TaskArtifactSnapshotRecord,
  withTaskArtifactSnapshotCatalog,
} from "@/task-artifact/store"
import { requireTask } from "@/engine/store"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import {
  type ArtifactSearchRequest,
  ArtifactSearchInputSchema,
  type ArtifactCatalogEntry,
  type ArtifactSearchPage,
  ArtifactCatalogEntrySchema,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { normalizedSearchInput, filterDigest, authorityDigest, decodeCursor, encodeCursor } from "./cursor"
import {
  compareCodeUnits,
  type EngineCatalogRow,
  CATALOG_SOURCE_ORDER,
  stableJSON,
  ARTIFACT_SEARCH_ABI_VERSION,
} from "./model"
import {
  latestEngineCatalogRevision,
  engineRows,
  referencedEngineResourceSnapshots,
  snapshotIdentityKey,
  engineCandidate,
} from "./engine-candidates"
import { snapshotCandidates } from "./snapshot-candidates"
import {
  sourceSnapshot,
  matchesFilters,
  candidateMatch,
  compareCandidates,
  candidateSortTuple,
  facets,
  searchResolution,
} from "./ranking"
import { type TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"

/** Half-open empty windows occur only at the end, including for zero-byte artifacts. */
export function artifactCatalogAuthority(taskID: string): TaskArtifactReadAuthority {
  const task = requireTask(taskID)
  return {
    projectID: task.project_id,
    projectDirectory: taskPrimaryProjectRoot(taskID, { activeProjectID: task.project_id }),
    taskID,
  }
}

type TaskArtifactSearch = {
  authority: TaskArtifactReadAuthority
  search: ArtifactSearchRequest
}

type VerifiedSnapshots = Map<string, TaskArtifactSnapshotRecord[]>

async function prepareArtifactSearch(input: TaskArtifactSearch, verified?: VerifiedSnapshots) {
  const parsed = normalizedSearchInput(ArtifactSearchInputSchema.parse(input.search))
  const filterSHA256 = filterDigest(parsed)
  const scopeSHA256 = authorityDigest(input.authority)
  const requestedSources: ArtifactCatalogEntry["source"][] = [
    ...(parsed.sources ?? ["engine_artifact", "task_artifact"]),
  ].sort(compareCodeUnits)
  const cursor = parsed.cursor ? decodeCursor(parsed.cursor) : undefined
  if (cursor && cursor.authoritySHA256 !== scopeSHA256) {
    throw new Error("artifact_search cursor belongs to another Task authority")
  }
  if (cursor && cursor.filtersSHA256 !== filterSHA256) {
    throw new Error("artifact_search cursor does not belong to the supplied filters")
  }
  if (cursor) {
    const cursorSources = [...cursor.availableSources, ...cursor.providerErrors.map((error) => error.source)].sort(
      compareCodeUnits,
    )
    if (
      cursorSources.length !== requestedSources.length ||
      cursorSources.some((source, index) => source !== requestedSources[index])
    ) {
      throw new Error("artifact_search cursor provider state does not belong to the supplied filters")
    }
  }
  const previousProviderErrors = cursor?.providerErrors ?? []
  const activeSources = cursor?.availableSources ?? requestedSources
  const engineCatalogRevisionUpper = cursor?.engineCatalogRevisionUpper ?? latestEngineCatalogRevision()
  let catalogEngineRows: readonly EngineCatalogRow[] | undefined
  const loadCatalogEngineRows = () =>
    (catalogEngineRows ??= engineRows(input.authority.taskID, engineCatalogRevisionUpper, parsed.version_scope))
  let resourceReferenceRows: readonly EngineCatalogRow[] | undefined
  const loadResourceReferenceRows = () =>
    (resourceReferenceRows ??= loadCatalogEngineRows().filter((row) => row.resourceCount > 0))
  const loadSnapshots = async () => {
    // Only reuse a completed, reference-checked read within this tool invocation.
    // Cursor bounds and membership checks still apply to each query below.
    const key = JSON.stringify([
      scopeSHA256,
      input.authority.projectDirectory,
      engineCatalogRevisionUpper,
      parsed.version_scope,
    ])
    const existing = verified?.get(key)
    if (existing) return existing
    const snapshots = await withTaskArtifactSnapshotCatalog(input.authority, (records) => {
      const referenced = referencedEngineResourceSnapshots(loadResourceReferenceRows())
      const committed = new Set(records.map((record) => snapshotIdentityKey(record.identity)))
      for (const [identityKey, identity] of referenced) {
        if (!committed.has(identityKey)) {
          throw new Error(
            `Task Artifact catalog is missing referenced snapshot ${identity.snapshot_id} with its exact identity`,
          )
        }
      }
      return records.filter((record) =>
        record.manifest.snapshot_kind === "catalog"
          ? parsed.version_scope !== "historical"
          : referenced.has(snapshotIdentityKey(record.identity)),
      )
    })
    verified?.set(key, snapshots)
    return snapshots
  }
  const providerResults = await Promise.all(
    activeSources.map(async (source) => {
      try {
        return source === "engine_artifact"
          ? ({
              source,
              engine: loadCatalogEngineRows(),
              snapshots: [],
            } as const)
          : ({
              source,
              engine: [],
              snapshots: await loadSnapshots(),
            } as const)
      } catch (cause) {
        const rawMessage = cause instanceof Error ? cause.message : String(cause)
        const message = rawMessage.length > 2_048 ? `${rawMessage.slice(0, 2_045)}...` : rawMessage
        return { source, error: message || "Unknown Artifact catalog provider error" } as const
      }
    }),
  )
  const providerReadErrors: ArtifactSearchPage["provider_errors"] = providerResults.flatMap((result) => {
    if (!("error" in result)) return []
    return [{ source: result.source, message: result.error ?? "Unknown Artifact catalog provider error" }]
  })
  const engine: EngineCatalogRow[] = []
  const snapshots: TaskArtifactSnapshotRecord[] = []
  for (const result of providerResults) {
    if ("error" in result) continue
    engine.push(...result.engine)
    snapshots.push(...result.snapshots)
  }
  const allCandidates = [...engine.map(engineCandidate), ...snapshots.flatMap(snapshotCandidates)]
  const snapshotSequenceUpper =
    cursor?.snapshotSequenceUpper ?? Math.max(0, ...snapshots.map((record) => record.manifest.publication_sequence))
  const frozenCandidates = allCandidates.filter(
    (candidate) => candidate.snapshotSequence === null || candidate.snapshotSequence <= snapshotSequenceUpper,
  )
  const initialSourceSnapshots = requestedSources
    .filter((source) => !providerReadErrors.some((error) => error.source === source))
    .map((source) => sourceSnapshot(source, frozenCandidates))
  const expectedSourceSnapshots = cursor?.sourceSnapshots ?? initialSourceSnapshots
  const membershipDriftErrors: ArtifactSearchPage["provider_errors"] = cursor
    ? providerResults.flatMap((result) => {
        if ("error" in result) return []
        const expected = expectedSourceSnapshots.find((snapshot) => snapshot.source === result.source)
        const current = sourceSnapshot(result.source, frozenCandidates)
        if (
          expected &&
          expected.catalogTotal === current.catalogTotal &&
          expected.membershipSHA256 === current.membershipSHA256
        ) {
          return []
        }
        return [
          {
            source: result.source,
            message:
              "Stable Artifact catalog membership changed during cursor pagination; start a new artifact_search.",
          },
        ]
      })
    : []
  const currentProviderErrors = [...providerReadErrors, ...membershipDriftErrors]
  const providerErrors = [...previousProviderErrors, ...currentProviderErrors].sort(
    (left, right) => CATALOG_SOURCE_ORDER[left.source] - CATALOG_SOURCE_ORDER[right.source],
  )
  const availableSources = providerResults
    .filter((result) => !("error" in result) && !membershipDriftErrors.some((error) => error.source === result.source))
    .map((result) => result.source)
    .sort((left, right) => CATALOG_SOURCE_ORDER[left] - CATALOG_SOURCE_ORDER[right])
  const stableCandidates = frozenCandidates.filter((candidate) => availableSources.includes(candidate.entry.source))
  const structuredFiltered = stableCandidates.filter((candidate) => matchesFilters(candidate, parsed))
  const filtered = structuredFiltered
    .flatMap((candidate) => {
      if (!parsed.query) return [candidate]
      const match = candidateMatch(candidate, parsed.query)
      return match ? [{ ...candidate, match }] : []
    })
    .sort((left, right) => compareCandidates(left, right, parsed.sort!))
  return {
    parsed,
    cursor,
    requestedSources,
    membershipDriftErrors,
    stableCandidates,
    structuredFiltered,
    filtered,
    cursorState: {
      authoritySHA256: scopeSHA256,
      filtersSHA256: filterSHA256,
      engineCatalogRevisionUpper,
      snapshotSequenceUpper,
      catalogTotal: cursor?.catalogTotal ?? frozenCandidates.length,
      filteredTotal: cursor?.filteredTotal ?? filtered.length,
      sourceSnapshots: expectedSourceSnapshots,
      availableSources,
      providerErrors,
    },
  }
}

/** Turn projections need every entry from one verified catalog, independent of transport page size. */
export async function readTaskArtifactCatalog(authority: TaskArtifactReadAuthority) {
  const { filtered, cursorState } = await prepareArtifactSearch({
    authority,
    search: { version_scope: "all", sort: "newest" },
  })
  // Retain manifest order from this verified read. Catalog sort order differs from file order.
  const snapshots = new Map<string, readonly TaskArtifactRef[]>()
  for (const { entry, snapshotResources } of filtered) {
    if (entry.locator.source === "task_artifact_snapshot" && snapshotResources) {
      snapshots.set(snapshotIdentityKey(entry.locator.snapshot), snapshotResources)
    }
  }
  return {
    taskID: authority.taskID,
    resourcesForSnapshot(snapshot: TaskArtifactRef["snapshot"]) {
      const resources = snapshots.get(snapshotIdentityKey(snapshot))
      if (!resources)
        throw new Error(`Task ${authority.taskID} catalog is missing exact snapshot ${snapshot.snapshot_id}`)
      return resources
    },
    entries: filtered.map((candidate) => ArtifactCatalogEntrySchema.parse(candidate.entry)),
    catalogComplete: cursorState.providerErrors.length === 0,
    providerErrors: cursorState.providerErrors,
  }
}

export function createTaskArtifactSearchBatch() {
  const verified: VerifiedSnapshots = new Map()
  return (input: TaskArtifactSearch) => searchArtifactPage(input, verified)
}

export function searchTaskArtifacts(input: TaskArtifactSearch) {
  return searchArtifactPage(input)
}

async function searchArtifactPage(
  input: TaskArtifactSearch,
  verified?: VerifiedSnapshots,
): Promise<ArtifactSearchPage> {
  const {
    parsed,
    cursor,
    requestedSources,
    membershipDriftErrors,
    stableCandidates,
    structuredFiltered,
    filtered,
    cursorState,
  } = await prepareArtifactSearch(input, verified)
  const { catalogTotal, filteredTotal, providerErrors } = cursorState
  const afterIndex = cursor
    ? filtered.findIndex(
        (candidate) => stableJSON(candidateSortTuple(candidate, parsed.sort!)) === stableJSON(cursor.afterSortTuple),
      )
    : -1
  if (cursor && afterIndex < 0 && membershipDriftErrors.length === 0) {
    throw new Error("artifact_search cursor candidate is absent from the frozen filtered catalog")
  }
  const afterFiltered =
    cursor && membershipDriftErrors.length > 0 ? [] : cursor ? filtered.slice(afterIndex + 1) : filtered
  const pageCandidates = afterFiltered.slice(0, parsed.limit)
  const hasMore = afterFiltered.length > pageCandidates.length
  const last = pageCandidates.at(-1)
  const { cursor: _cursor, ...appliedFilters } = parsed
  const facetValues = facets(stableCandidates)
  const metadataTruncated =
    facetValues.truncated ||
    stableCandidates.some(
      (candidate) =>
        candidate.entry.label_truncated ||
        candidate.entry.schema_diagnostic_truncated ||
        candidate.entry.resource_media_types_truncated ||
        candidate.searchMetadataTruncated,
    )
  return {
    entries: pageCandidates.map((candidate) => ({
      ...candidate.entry,
      ...(candidate.match ? { match: candidate.match } : {}),
    })),
    next_cursor:
      hasMore && last
        ? encodeCursor({
            version: 9,
            searchABIVersion: ARTIFACT_SEARCH_ABI_VERSION,
            ...cursorState,
            afterSortTuple: candidateSortTuple(last, parsed.sort!),
          })
        : null,
    catalog_total: catalogTotal,
    filtered_total: filteredTotal,
    catalog_complete: providerErrors.length === 0,
    metadata_truncated: metadataTruncated,
    provider_errors: providerErrors,
    applied_filters: appliedFilters,
    facets: facetValues,
    resolution: searchResolution({
      parsed,
      sources: requestedSources,
      candidates: stableCandidates,
      queryCandidates: structuredFiltered,
      filteredTotal,
      providerErrors,
    }),
  }
}
