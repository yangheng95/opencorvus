import { type ArtifactSearchInput, type ArtifactCatalogEntry } from "@opencorvus-ai/plugin/artifact-catalog"
import {
  normalizedStrings,
  sha256,
  stableJSON,
  type CatalogSourceCode,
  type CatalogCursorPayloadWire,
  ARTIFACT_CURSOR_AUTHORITY_KEY,
  type CatalogCursor,
  type CatalogCursorWire,
  ARTIFACT_SEARCH_ABI_VERSION,
} from "./model"
import { type TaskArtifactReadAuthority } from "@/task-artifact/store"
import { createHmac, timingSafeEqual } from "node:crypto"

export function normalizedSearchInput(input: ArtifactSearchInput): ArtifactSearchInput {
  return {
    ...(input.query
      ? {
          query: {
            text: input.query.text.normalize("NFKC"),
            mode: input.query.mode,
          },
        }
      : {}),
    ...(input.labels ? { labels: normalizedStrings(input.labels) } : {}),
    ...(input.sources ? { sources: normalizedStrings(input.sources) as ArtifactSearchInput["sources"] } : {}),
    ...(input.kinds ? { kinds: normalizedStrings(input.kinds) } : {}),
    ...(input.artifact_types ? { artifact_types: normalizedStrings(input.artifact_types) } : {}),
    ...(input.import_source_task_ids
      ? { import_source_task_ids: normalizedStrings(input.import_source_task_ids) }
      : {}),
    ...(input.media_types ? { media_types: normalizedStrings(input.media_types) } : {}),
    ...(input.producer_agent_ids ? { producer_agent_ids: normalizedStrings(input.producer_agent_ids) } : {}),
    ...(input.producer_squad_ids ? { producer_squad_ids: normalizedStrings(input.producer_squad_ids) } : {}),
    ...(input.producer_session_ids ? { producer_session_ids: normalizedStrings(input.producer_session_ids) } : {}),
    ...(input.goal_ids ? { goal_ids: normalizedStrings(input.goal_ids) } : {}),
    ...(input.created_at_or_after_ms !== undefined ? { created_at_or_after_ms: input.created_at_or_after_ms } : {}),
    ...(input.created_before_ms !== undefined ? { created_before_ms: input.created_before_ms } : {}),
    version_scope: input.version_scope,
    sort: input.sort ?? (input.query ? "relevance" : "newest"),
    limit: input.limit,
    ...(input.cursor ? { cursor: input.cursor } : {}),
  }
}

export function filterDigest(input: ArtifactSearchInput): string {
  // Page size controls transport only; it does not change catalog membership.
  // Excluding it lets bounded callers lower the next page size without
  // invalidating the frozen catalog cursor.
  const { cursor: _cursor, limit: _limit, ...filters } = input
  return sha256(stableJSON(filters))
}

export function authorityDigest(authority: TaskArtifactReadAuthority): string {
  return sha256(
    stableJSON({
      project_id: authority.projectID,
      task_id: authority.taskID,
    }),
  )
}

function catalogSourceCode(source: ArtifactCatalogEntry["source"]): CatalogSourceCode {
  return source === "engine_artifact" ? 0 : 1
}

function catalogSourceFromCode(code: CatalogSourceCode): ArtifactCatalogEntry["source"] {
  return code === 0 ? "engine_artifact" : "task_artifact"
}

function compactCursorDigest(digest: string): string {
  return Buffer.from(digest, "hex").toString("base64url")
}

function expandCursorDigest(digest: string): string | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(digest)) return undefined
  const bytes = Buffer.from(digest, "base64url")
  if (bytes.byteLength !== 32 || bytes.toString("base64url") !== digest) return undefined
  return bytes.toString("hex")
}

function cursorAuthenticity(payload: CatalogCursorPayloadWire): Buffer {
  return createHmac("sha256", ARTIFACT_CURSOR_AUTHORITY_KEY).update(stableJSON(payload)).digest()
}

export function encodeCursor(cursor: CatalogCursor): string {
  const availableSourceMask = cursor.availableSources.reduce(
    (mask, source) => mask | (source === "engine_artifact" ? 1 : 2),
    0,
  )
  const payload: CatalogCursorPayloadWire = [
    9,
    cursor.searchABIVersion,
    compactCursorDigest(cursor.authoritySHA256),
    compactCursorDigest(cursor.filtersSHA256),
    cursor.engineCatalogRevisionUpper,
    cursor.snapshotSequenceUpper,
    cursor.catalogTotal,
    cursor.filteredTotal,
    cursor.sourceSnapshots.map((snapshot) => [
      catalogSourceCode(snapshot.source),
      compactCursorDigest(snapshot.membershipSHA256),
      snapshot.catalogTotal,
    ]),
    availableSourceMask,
    cursor.providerErrors.map((error) => [catalogSourceCode(error.source), error.message]),
    cursor.afterSortTuple,
  ]
  const wire: CatalogCursorWire = [...payload, cursorAuthenticity(payload).toString("base64url")]
  return Buffer.from(stableJSON(wire), "utf8").toString("base64url")
}

