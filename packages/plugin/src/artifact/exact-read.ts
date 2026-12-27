import type {
  EngineArtifactHost,
  ExactArtifactRead,
  ExactArtifactReadBatch,
  ExactArtifactReadDiagnostic,
  EngineArtifactEnvelopeExpectation,
} from "./read-facts.js"
import { type ArtifactReadLocator, ArtifactReadLocatorSchema, artifactReadLocatorKey } from "./locator.js"
import { ArtifactReadMaxBytesSchema, ArtifactReadChunkSchema } from "./read-contract.js"
import { ArtifactSchemaLimits } from "../artifact-producer.js"
import { createHash } from "node:crypto"
import { type EngineArtifactEnvelope, EngineArtifactEnvelopeSchema } from "./publication.js"

export class ArtifactInspectionError extends AggregateError {
  readonly diagnostics: readonly string[]

  constructor(diagnostics: readonly string[]) {
    const ordered = [...diagnostics].sort()
    // Tool failures reach the model as this message alone; a count without the
    // diagnostics leaves a caller nothing to correct.
    super(
      ordered.map((message) => new Error(message)),
      `Artifact inspection failed: ${ordered.join("; ")}`,
    )
    this.name = "ArtifactInspectionError"
    this.diagnostics = ordered
  }
}

/**
 * Assemble one exact Artifact locator without loss or semantic projection.
 *
 * The locator is the authority for media type and digest, and for filesystem
 * resources it also owns the exact byte count. Every Host chunk must preserve
 * that identity, form one contiguous byte stream, and end explicitly. The
 * returned bytes are exposed only after the complete stream has been hashed
 * and all locator metadata has been verified.
 *
 * `maxBytes` controls transport page size only. Omitting it is a valid default
 * and uses the largest page allowed by the shared Artifact ABI.
 */
export async function readExactArtifact(
  host: Pick<EngineArtifactHost, "read">,
  locatorInput: ArtifactReadLocator,
  options: Readonly<{ maxBytes?: number }> = {},
): Promise<ExactArtifactRead> {
  const locator = ArtifactReadLocatorSchema.parse(locatorInput)
  const expectedMediaType = locator.source === "task_artifact_resource" ? locator.ref.media_type : "application/json"
  const expectedSHA256 =
    locator.source === "engine_artifact"
      ? locator.expected_sha256
      : locator.source === "task_artifact_snapshot"
        ? locator.snapshot.manifest_sha256
        : locator.ref.sha256
  const locatorExpectedBytes = locator.source === "task_artifact_resource" ? locator.ref.bytes : undefined
  const maxBytes = ArtifactReadMaxBytesSchema.parse(options.maxBytes ?? ArtifactSchemaLimits.maxReadBytes)
  const chunks: Uint8Array[] = []
  let byteOffset = 0
  let streamTotalBytes: number | undefined

  while (true) {
    const result = await host.read({
      locator,
      byte_offset: byteOffset,
      max_bytes: maxBytes,
    })
    const chunk = ArtifactReadChunkSchema.parse(result.chunk)
    if (!sameArtifactReadLocator(chunk.locator, locator)) {
      throw new Error("artifact exact-read: Host returned a different locator")
    }
    if (chunk.media_type !== expectedMediaType) {
      throw new Error(
        `artifact exact-read: Host returned media type ${chunk.media_type}; expected ${expectedMediaType}`,
      )
    }
    if (chunk.sha256 !== expectedSHA256) {
      throw new Error("artifact exact-read: Host digest does not match the exact locator")
    }
    if (chunk.byte_start !== byteOffset || chunk.byte_end < chunk.byte_start) {
      throw new Error("artifact exact-read: Host returned a non-contiguous byte range")
    }
    if (chunk.byte_end > chunk.total_bytes) {
      throw new Error("artifact exact-read: Host byte range exceeds the declared total")
    }
    streamTotalBytes ??= chunk.total_bytes
    if (chunk.total_bytes !== streamTotalBytes) {
      throw new Error("artifact exact-read: Artifact byte count changed while reading")
    }
    if (locatorExpectedBytes !== undefined && chunk.total_bytes !== locatorExpectedBytes) {
      throw new Error("artifact exact-read: Host byte count does not match the exact resource locator")
    }

    if (chunk.materialized_path !== undefined) {
      throw new Error("artifact exact-read: inline delivery cannot include a materialized path")
    }
    const attachment = result.attachment
    let bytes: Uint8Array
    if (chunk.attachment) {
      if (
        chunk.text !== undefined ||
        !attachment ||
        !(attachment.bytes instanceof Uint8Array) ||
        typeof attachment.filename !== "string" ||
        attachment.filename.length === 0
      ) {
        throw new Error("artifact exact-read: Host returned invalid attachment transport")
      }
      if (
        locator.source !== "task_artifact_resource" ||
        chunk.byte_start !== 0 ||
        !chunk.complete ||
        chunk.next_offset !== null ||
        chunk.byte_end !== chunk.total_bytes
      ) {
        throw new Error("artifact exact-read: binary attachments must contain one complete resource")
      }
      bytes = attachment.bytes
    } else {
      if (attachment || chunk.text === undefined) {
        throw new Error("artifact exact-read: Host returned invalid UTF-8 text transport")
      }
      bytes = new TextEncoder().encode(chunk.text)
      if (bytes.byteLength > maxBytes) {
        throw new Error("artifact exact-read: Host text chunk exceeds the requested byte limit")
      }
    }
    if (bytes.byteLength !== chunk.byte_end - chunk.byte_start) {
      throw new Error("artifact exact-read: transported bytes do not match the declared byte range")
    }
    chunks.push(bytes)

    if (chunk.complete) {
      if (chunk.next_offset !== null || chunk.byte_end !== chunk.total_bytes) {
        throw new Error("artifact exact-read: Host returned an invalid terminal range")
      }
      break
    }
    if (
      chunk.next_offset !== chunk.byte_end ||
      chunk.byte_end >= chunk.total_bytes ||
      chunk.next_offset <= byteOffset
    ) {
      throw new Error("artifact exact-read: Host returned a missing or non-advancing chunk")
    }
    byteOffset = chunk.next_offset
  }

  const bytes = concatenateArtifactBytes(chunks)
  if (bytes.byteLength !== streamTotalBytes) {
    throw new Error("artifact exact-read: assembled bytes do not match the declared total")
  }
  if (createHash("sha256").update(bytes).digest("hex") !== expectedSHA256) {
    throw new Error("artifact exact-read: assembled bytes do not match the exact locator digest")
  }
  return {
    locator,
    media_type: expectedMediaType,
    bytes,
    sha256: expectedSHA256,
  }
}

