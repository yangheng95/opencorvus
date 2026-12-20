import {
  type EngineCatalogRow,
  type CatalogCandidate,
  CATALOG_LABEL_PREVIEW_CHARS,
  CATALOG_DIAGNOSTIC_PREVIEW_CHARS,
  CATALOG_ENTRY_MEDIA_TYPE_LIMIT,
} from "./model"
import {
  ArtifactProducerSchema,
  type ArtifactSearchInput,
  type ArtifactCatalogEntry,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { assertEngineArtifactCatalogIndexIdentity } from "@/engine/artifact-catalog-metadata"
import {
  EngineArtifactTable,
  EngineArtifactVersionTable,
  EngineArtifactCatalogRevisionTable,
} from "@/engine/engine.sql"
import { sql, Database, desc, and, eq, lte } from "@/storage/db"
import { ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS } from "@/engine/artifact-catalog-constants"
import { boundedCatalogText, sortedMediaTypes } from "./snapshot-candidates"
import { type TaskArtifactRef, TaskArtifactRefSchema } from "@opencorvus-ai/plugin/task-artifact"

function assertEngineCatalogRowIntegrity(row: EngineCatalogRow): void {
  const producer = ArtifactProducerSchema.nullable().safeParse(row.producer)
  if (!producer.success) {
    throw new Error(`Engine Artifact ${row.id} catalog producer metadata is invalid`)
  }
  assertEngineArtifactCatalogIndexIdentity({
    id: row.id,
    artifact_id: row.id,
    task_id: row.taskID,
    kind: row.kind,
    label_index: row.labelIndex,
    time_created: row.timeCreated,
    time_updated: row.timeUpdated,
    payload_sha256: row.payloadSHA256,
    payload_bytes: row.payloadBytes,
    payload_block_index_sha256: row.payloadBlockIndexSHA256,
    catalog_artifact_type: row.artifactType,
    catalog_schema_diagnostic: row.schemaDiagnostic,
    catalog_producer: producer.data,
    catalog_import_source_task_id: row.importSourceTaskID,
    catalog_resource_count: row.resourceCount,
    catalog_resource_media_types: row.resourceMediaTypes,
    catalog_search_text: row.catalogSearchText,
    catalog_search_text_truncated: row.catalogSearchTextTruncated,
    catalog_metadata_sha256: row.catalogMetadataSHA256,
  })
}

const currentEngineCatalogSelection = {
  id: EngineArtifactTable.id,
  taskID: EngineArtifactTable.task_id,
  goalSubject: sql<string | null>`CASE
    WHEN json_valid(${EngineArtifactTable.payload})
    THEN json_extract(${EngineArtifactTable.payload}, '$.goal_id')
    ELSE NULL
  END`,
  kind: EngineArtifactTable.kind,
  label: EngineArtifactTable.label,
  labelIndex: sql<string>`substr(${EngineArtifactTable.label}, 1, ${ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS})`,
  payloadSHA256: EngineArtifactTable.payload_sha256,
  payloadBytes: EngineArtifactTable.payload_bytes,
  payloadBlockIndexSHA256: EngineArtifactTable.payload_block_index_sha256,
  artifactType: EngineArtifactTable.catalog_artifact_type,
  schemaDiagnostic: EngineArtifactTable.catalog_schema_diagnostic,
  producer: EngineArtifactTable.catalog_producer,
  importSourceTaskID: EngineArtifactTable.catalog_import_source_task_id,
  resourceCount: EngineArtifactTable.catalog_resource_count,
  resourceMediaTypes: EngineArtifactTable.catalog_resource_media_types,
  resourceRefsJSON: sql<string | null>`CASE
    WHEN json_valid(${EngineArtifactTable.payload})
    THEN json_extract(${EngineArtifactTable.payload}, '$.resources')
    ELSE NULL
  END`,
  catalogSearchText: EngineArtifactTable.catalog_search_text,
  catalogSearchTextTruncated: EngineArtifactTable.catalog_search_text_truncated,
  catalogMetadataSHA256: EngineArtifactTable.catalog_metadata_sha256,
  catalogRevision: EngineArtifactTable.catalog_revision,
  timeCreated: EngineArtifactTable.time_created,
  timeUpdated: EngineArtifactTable.time_updated,
} as const

const priorEngineCatalogSelection = {
  id: EngineArtifactVersionTable.artifact_id,
  taskID: EngineArtifactVersionTable.task_id,
  goalSubject: sql<string | null>`CASE
    WHEN json_valid(${EngineArtifactVersionTable.payload})
    THEN json_extract(${EngineArtifactVersionTable.payload}, '$.goal_id')
    ELSE NULL
  END`,
  kind: EngineArtifactVersionTable.kind,
  label: EngineArtifactVersionTable.label,
  labelIndex: sql<string>`substr(${EngineArtifactVersionTable.label}, 1, ${ENGINE_ARTIFACT_CATALOG_LABEL_INDEX_CODE_POINTS})`,
  payloadSHA256: EngineArtifactVersionTable.payload_sha256,
  payloadBytes: EngineArtifactVersionTable.payload_bytes,
  payloadBlockIndexSHA256: EngineArtifactVersionTable.payload_block_index_sha256,
  artifactType: EngineArtifactVersionTable.catalog_artifact_type,
  schemaDiagnostic: EngineArtifactVersionTable.catalog_schema_diagnostic,
  producer: EngineArtifactVersionTable.catalog_producer,
  importSourceTaskID: EngineArtifactVersionTable.catalog_import_source_task_id,
  resourceCount: EngineArtifactVersionTable.catalog_resource_count,
  resourceMediaTypes: EngineArtifactVersionTable.catalog_resource_media_types,
  resourceRefsJSON: sql<string | null>`CASE
    WHEN json_valid(${EngineArtifactVersionTable.payload})
    THEN json_extract(${EngineArtifactVersionTable.payload}, '$.resources')
    ELSE NULL
  END`,
  catalogSearchText: EngineArtifactVersionTable.catalog_search_text,
  catalogSearchTextTruncated: EngineArtifactVersionTable.catalog_search_text_truncated,
  catalogMetadataSHA256: EngineArtifactVersionTable.catalog_metadata_sha256,
  catalogRevision: EngineArtifactVersionTable.catalog_revision,
  timeCreated: EngineArtifactVersionTable.time_created,
  timeUpdated: EngineArtifactVersionTable.time_updated,
} as const

export function latestEngineCatalogRevision(): number {
  return Database.use(
    (db) =>
      db
        .select({ revision: EngineArtifactCatalogRevisionTable.revision })
        .from(EngineArtifactCatalogRevisionTable)
        .orderBy(desc(EngineArtifactCatalogRevisionTable.revision))
        .limit(1)
        .get()?.revision ?? 0,
  )
}

export function engineRows(
  taskID: string,
  revisionUpper: number,
  versionScope: ArtifactSearchInput["version_scope"],
): EngineCatalogRow[] {
  const rows = Database.transaction((db) => {
    const current = db
      .select(currentEngineCatalogSelection)
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, taskID), lte(EngineArtifactTable.catalog_revision, revisionUpper)))
      .all()
    const prior = db
      .select(priorEngineCatalogSelection)
      .from(EngineArtifactVersionTable)
      .where(
        and(
          eq(EngineArtifactVersionTable.task_id, taskID),
          lte(EngineArtifactVersionTable.catalog_revision, revisionUpper),
        ),
      )
      .all()
    const all = [...current, ...prior] as EngineCatalogRow[]
    const partitionIdentities = new Set<string>()
    for (const row of all) {
      const identity = `${row.id}\u0000${row.catalogRevision}`
      if (partitionIdentities.has(identity)) {
        throw new Error(
          `Engine Artifact ${row.id} revision ${row.catalogRevision} exists in both current/history catalog partitions`,
        )
      }
      partitionIdentities.add(identity)
    }
    const currentRevisionByArtifact = new Map<string, number>()
    for (const row of all) {
      const selected = currentRevisionByArtifact.get(row.id)
      if (selected === undefined || selected < row.catalogRevision) {
        currentRevisionByArtifact.set(row.id, row.catalogRevision)
      }
    }
    return all.flatMap((row) => {
      const versionState =
        row.catalogRevision === currentRevisionByArtifact.get(row.id) ? ("current" as const) : ("historical" as const)
      if (versionScope === "current" && versionState !== "current") return []
      if (versionScope === "historical" && versionState !== "historical") return []
      return [{ ...row, versionState }]
    })
  })
  for (const row of rows) assertEngineCatalogRowIntegrity(row)
  return rows
}

