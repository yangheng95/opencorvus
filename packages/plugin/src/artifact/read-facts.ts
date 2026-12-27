import {
  type ArtifactReadChunk,
  type ArtifactReadInput,
  ArtifactReadInputSchema,
  ArtifactReadChunkSchema,
  type ArtifactReadRequest,
} from "./read-contract.js"
import {
  type ArtifactReadLocator,
  artifactReadLocatorKey,
  type ArtifactSelectInput,
  type ArtifactSelectOutput,
} from "./locator.js"
import type { PackageEngineArtifactPublishRequest, EngineArtifactPublishResult } from "./publication.js"
import type { ArtifactSearchRequest, ArtifactSearchPage } from "./search.js"

export type EngineArtifactReadResult = Readonly<{
  chunk: ArtifactReadChunk
  attachment?: Readonly<{
    bytes: Uint8Array
    filename: string
  }>
}>

export type ArtifactReadWindowFact = Readonly<{
  request: ArtifactReadInput
  chunk: ArtifactReadChunk
}>

function artifactReadLocatorSHA256(locator: ArtifactReadLocator): string {
  if (locator.source === "engine_artifact") return locator.expected_sha256
  if (locator.source === "task_artifact_snapshot") return locator.snapshot.manifest_sha256
  return locator.ref.sha256
}

function artifactReadLocatorMediaType(locator: ArtifactReadLocator): string {
  return locator.source === "task_artifact_resource" ? locator.ref.media_type : "application/json"
}

/**
 * Derive exact locators whose verified read windows cover every byte from zero
 * through one explicit terminal chunk. This pure audit is shared by persisted
 * Session tool facts and invocation-local package ToolHost reads.
 */
export function auditArtifactReadLocatorsFromFacts(facts: readonly ArtifactReadWindowFact[]): {
  completeLocators: ArtifactReadLocator[]
  invalidLocators: ArtifactReadLocator[]
} {
  const grouped = new Map<string, { locator: ArtifactReadLocator; windows: ArtifactReadWindowFact[] }>()
  for (const raw of facts) {
    const request = ArtifactReadInputSchema.parse(raw.request)
    const chunk = ArtifactReadChunkSchema.parse(raw.chunk)
    const key = artifactReadLocatorKey(request.locator)
    const group = grouped.get(key) ?? { locator: request.locator, windows: [] }
    group.windows.push({ request, chunk })
    grouped.set(key, group)
  }
  const completeLocators: ArtifactReadLocator[] = []
  const invalidLocators: ArtifactReadLocator[] = []
  for (const { locator, windows } of grouped.values()) {
    const expectedSHA256 = artifactReadLocatorSHA256(locator)
    const expectedMediaType = artifactReadLocatorMediaType(locator)
    const totalBytes = locator.source === "task_artifact_resource" ? locator.ref.bytes : windows[0]!.chunk.total_bytes
    const invalid = windows.some(({ request, chunk }) => {
      if (chunk.total_bytes !== totalBytes) return true
      if ((request.delivery === "materialized_file") !== (chunk.materialized_path !== undefined)) return true
      const textBytes =
        chunk.attachment || chunk.text === undefined ? undefined : new TextEncoder().encode(chunk.text).byteLength
      const transportDisagrees =
        request.delivery === "materialized_file"
          ? locator.source !== "task_artifact_resource" ||
            !chunk.materialized_path ||
            chunk.attachment ||
            chunk.text !== undefined ||
            chunk.byte_start !== 0 ||
            !chunk.complete ||
            chunk.next_offset !== null ||
            chunk.byte_end !== chunk.total_bytes
          : chunk.attachment
            ? locator.source !== "task_artifact_resource" ||
              request.byte_offset !== 0 ||
              chunk.byte_start !== 0 ||
              chunk.text !== undefined ||
              !chunk.complete ||
              chunk.next_offset !== null ||
              chunk.byte_end !== chunk.total_bytes
            : textBytes === undefined ||
              textBytes !== chunk.byte_end - chunk.byte_start ||
              textBytes > request.max_bytes
      return (
        artifactReadLocatorKey(chunk.locator) !== artifactReadLocatorKey(locator) ||
        chunk.media_type !== expectedMediaType ||
        chunk.sha256 !== expectedSHA256 ||
        chunk.byte_end < chunk.byte_start ||
        chunk.byte_end > totalBytes ||
        chunk.byte_start !== request.byte_offset ||
        transportDisagrees ||
        (chunk.complete && chunk.byte_end !== chunk.total_bytes) ||
        (!chunk.complete && (chunk.byte_end <= chunk.byte_start || chunk.byte_end >= chunk.total_bytes)) ||
        chunk.next_offset !== (chunk.complete ? null : chunk.byte_end)
      )
    })
    if (invalid) {
      invalidLocators.push(locator)
      continue
    }
    const intervals = windows
      .map(({ chunk }) => [chunk.byte_start, chunk.byte_end] as const)
      .sort((left, right) => left[0] - right[0] || left[1] - right[1])
    let coveredThrough = 0
    let hasGap = false
    for (const [start, end] of intervals) {
      if (start > coveredThrough) {
        hasGap = true
        break
      }
      coveredThrough = Math.max(coveredThrough, end)
    }
    if (
      !hasGap &&
      coveredThrough === totalBytes &&
      windows.some(({ chunk }) => chunk.complete && chunk.byte_end === totalBytes)
    ) {
      completeLocators.push(locator)
    }
  }
  const byLocator = (left: ArtifactReadLocator, right: ArtifactReadLocator) =>
    artifactReadLocatorKey(left).localeCompare(artifactReadLocatorKey(right))
  return {
    completeLocators: completeLocators.sort(byLocator),
    invalidLocators: invalidLocators.sort(byLocator),
  }
}

export type EngineArtifactHost = Readonly<{
  publish(input: PackageEngineArtifactPublishRequest): Promise<EngineArtifactPublishResult>
  search(input: ArtifactSearchRequest): Promise<ArtifactSearchPage>
  read(input: ArtifactReadRequest): Promise<EngineArtifactReadResult>
  select(input: ArtifactSelectInput): Promise<ArtifactSelectOutput>
}>

export type ExactArtifactRead = Readonly<{
  locator: ArtifactReadLocator
  media_type: string
  bytes: Uint8Array
  sha256: string
}>

export interface ExactArtifactReadDiagnostic {
  readonly index: number
  readonly locator: ArtifactReadLocator
  readonly error: unknown
}

export interface ExactArtifactReadBatch {
  readonly reads: readonly ExactArtifactRead[]
  readonly diagnostics: readonly ExactArtifactReadDiagnostic[]
}

export interface EngineArtifactEnvelopeExpectation {
  readonly artifactType?: string
  readonly schemaVersion?: number
  readonly producer?: Readonly<{
    ownerKind: "projected-scheduler" | "projected-worker"
    expertSquadID: string
    agentID: string
  }>
}
