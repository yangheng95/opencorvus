import { type EngineArtifactKind } from "@/engine/engine.sql"
import { randomBytes, createHash } from "node:crypto"
import {
  type ArtifactCatalogEntry,
  type ArtifactSearchPage,
  type ArtifactReadChunk,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { type TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"

export class ArtifactReadNotFoundError extends Error {
  override readonly name = "ArtifactReadNotFoundError"
}

export class ArtifactReadRangeError extends Error {
  override readonly name: string = "ArtifactReadRangeError"
}

export type EngineCatalogRow = Readonly<{
  id: string
  taskID: string
  goalSubject: string | null
  kind: EngineArtifactKind
  label: string
  labelIndex: string
  payloadSHA256: string
  payloadBytes: number
  payloadBlockIndexSHA256: string
  artifactType: string | null
  schemaDiagnostic: string | null
  producer: unknown
  importSourceTaskID: string | null
  resourceCount: number
  resourceMediaTypes: string[]
  resourceRefsJSON: string | null
  catalogSearchText: string
  catalogSearchTextTruncated: boolean
  catalogMetadataSHA256: string
  catalogRevision: number
  timeCreated: number
  timeUpdated: number
  versionState?: "current" | "historical"
}>

export type ExactEngineRow = Readonly<{
  id: string
  taskID: string
  payloadSHA256: string
  payloadBytes: number
  kind: EngineArtifactKind
  label: string
  payloadBlockIndexSHA256: string
  artifactType: string | null
  schemaDiagnostic: string | null
  producer: unknown
  importSourceTaskID: string | null
  resourceCount: number
  resourceMediaTypes: string[]
  catalogSearchText: string
  catalogSearchTextTruncated: boolean
  catalogMetadataSHA256: string
  catalogRevision: number
  timeCreated: number
  timeUpdated: number
}>

export const CATALOG_LABEL_PREVIEW_CHARS = 512
export const CATALOG_DIAGNOSTIC_PREVIEW_CHARS = 2_048
export const CATALOG_ENTRY_MEDIA_TYPE_LIMIT = 64
export const CATALOG_FACET_VALUE_LIMIT = 100
export const ARTIFACT_SEARCH_ABI_VERSION = 2
export const ARTIFACT_CURSOR_AUTHORITY_KEY = randomBytes(32)
export const ARTIFACT_FUZZY_SCORE_MINIMUM = 0.1
export const CATALOG_SOURCE_ORDER: Record<ArtifactCatalogEntry["source"], number> = {
  engine_artifact: 0,
  task_artifact: 1,
}

export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export type CatalogCandidate = Readonly<{
  entry: ArtifactCatalogEntry
  snapshotResources?: readonly TaskArtifactRef[]
  exactLabel: string
  stableID: string
  identitySearchText: string
  labelSearchText: string
  searchText: string
  resourceMediaTypes: readonly string[]
  engineCatalogRevision: number | null
  snapshotSequence: number | null
  searchMetadataTruncated: boolean
  match?: NonNullable<ArtifactCatalogEntry["match"]>
}>

export type CatalogSourceSnapshot = Readonly<{
  source: ArtifactCatalogEntry["source"]
  membershipSHA256: string
  catalogTotal: number
}>

export type CatalogCursor = Readonly<{
  version: 9
  searchABIVersion: number
  authoritySHA256: string
  filtersSHA256: string
  engineCatalogRevisionUpper: number
  snapshotSequenceUpper: number
  catalogTotal: number
  filteredTotal: number
  sourceSnapshots: readonly CatalogSourceSnapshot[]
  availableSources: readonly ArtifactCatalogEntry["source"][]
  providerErrors: ArtifactSearchPage["provider_errors"]
  afterSortTuple: readonly (string | number)[]
}>

export type CatalogSourceCode = 0 | 1

export type CatalogCursorPayloadWire = readonly [
  version: 9,
  searchABIVersion: number,
  authoritySHA256: string,
  filtersSHA256: string,
  engineCatalogRevisionUpper: number,
  snapshotSequenceUpper: number,
  catalogTotal: number,
  filteredTotal: number,
  sourceSnapshots: readonly (readonly [CatalogSourceCode, string, number])[],
  availableSourceMask: number,
  providerErrors: readonly (readonly [CatalogSourceCode, string])[],
  afterSortTuple: readonly (string | number)[],
]

export type CatalogCursorWire = readonly [...CatalogCursorPayloadWire, authenticityHMACSHA256: string]

export type ArtifactReadResult = Readonly<{
  chunk: ArtifactReadChunk
  attachment?: Readonly<{
    bytes: Uint8Array
    filename: string
  }>
}>

export function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex")
}

export function stableJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJSON).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJSON(child)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

export function normalizedStrings(values: readonly string[] | undefined): string[] | undefined {
  if (!values) return undefined
  return [...new Set(values)].sort(compareCodeUnits)
}