export function engineCandidate(row: EngineCatalogRow): CatalogCandidate {
  const producer = ArtifactProducerSchema.safeParse(row.producer)
  const exactProducer = producer.success ? producer.data : null
  const label = boundedCatalogText(row.label, CATALOG_LABEL_PREVIEW_CHARS)
  const diagnostic = row.schemaDiagnostic
    ? boundedCatalogText(row.schemaDiagnostic, CATALOG_DIAGNOSTIC_PREVIEW_CHARS)
    : undefined
  const resourceMediaTypes = row.resourceMediaTypes.slice(0, CATALOG_ENTRY_MEDIA_TYPE_LIMIT)
  const entry: ArtifactCatalogEntry = {
    source: "engine_artifact",
    locator: {
      source: "engine_artifact",
      artifact_id: row.id,
      catalog_revision: row.catalogRevision,
      expected_sha256: row.payloadSHA256,
    },
    kind: row.kind,
    ...(row.artifactType ? { artifact_type: row.artifactType } : {}),
    ...(diagnostic ? { schema_diagnostic: diagnostic.value } : {}),
    schema_diagnostic_truncated: diagnostic?.truncated ?? false,
    label: label.value,
    label_truncated: label.truncated,
    goal_id: row.goalSubject,
    import_source_task_id: row.importSourceTaskID,
    producer: exactProducer,
    created_at_ms: row.timeCreated,
    updated_at_ms: row.timeUpdated,
    bytes: row.payloadBytes,
    sha256: row.payloadSHA256,
    resource_count: row.resourceCount,
    resource_media_types: resourceMediaTypes,
    resource_media_types_truncated: resourceMediaTypes.length < row.resourceMediaTypes.length,
    version: {
      state: row.versionState ?? "current",
      catalog_revision: row.catalogRevision,
    },
  }
  const searchable = [row.id, row.kind, row.label, row.catalogSearchText]
    .filter((value): value is string => typeof value === "string")
    .join("\n")
    .normalize("NFKC")
    .toLowerCase()
  return {
    entry,
    exactLabel: row.label,
    stableID: `${row.id}\u0000${row.catalogRevision}\u0000${row.payloadSHA256}`,
    identitySearchText: `${row.id}\n${row.payloadSHA256}`.normalize("NFKC").toLowerCase(),
    labelSearchText: row.label.normalize("NFKC").toLowerCase(),
    searchText: searchable,
    resourceMediaTypes: row.resourceMediaTypes,
    engineCatalogRevision: row.catalogRevision,
    snapshotSequence: null,
    searchMetadataTruncated: row.catalogSearchTextTruncated,
  }
}