export class ArtifactCatalogCursorInvalidError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ArtifactCatalogCursorInvalidError"
  }
}

export function decodeCursor(input: string): CatalogCursor {
  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(input, "base64url").toString("utf8"))
  } catch (cause) {
    throw new ArtifactCatalogCursorInvalidError("artifact_search cursor is not valid canonical base64url JSON", { cause })
  }
  if (!Array.isArray(decoded)) {
    throw new ArtifactCatalogCursorInvalidError("artifact_search cursor must be a compact tuple")
  }
  const value = decoded as unknown as Partial<CatalogCursorWire>
  const suppliedAuthenticity =
    typeof value[12] === "string" && /^[A-Za-z0-9_-]{43}$/.test(value[12])
      ? Buffer.from(value[12], "base64url")
      : undefined
  if (
    value.length !== 13 ||
    value[0] !== 9 ||
    !suppliedAuthenticity ||
    suppliedAuthenticity.byteLength !== 32 ||
    suppliedAuthenticity.toString("base64url") !== value[12]
  ) {
    throw new ArtifactCatalogCursorInvalidError("artifact_search cursor has an invalid shape")
  }
  const payload = value.slice(0, 12) as unknown as CatalogCursorPayloadWire
  const expectedAuthenticity = cursorAuthenticity(payload)
  if (!timingSafeEqual(suppliedAuthenticity, expectedAuthenticity)) {
    throw new ArtifactCatalogCursorInvalidError("artifact_search cursor authenticity check failed")
  }
  const sourceSnapshots = value[8]
  const availableSourceMask = value[9]
  const providerErrors = value[10]
  const afterSortTuple = value[11]
  const authoritySHA256 = typeof value[2] === "string" ? expandCursorDigest(value[2]) : undefined
  const filtersSHA256 = typeof value[3] === "string" ? expandCursorDigest(value[3]) : undefined
  if (
    value[1] !== ARTIFACT_SEARCH_ABI_VERSION ||
    !authoritySHA256 ||
    !filtersSHA256 ||
    typeof value[4] !== "number" ||
    !Number.isInteger(value[4]) ||
    value[4] < 0 ||
    typeof value[5] !== "number" ||
    !Number.isInteger(value[5]) ||
    value[5] < 0 ||
    typeof value[6] !== "number" ||
    !Number.isInteger(value[6]) ||
    value[6] < 0 ||
    typeof value[7] !== "number" ||
    !Number.isInteger(value[7]) ||
    value[7] < 0 ||
    !Array.isArray(sourceSnapshots) ||
    sourceSnapshots.some(
      (snapshot) =>
        !Array.isArray(snapshot) ||
        snapshot.length !== 3 ||
        (snapshot[0] !== 0 && snapshot[0] !== 1) ||
        typeof snapshot[1] !== "string" ||
        !expandCursorDigest(snapshot[1]) ||
        typeof snapshot[2] !== "number" ||
        !Number.isInteger(snapshot[2]) ||
        snapshot[2] < 0,
    ) ||
    new Set(sourceSnapshots.map((snapshot) => snapshot[0])).size !== sourceSnapshots.length ||
    typeof availableSourceMask !== "number" ||
    !Number.isInteger(availableSourceMask) ||
    availableSourceMask < 0 ||
    availableSourceMask > 3 ||
    !Array.isArray(providerErrors) ||
    providerErrors.some(
      (error) =>
        !Array.isArray(error) ||
        error.length !== 2 ||
        (error[0] !== 0 && error[0] !== 1) ||
        typeof error[1] !== "string" ||
        error[1].length === 0,
    ) ||
    new Set(providerErrors.map((error) => error[0])).size !== providerErrors.length ||
    !Array.isArray(afterSortTuple) ||
    afterSortTuple.length === 0 ||
    afterSortTuple.some((item) => typeof item !== "string" && typeof item !== "number")
  ) {
    throw new Error("artifact_search cursor has an invalid shape")
  }
  const cursor: CatalogCursor = {
    version: 9,
    searchABIVersion: value[1],
    authoritySHA256,
    filtersSHA256,
    engineCatalogRevisionUpper: value[4],
    snapshotSequenceUpper: value[5],
    catalogTotal: value[6],
    filteredTotal: value[7],
    sourceSnapshots: sourceSnapshots.map((snapshot) => ({
      source: catalogSourceFromCode(snapshot[0]),
      membershipSHA256: expandCursorDigest(snapshot[1])!,
      catalogTotal: snapshot[2],
    })),
    availableSources: ([0, 1] as const)
      .filter((code) => (availableSourceMask & (code === 0 ? 1 : 2)) !== 0)
      .map(catalogSourceFromCode),
    providerErrors: providerErrors.map((error) => ({
      source: catalogSourceFromCode(error[0]),
      message: error[1],
    })),
    afterSortTuple,
  }
  const canonical = encodeCursor(cursor)
  if (canonical !== input) throw new Error("artifact_search cursor is not canonical")
  return cursor
}
