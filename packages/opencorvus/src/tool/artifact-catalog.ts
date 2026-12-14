import {
  ArtifactJSONValueSchema,
  ArtifactReadInputSchema,
  ArtifactReadBatchInputSchema,
  ArtifactReadReferenceSchema,
  ArtifactSelectReferenceInputSchema,
  ArtifactSelectReferenceOutputSchema,
  ArtifactSelectOutputSchema,
  ArtifactSchemaLimits,
  ArtifactSearchBatchInputSchema,
  ArtifactSearchReferenceTransportPageSchema,
  EngineArtifactPublishInputSchema,
  artifactReadLocatorKey,
  mintArtifactLocatorReference,
  mintArtifactReadReference,
  mintArtifactSelectionReference,
  type ArtifactReadInput,
  type ArtifactReadLocator,
  type ArtifactReadReferenceInput,
  type ArtifactSelectReferenceInput,
  type ArtifactSearchInput,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { ProjectRelativePathSchema } from "@opencorvus-ai/plugin/project-path"
import { TaskArtifactMediaTypeSchema, TaskArtifactResourceSetLocatorSchema } from "@opencorvus-ai/plugin/task-artifact"
import { Buffer } from "node:buffer"
import { parseTree, printParseErrorCode, type Node, type ParseError } from "jsonc-parser"
import z from "zod"
import {
  artifactCatalogAuthority,
  readTaskArtifact,
  searchTaskArtifacts,
  publishExpertArtifact,
  type ArtifactReadResult,
} from "@/artifact-catalog"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { publishTaskArtifactProjectFiles, readTaskArtifactResourceSet } from "@/task-artifact/store"
import { resolveArtifactSnapshotReadAuthority } from "@/build/merge-back-publication-authority"
import { tool as aiTool } from "ai"
import { Tool } from "./tool"
import { artifactReadBatch, artifactSearchBatch, boundedArtifactPage } from "./artifact-batch"
import {
  resolveCoreProjectedTaskToolExecutionScope,
  resolveCoreProjectedWorkerToolExecutionScope,
  type TaskToolExecutionScope,
} from "./task-tool-execution-scope"
import {
  completeArtifactReadsBeforePublication,
  resolveArtifactLocatorReferenceBeforeRead,
  resolveArtifactReadReferenceBeforeSelection,
} from "@/agent/artifact-read-facts"

const ARTIFACT_SEARCH_DESCRIPTION =
  "Search the current Task's Artifacts in a batch of up to eight queries; even one query uses the queries array. Continue by merging next_queries cursor/page fields (excluding request_index) into their original queries[request_index]; resubmit pending_queries items unchanged. " +
  "Task scope is derived from the current Session. Without query this is the complete existence path. " +
  "Use exact label, kind, type, Goal, and time filters for Core typed facts. Producer filters apply only when an " +
  "entry's producer field carries projected-Agent or Mission provenance; Core projections remain Core-owned even " +
  "when their payload records a source Agent turn. Substring is the default " +
  "discovery mode and fuzzy matching is available only when explicitly requested. Sort can be relevance, newest, " +
  "oldest, or name. Task Artifact snapshots are accompanied by independently pageable task_artifact_resource entries; " +
  "pass each returned artifact_locator_ref to artifact_read. A fuzzy candidate is never automatic evidence selection. Stable cursors freeze membership; " +
  "zero matches are valid. Inspect resolution, catalog_complete, provider_errors, and metadata_truncated. " +
  "resolution.scope states the requested sources and version scope shared by counts, completeness, and resolution. " +
  "unmatched_filters and no_match apply only within that scope; excluded sources are unobserved. " +
  "Engine Artifact types are held by engine_artifact, while task_artifact holds snapshots and resources. " +
  "filter_intersection_empty means each requested value exists within the searched scope but no entry satisfies them together."

const ARTIFACT_READ_DESCRIPTION =
  "Read up to eight exact current-Task Artifacts in one reads array using artifact_locator_ref from artifact_search or artifact_snapshot. References belong to the current physical Turn: one user or orchestrator input. A later input or wake requires references from that new Turn. One aggregate output budget is shared; pass next_reads unchanged to continue. Engine JSON, snapshot manifests, and text resources return " +
  "explicit UTF-8 byte chunks with total bytes and SHA-256. Binary resources return one verified complete media " +
  "attachment; byte_offset must remain zero and binary data is never split into invalid media fragments. " +
  "Inline text must be valid UTF-8; invalid encoding is a decoding error, distinct from an insufficient byte budget. " +
  "For a text task_artifact_resource requiring byte-preserving inspection, including other encodings, delivery=materialized_file verifies the complete immutable bytes once " +
  "and returns a content-addressed local cache path for bounded command-line inspection without copying the body into model context. " +
  "Missing, foreign-Task, corrupt, wrong-path, and digest-mismatched references fail explicitly; no locator is inferred or substituted."

const ARTIFACT_SELECT_DESCRIPTION =
  "Declare one exact Artifact as a semantic source for a specific current consumer output that requires an independent selection receipt, using artifact_read_ref. " +
  "Explain in purpose which output the source supports and how. This receipt records semantic provenance; artifact_snapshot already preserves captured file bytes, and artifact_read supplies their exact content for inspection. " +
  "A selection does not capture bytes or compare file versions. Reading a file or retaining its original bytes alone does not require a selection. " +
  "For generic artifact_publish, choose that publication's sources directly in source_read_refs using complete artifact_read_ref values. " +
  "Call only after artifact_read has completely covered this exact locator in the current Session and Turn. " +
  "The Host validates the selection against persisted complete-read facts; a consulted but unselected Artifact remains observation only. " +
  "Zero selections are valid when no Artifact semantically supports the output. Selection does not dispatch, route, accept, retry, or complete work."

const ARTIFACT_PUBLISH_DESCRIPTION =
  "Publish one immutable namespaced JSON expert_output into the current Task Artifact Catalog. " +
  "payload_json is strict JSON text with unique object keys; the Host parses it once and persists only the canonical " +
  "JSON value, never the transport string. " +
  "The Host derives Task, Session, Agent, active Expert Squad, projection, message, and tool-call provenance; " +
  "the model cannot supply or override them. artifact_type must begin with the active Expert Squad ID followed " +
  "by '/'. Formal types declared in the bound package's artifact_publishers require their exact typed publisher " +
  "and cannot be published here. source_read_refs explicitly selects already-read Artifacts as semantic sources for this output; " +
  "pass the artifact_read_ref values directly, without a separate artifact_select call. It defaults to [] when there are no semantic sources. " +
  "Every supplied reference must have been completely read earlier in this physical Turn. resource_set is required; pass null when there are no files. A supplied filesystem resource set must be an exact " +
  "current-Task ref and is verified before commit. " +
  "An exact retry of the same Task-scoped publication atomically reuses the canonical publication; changed JSON, resource set, or sources remain distinct. " +
  "Use this for durable inter-Agent evidence; the visible final message remains narrative and is not Artifact transport."

const CURRENT_PROJECT_ARTIFACT_SNAPSHOT_DESCRIPTION =
  "Publish real files from the canonical current Task primary project as one immutable Task Artifact snapshot. " +
  "After editing captured files, take a fresh snapshot of the final reviewed set before handing it off. Earlier snapshots retain their original bytes. " +
  "A successful result has already preserved the captured bytes; source selection is a separate semantic provenance operation. " +
  "This tool never reads a projected worker's mutable managed worktree and does not claim Build merge authority. " +
  "Supply canonical project-relative paths and normalized media types. The Host validates Task ownership and stable " +
  "regular-file bytes, then atomically publishes or reuses the exact Task-scoped content snapshot. The result returns the resource_set for publication plus artifact_locator_ref values for exact snapshot/resource reads; never reconstruct opaque IDs or digests. The Host expands the set in canonical UTF-8 byte path order. Pass resource_set to artifact_publish " +
  "when a semantic Engine Artifact owns the files. Downstream Agents discover and read locators from the catalog; " +
  "they never scan this worker's mutable directory."

const MANAGED_BUILD_ARTIFACT_SNAPSHOT_DESCRIPTION =
  "Publish real files from the exact immutable primary commit returned by this managed Build worker's completed merge_back. " +
  "Commit the managed worktree, call merge_back, and pass that result's exact primary_head as source_commit. The Host binds it to the latest completed merge_back and reads immutable Git commit bytes even if the primary worktree advances. " +
  "Supply canonical project-relative paths and normalized media types. The result returns Host-minted artifact_locator_ref values for exact reads."

const ArtifactSnapshotFilesSchema = z
  .array(
    z
      .object({
        path: ProjectRelativePathSchema.describe(
          "Exact current-Task project-relative source file path using forward slashes.",
        ),
        media_type: TaskArtifactMediaTypeSchema.describe("Normalized media type for the immutable published bytes."),
      })
      .strict(),
  )
  .min(1)
  .max(ArtifactSchemaLimits.publishResources)

function refineArtifactSnapshotFiles(
  input: { files: z.infer<typeof ArtifactSnapshotFilesSchema> },
  context: z.RefinementCtx,
) {
  const seen = new Map<string, string>()
  for (const [index, file] of input.files.entries()) {
    const folded = file.path.toLowerCase()
    const prior = seen.get(folded)
    if (prior) {
      context.addIssue({
        code: "custom",
        path: ["files", index, "path"],
        message:
          prior === file.path
            ? "artifact_snapshot file paths must be unique"
            : `artifact_snapshot file path case-collides with ${prior}`,
      })
    }
    seen.set(folded, file.path)
  }
}

const CurrentProjectArtifactSnapshotToolInputSchema = z
  .object({
    files: ArtifactSnapshotFilesSchema,
  })
  .strict()
  .superRefine(refineArtifactSnapshotFiles)

const ManagedBuildArtifactSnapshotToolInputSchema = z
  .object({
    source_commit: z
      .string()
      .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
      .describe("Exact immutable Git commit returned as primary_head by this worker's latest completed merge_back."),
    files: ArtifactSnapshotFilesSchema,
  })
  .strict()
  .superRefine(refineArtifactSnapshotFiles)

type ArtifactSnapshotToolInput =
  | z.infer<typeof CurrentProjectArtifactSnapshotToolInputSchema>
  | z.infer<typeof ManagedBuildArtifactSnapshotToolInputSchema>

const ArtifactPublishToolInputSchema = EngineArtifactPublishInputSchema.omit({
  payload: true,
  resources: true,
  source_artifact_locators: true,
  idempotent: true,
})
  .extend({
    source_read_refs: z
      .array(ArtifactReadReferenceSchema)
      .max(ArtifactSchemaLimits.publishResources)
      .default([])
      .describe(
        "Explicitly select these prior complete artifact_read references as semantic sources for this publication.",
      ),
    resource_set: TaskArtifactResourceSetLocatorSchema.nullable().describe(
      "Exact current-Task immutable resource set, expanded by the Host in canonical UTF-8 byte path order; use null when the Artifact has no files.",
    ),
    payload_json: z
      .string()
      .min(1)
      .describe(
        "Strict JSON text containing the complete expert evidence payload. Object keys must be unique. Optional object fields are omitted; do not encode JavaScript undefined.",
      ),
  })
  .strict()
  .superRefine((value, context) => {
    const seen = new Set<string>()
    for (const [index, reference] of value.source_read_refs.entries()) {
      if (seen.has(reference)) {
        context.addIssue({
          code: "custom",
          path: ["source_read_refs", index],
          message: "source_read_refs must contain unique read references",
        })
      }
      seen.add(reference)
    }
  })

function assertUniqueArtifactJSONKeys(node: Node, path = "$"): void {
  if (node.type === "object") {
    const keys = new Set<string>()
    for (const property of node.children ?? []) {
      const keyNode = property.children?.[0]
      const valueNode = property.children?.[1]
      if (
        property.type !== "property" ||
        keyNode?.type !== "string" ||
        typeof keyNode.value !== "string" ||
        !valueNode
      ) {
        throw new Error(`artifact_publish payload_json has an invalid object property at ${path}`)
      }
      if (keys.has(keyNode.value)) {
        throw new Error(`artifact_publish payload_json repeats object key ${JSON.stringify(keyNode.value)} at ${path}`)
      }
      keys.add(keyNode.value)
      assertUniqueArtifactJSONKeys(valueNode, `${path}[${JSON.stringify(keyNode.value)}]`)
    }
    return
  }
  if (node.type === "array") {
    for (const [index, item] of (node.children ?? []).entries()) {
      assertUniqueArtifactJSONKeys(item, `${path}[${index}]`)
    }
  }
}

/**
 * Where the model has to look, in the coordinates the model can count.
 *
 * `jsonc-parser` reports offsets into the JavaScript string, not into UTF-8
 * bytes, and a CJK payload makes those two diverge by a factor of three — so
 * naming this number a byte offset points the author at unrelated text. Line
 * and column are countable in the text the model actually wrote, and the
 * excerpt makes the position checkable without counting anything at all.
 */
export function describeArtifactJSONParseError(text: string, error: ParseError): string {
  const before = text.slice(0, error.offset).split("\n")
  const line = before.length
  const column = (before[before.length - 1]?.length ?? 0) + 1
  // JSON.stringify renders the excerpt's own newlines and quotes, so the
  // position stays readable on one line of an error message.
  const excerpt = JSON.stringify(text.slice(Math.max(0, error.offset - 40), error.offset + 40))
  return `${printParseErrorCode(error.error)} at line ${line}, column ${column} (near ${excerpt})`
}

function parseArtifactPublishJSON(text: string) {
  const errors: ParseError[] = []
  const tree = parseTree(text, errors, {
    allowTrailingComma: false,
    disallowComments: true,
  })
  if (!tree || errors.length > 0) {
    const detail =
      errors.length > 0
        ? errors.map((error) => describeArtifactJSONParseError(text, error)).join("; ")
        : "empty JSON document"
    throw new Error(`artifact_publish payload_json is invalid: ${detail}`)
  }
  assertUniqueArtifactJSONKeys(tree)
  return ArtifactJSONValueSchema.parse(JSON.parse(text))
}

function taskIDForToolSession(sessionID: string, toolName: string): string {
  const taskID = taskIDForSession(sessionID)
  if (!taskID) throw new Error(`${toolName}: Session ${sessionID} does not belong to a Task`)
  return taskID
}

function transportSearchPage(page: Awaited<ReturnType<typeof searchTaskArtifacts>>) {
  return ArtifactSearchReferenceTransportPageSchema.parse({
    entries: page.entries.map((entry) => ({
      ...entry,
      artifact_locator_ref: mintArtifactLocatorReference(),
    })),
    next_cursor: page.next_cursor,
    catalog_total: page.catalog_total,
    filtered_total: page.filtered_total,
    catalog_complete: page.catalog_complete,
    metadata_truncated: page.metadata_truncated,
    provider_errors: page.provider_errors,
    resolution: page.resolution,
  })
}

async function boundedSearchResult(input: { taskID: string; search: ArtifactSearchInput }, maxOutputBytes?: number) {
  const { page, output } = await boundedArtifactPage(
    input.search.limit,
    async (limit) =>
      transportSearchPage(
        await searchTaskArtifacts({
          authority: artifactCatalogAuthority(input.taskID),
          search: { ...input.search, limit },
        }),
      ),
    (page) => JSON.stringify(page),
    maxOutputBytes,
  )
  return resultForSearch(page, output)
}

function resultForSearch(page: ReturnType<typeof transportSearchPage>, output: string) {
  return {
    title: `Artifact catalog (${page.entries.length}/${page.filtered_total})`,
    metadata: {
      truncated: false,
      catalogMetadataTruncated: page.metadata_truncated,
      catalogTotal: page.catalog_total,
      filteredTotal: page.filtered_total,
      hasMore: page.next_cursor !== null,
      catalogComplete: page.catalog_complete,
      providerErrors: page.provider_errors.length,
    },
    output,
  }
}

function searchArtifactBatch(taskID: string, queries: ArtifactSearchInput[]) {
  return artifactSearchBatch(
    queries,
    (search, budget) => boundedSearchResult({ taskID, search }, budget),
    (_query, page) => (page.next_cursor ? { cursor: page.next_cursor } : undefined),
  )
}

function resultForRead(result: ArtifactReadResult, artifactLocatorRef: string) {
  const transportChunk = {
    ...result.chunk,
    artifact_transport_version: 2 as const,
    artifact_locator_ref: artifactLocatorRef,
    artifact_read_ref: mintArtifactReadReference(),
  }
  return {
    title:
      result.chunk.locator.source === "engine_artifact"
        ? `Artifact ${result.chunk.locator.artifact_id}`
        : result.chunk.locator.source === "task_artifact_snapshot"
          ? `Artifact snapshot ${result.chunk.locator.snapshot.snapshot_id}`
          : `Artifact resource ${result.chunk.locator.ref.path}`,
    metadata: {
      truncated: !result.chunk.complete,
      complete: result.chunk.complete,
      byteStart: result.chunk.byte_start,
      byteEnd: result.chunk.byte_end,
      totalBytes: result.chunk.total_bytes,
      sha256: result.chunk.sha256,
    },
    output: JSON.stringify(transportChunk),
    ...(result.attachment
      ? {
          attachments: [
            {
              type: "file" as const,
              mime: result.chunk.media_type,
              filename: result.attachment.filename,
              url: `data:${result.chunk.media_type};base64,${Buffer.from(result.attachment.bytes).toString("base64")}`,
            },
          ],
        }
      : {}),
  }
}

async function readArtifactForTool(taskID: string, input: ArtifactReadInput) {
  return readTaskArtifact({
    authority: artifactCatalogAuthority(taskID),
    read: input,
  })
}

function resolveArtifactReadInput(input: {
  sessionID: string
  assistantMessageID: string
  toolPartID: string
  transport: ArtifactReadReferenceInput
}): ArtifactReadInput {
  const locator = resolveArtifactLocatorReferenceBeforeRead({
    sessionID: input.sessionID,
    assistantMessageID: input.assistantMessageID,
    toolPartID: input.toolPartID,
    reference: input.transport.artifact_locator_ref,
  })
  return ArtifactReadInputSchema.parse({
    locator,
    byte_offset: input.transport.byte_offset,
    max_bytes: input.transport.max_bytes,
    delivery: input.transport.delivery,
  })
}

export function artifactSnapshotTransport(
  snapshot: {
    schema_version: 2
    project_id: string
    task_id: string
    snapshot_id: string
    manifest_sha256: string
  },
  resources: readonly {
    snapshot: {
      schema_version: 2
      project_id: string
      task_id: string
      snapshot_id: string
      manifest_sha256: string
    }
    tree: string
    path: string
    media_type: string
    bytes: number
    sha256: string
  }[],
) {
  const snapshotLocator = {
    source: "task_artifact_snapshot" as const,
    snapshot,
  }
  const resourceLocators = resources.map((ref) => ({
    source: "task_artifact_resource" as const,
    ref,
  }))
  return {
    resource_set: {
      snapshot,
      tree: "resources" as const,
    },
    locators: [
      {
        role: "snapshot" as const,
        locator: snapshotLocator,
        artifact_locator_ref: mintArtifactLocatorReference(),
      },
      ...resourceLocators.map((locator) => ({
        role: "resource" as const,
        locator,
        artifact_locator_ref: mintArtifactLocatorReference(),
      })),
    ],
    resource_count: resources.length,
  }
}

export const ArtifactSearchTool = Tool.define("artifact_search", {
  description: ARTIFACT_SEARCH_DESCRIPTION,
  parameters: ArtifactSearchBatchInputSchema,
  async execute(args, ctx) {
    const taskID = taskIDForToolSession(ctx.sessionID, "artifact_search")
    return searchArtifactBatch(taskID, args.queries)
  },
})

function readArtifactBatchForTool(
  taskID: string,
  reads: ArtifactReadReferenceInput[],
  identity: { sessionID: string; assistantMessageID: string; toolPartID: string },
) {
  const resolved = reads.map((transport) => resolveArtifactReadInput({ ...identity, transport }))
  return artifactReadBatch(reads, async (transport, index) =>
    resultForRead(
      await readArtifactForTool(taskID, { ...resolved[index]!, max_bytes: transport.max_bytes }),
      transport.artifact_locator_ref,
    ),
  )
}

export const ArtifactReadTool = Tool.define("artifact_read", {
  description: ARTIFACT_READ_DESCRIPTION,
  parameters: ArtifactReadBatchInputSchema,
  async execute(args, ctx) {
    const taskID = taskIDForToolSession(ctx.sessionID, "artifact_read")
    return readArtifactBatchForTool(taskID, args.reads, {
      sessionID: ctx.sessionID,
      assistantMessageID: ctx.messageID,
      toolPartID: requireArtifactToolPartID(ctx.extra?.toolPartID, "artifact_read"),
    })
  },
})

function selectArtifactForSession(
  sessionID: string,
  assistantMessageID: string,
  toolPartID: string,
  input: ArtifactSelectReferenceInput,
) {
  const selected = ArtifactSelectReferenceInputSchema.parse(input)
  const locator = resolveArtifactReadReferenceBeforeSelection({
    sessionID,
    assistantMessageID,
    toolPartID,
    reference: selected.artifact_read_ref,
  })
  const selection = ArtifactSelectOutputSchema.parse({ locator, purpose: selected.purpose })
  const output = ArtifactSelectReferenceOutputSchema.parse({
    artifact_transport_version: 2,
    selection,
    artifact_selection_ref: mintArtifactSelectionReference(),
  })
  return {
    title: `Selected Artifact source (${selected.purpose})`,
    metadata: {
      source: locator.source,
      purpose: selected.purpose,
    },
    output: JSON.stringify(output),
  }
}

export const ArtifactSelectTool = Tool.define("artifact_select", {
  description: ARTIFACT_SELECT_DESCRIPTION,
  parameters: ArtifactSelectReferenceInputSchema,
  async execute(args, ctx) {
    taskIDForToolSession(ctx.sessionID, "artifact_select")
    return selectArtifactForSession(
      ctx.sessionID,
      ctx.messageID,
      requireArtifactToolPartID(ctx.extra?.toolPartID, "artifact_select"),
      args,
    )
  },
})

function artifactExecutionOptions(ctx: Tool.Context, toolName: "artifact_snapshot" | "artifact_publish") {
  if (!ctx.callID) throw new Error(`${toolName}: missing persisted tool call identity`)
  return {
    toolCallId: ctx.callID,
    opencorvus: {
      projectID: ctx.extra?.projectID,
      sessionID: ctx.sessionID,
      messageID: ctx.messageID,
      toolCallID: ctx.callID,
      toolPartID: ctx.extra?.toolPartID,
      invocationAuthority: ctx.extra?.invocationAuthority,
    },
  }
}

async function resolveArtifactSnapshotScope(ctx: Tool.Context) {
  return resolveCoreProjectedTaskToolExecutionScope({
    options: artifactExecutionOptions(ctx, "artifact_snapshot"),
    toolName: "artifact_snapshot",
  })
}

async function resolveArtifactWorkerScope(ctx: Tool.Context) {
  return resolveCoreProjectedWorkerToolExecutionScope({
    options: artifactExecutionOptions(ctx, "artifact_publish"),
    toolName: "artifact_publish",
  })
}

export const ArtifactSnapshotTool = Tool.define<z.ZodType<ArtifactSnapshotToolInput>, {}>(
  "artifact_snapshot",
  async (initCtx) => {
    const managedBuild = initCtx?.artifactSnapshotSource === "merged_primary_commit"
    return {
      description: managedBuild
        ? MANAGED_BUILD_ARTIFACT_SNAPSHOT_DESCRIPTION
        : CURRENT_PROJECT_ARTIFACT_SNAPSHOT_DESCRIPTION,
      parameters: managedBuild
        ? ManagedBuildArtifactSnapshotToolInputSchema
        : CurrentProjectArtifactSnapshotToolInputSchema,
      async execute(args, ctx) {
        return executeArtifactSnapshot(args, await resolveArtifactSnapshotScope(ctx))
      },
    }
  },
)

async function executeArtifactSnapshot(args: ArtifactSnapshotToolInput, scope: TaskToolExecutionScope) {
  const source = await resolveArtifactSnapshotReadAuthority({
    scope,
    ...("source_commit" in args ? { claimedSourceCommit: args.source_commit } : {}),
  })
  const publication = await publishTaskArtifactProjectFiles({
    scope,
    source,
    files: args.files.map((file) => ({
      path: file.path,
      mediaType: file.media_type,
    })),
  })
  const output = JSON.stringify(artifactSnapshotTransport(publication.snapshot, publication.artifacts))
  return {
    title: `Published Artifact snapshot (${publication.artifacts.length} files)`,
    metadata: {
      truncated: false,
      snapshotID: publication.snapshot.snapshot_id,
      resources: publication.artifacts.length,
    },
    output,
  }
}

export const ArtifactPublishTool = Tool.define("artifact_publish", {
  description: ARTIFACT_PUBLISH_DESCRIPTION,
  parameters: ArtifactPublishToolInputSchema,
  async execute(args, ctx) {
    const scope = await resolveArtifactWorkerScope(ctx)
    const { payload_json, resource_set, source_read_refs, ...metadata } = args
    const resources = resource_set
      ? await readTaskArtifactResourceSet({
          projectID: scope.projectID,
          projectDirectory: scope.projectDirectory,
          taskID: scope.taskID,
          resourceSet: resource_set,
        })
      : []
    const sourceByLocator = new Map<string, ArtifactReadLocator>()
    for (const reference of source_read_refs) {
      const locator = resolveArtifactReadReferenceBeforeSelection({
        sessionID: scope.sessionID,
        assistantMessageID: scope.messageID,
        toolPartID: scope.toolPartID,
        reference,
      })
      sourceByLocator.set(artifactReadLocatorKey(locator), locator)
    }
    const sourceArtifactLocators = [...sourceByLocator.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, locator]) => locator)
    const artifact = EngineArtifactPublishInputSchema.parse({
      ...metadata,
      payload: parseArtifactPublishJSON(payload_json),
      resources,
      source_artifact_locators: sourceArtifactLocators,
      idempotent: true,
    })
    const observedArtifactLocators = completeArtifactReadsBeforePublication({
      sessionID: scope.sessionID,
      assistantMessageID: scope.messageID,
      toolPartID: scope.toolPartID,
    })
    const published = await publishExpertArtifact({
      scope,
      artifact,
      observedArtifactLocators,
      selectedArtifactLocators: sourceArtifactLocators,
    })
    return {
      title: `Published ${args.artifact_type}`,
      metadata: {
        artifactType: args.artifact_type,
        sha256: published.sha256,
      },
      output: JSON.stringify(published),
    }
  },
})