function engineCatalogResourceRefs(row: EngineCatalogRow): readonly TaskArtifactRef[] {
  if (row.resourceCount === 0) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(row.resourceRefsJSON ?? "null")
  } catch (cause) {
    throw new Error(
      `Engine Artifact ${row.id} revision ${row.catalogRevision} has invalid catalog resource identity JSON`,
      { cause },
    )
  }
  const resources = TaskArtifactRefSchema.array().parse(parsed)
  if (resources.length !== row.resourceCount) {
    throw new Error(
      `Engine Artifact ${row.id} revision ${row.catalogRevision} catalog resource identity count is corrupt`,
    )
  }
  const mediaTypes = sortedMediaTypes(resources)
  if (
    mediaTypes.length !== row.resourceMediaTypes.length ||
    mediaTypes.some((mediaType, index) => mediaType !== row.resourceMediaTypes[index])
  ) {
    throw new Error(
      `Engine Artifact ${row.id} revision ${row.catalogRevision} catalog resource media types are corrupt`,
    )
  }
  return resources
}

export function snapshotIdentityKey(identity: TaskArtifactRef["snapshot"]): string {
  return [
    identity.schema_version,
    identity.project_id,
    identity.task_id,
    identity.snapshot_id,
    identity.manifest_sha256,
  ].join("\u0000")
}

export function referencedEngineResourceSnapshots(
  rows: readonly EngineCatalogRow[],
): ReadonlyMap<string, TaskArtifactRef["snapshot"]> {
  return new Map(
    rows.flatMap((row) =>
      engineCatalogResourceRefs(row).map(
        (resource) => [snapshotIdentityKey(resource.snapshot), resource.snapshot] as const,
      ),
    ),
  )
}