/**
 * Completely read every exact input without allowing one rejection to cancel
 * sibling reads. Results and diagnostics preserve caller order. This function
 * performs no semantic selection or publication.
 */
export async function readExactArtifactsSettled(
  host: Pick<EngineArtifactHost, "read">,
  locators: readonly ArtifactReadLocator[],
  options: Readonly<{ maxBytes?: number }> = {},
): Promise<ExactArtifactReadBatch> {
  const settled = await Promise.allSettled(locators.map((locator) => readExactArtifact(host, locator, options)))
  const reads: ExactArtifactRead[] = []
  const diagnostics: ExactArtifactReadDiagnostic[] = []
  for (const [index, result] of settled.entries()) {
    if (result.status === "fulfilled") reads.push(result.value)
    else diagnostics.push({ index, locator: locators[index]!, error: result.reason })
  }
  return { reads, diagnostics }
}

/**
 * Decode and inspect the generic Engine Artifact envelope. Domain payload
 * validation remains package-owned.
 */
export function inspectEngineArtifactEnvelope(
  exact: ExactArtifactRead,
  expectation: EngineArtifactEnvelopeExpectation,
): EngineArtifactEnvelope {
  const diagnostics: string[] = []
  if (exact.locator.source !== "engine_artifact") {
    throw new ArtifactInspectionError(["locator must identify an exact Engine Artifact"])
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(exact.bytes))
  } catch (error) {
    throw new ArtifactInspectionError([
      `body must be valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`,
    ])
  }
  const parsed = EngineArtifactEnvelopeSchema.safeParse(decoded)
  if (!parsed.success) {
    throw new ArtifactInspectionError(
      parsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join(".") : "envelope"
        return `${path}: ${issue.message}`
      }),
    )
  }
  const envelope = parsed.data
  if (expectation.artifactType !== undefined && envelope.artifact_type !== expectation.artifactType) {
    diagnostics.push(`artifact_type must be ${expectation.artifactType}; received ${envelope.artifact_type}`)
  }
  if (expectation.schemaVersion !== undefined && envelope.schema_version !== expectation.schemaVersion) {
    diagnostics.push(`schema_version must be ${expectation.schemaVersion}; received ${envelope.schema_version}`)
  }
  const producer = expectation.producer
  if (producer) {
    if (envelope.producer.owner_kind !== producer.ownerKind) {
      diagnostics.push(`producer.owner_kind must be ${producer.ownerKind}; received ${envelope.producer.owner_kind}`)
    }
    if (envelope.producer.owner_kind === "projected-scheduler" || envelope.producer.owner_kind === "projected-worker") {
      if (envelope.producer.expert_squad_id !== producer.expertSquadID) {
        diagnostics.push(
          `producer.expert_squad_id must be ${producer.expertSquadID}; received ${envelope.producer.expert_squad_id}`,
        )
      }
      if (envelope.producer.agent_id !== producer.agentID) {
        diagnostics.push(`producer.agent_id must be ${producer.agentID}; received ${envelope.producer.agent_id}`)
      }
    }
  }
  if (diagnostics.length > 0) throw new ArtifactInspectionError(diagnostics)
  return envelope
}

export function assertArtifactProducer(artifactType: string, expected: string, agent: string): void {
  if (agent !== expected) {
    throw Object.assign(new Error(`${artifactType} must be published by ${expected}`), {
      code: "artifact_producer_mismatch",
      artifactType,
      expected,
      actual: agent,
    })
  }
}

/**
 * Commit semantic source selection only after callers have completed all
 * generic and domain validation.
 */
export async function selectExactArtifactSources(
  host: Pick<EngineArtifactHost, "select">,
  reads: readonly ExactArtifactRead[],
  purpose: string,
): Promise<void> {
  await Promise.all(reads.map((read) => host.select({ locator: read.locator, purpose })))
}

function sameArtifactReadLocator(left: ArtifactReadLocator, right: ArtifactReadLocator): boolean {
  return artifactReadLocatorKey(left) === artifactReadLocatorKey(right)
}

function concatenateArtifactBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}