function orchestratorTaskID(input: { taskID: string; options: unknown; toolName: string }): string {
  const meta = (input.options as { opencorvus?: Record<string, unknown> } | undefined)?.opencorvus
  const sessionID = typeof meta?.sessionID === "string" ? meta.sessionID : ""
  if (!sessionID) throw new Error(`${input.toolName}: missing persisted Orchestrator Session identity`)
  const sessionTaskID = taskIDForToolSession(sessionID, input.toolName)
  if (sessionTaskID !== input.taskID) {
    throw new Error(`${input.toolName}: Orchestrator Session belongs to another Task`)
  }
  return sessionTaskID
}

function orchestratorSessionIdentity(options: unknown, toolName: string) {
  const meta = (options as { opencorvus?: Record<string, unknown> } | undefined)?.opencorvus
  const sessionID = typeof meta?.sessionID === "string" ? meta.sessionID : ""
  const messageID = typeof meta?.messageID === "string" ? meta.messageID : ""
  const toolPartID = typeof meta?.toolPartID === "string" ? meta.toolPartID : ""
  if (!sessionID || !messageID || !toolPartID) {
    throw new Error(`${toolName}: missing persisted Orchestrator Session, message, or Tool Part identity`)
  }
  return { sessionID, messageID, toolPartID }
}

function requireArtifactToolPartID(value: unknown, toolName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${toolName}: missing persisted Tool Part identity`)
  }
  return value
}

export function createArtifactSearchAiTool(taskID: string) {
  return aiTool({
    description: ARTIFACT_SEARCH_DESCRIPTION,
    inputSchema: ArtifactSearchBatchInputSchema,
    execute: async (args, options) => {
      const exactTaskID = orchestratorTaskID({ taskID, options, toolName: "artifact_search" })
      return searchArtifactBatch(exactTaskID, args.queries)
    },
  })
}

export function createArtifactReadAiTool(taskID: string) {
  return aiTool({
    description: ARTIFACT_READ_DESCRIPTION,
    inputSchema: ArtifactReadBatchInputSchema,
    execute: async (args, options) => {
      const exactTaskID = orchestratorTaskID({ taskID, options, toolName: "artifact_read" })
      const identity = orchestratorSessionIdentity(options, "artifact_read")
      return readArtifactBatchForTool(exactTaskID, args.reads, {
        sessionID: identity.sessionID,
        assistantMessageID: identity.messageID,
        toolPartID: identity.toolPartID,
      })
    },
  })
}

export function createArtifactSelectAiTool(taskID: string) {
  return aiTool({
    description: ARTIFACT_SELECT_DESCRIPTION,
    inputSchema: ArtifactSelectReferenceInputSchema,
    execute: async (args: ArtifactSelectReferenceInput, options) => {
      orchestratorTaskID({ taskID, options, toolName: "artifact_select" })
      const identity = orchestratorSessionIdentity(options, "artifact_select")
      return selectArtifactForSession(identity.sessionID, identity.messageID, identity.toolPartID, args)
    },
  })
}

export function createArtifactSnapshotAiTool(taskID: string) {
  return aiTool({
    description: CURRENT_PROJECT_ARTIFACT_SNAPSHOT_DESCRIPTION,
    inputSchema: CurrentProjectArtifactSnapshotToolInputSchema,
    execute: async (args: z.infer<typeof CurrentProjectArtifactSnapshotToolInputSchema>, options) => {
      const scope = await resolveCoreProjectedTaskToolExecutionScope({
        options,
        toolName: "artifact_snapshot",
      })
      if (scope.taskID !== taskID) {
        throw new Error("artifact_snapshot: Orchestrator Session belongs to another Task")
      }
      return executeArtifactSnapshot(args, scope)
    },
  })
}
