import { type TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import {
  type CatalogCandidate,
  CATALOG_LABEL_PREVIEW_CHARS,
  CATALOG_ENTRY_MEDIA_TYPE_LIMIT,
} from "./model"
import { canonicalSortedMediaTypes } from "@/engine/artifact-catalog-metadata"
import { sliceUtf16 } from "@/util/utf8"
import { type TaskArtifactSnapshotRecord, taskArtifactSnapshotResourceRefs } from "@/task-artifact/store"
import { type ArtifactCatalogEntry } from "@opencorvus-ai/plugin/artifact-catalog"

export function boundedCatalogText(value: string, maxChars: number): { value: string; truncated: boolean } {
  if (value.length <= maxChars) return { value, truncated: false }
  return { value: sliceUtf16(value, 0, maxChars), truncated: true }
}

export function sortedMediaTypes(resources: readonly TaskArtifactRef[]): string[] {
  return canonicalSortedMediaTypes(resources.map((resource) => resource.media_type))
}

function snapshotCandidate(
  record: TaskArtifactSnapshotRecord,
  resources: readonly TaskArtifactRef[],
): CatalogCandidate {
  const mediaTypes = sortedMediaTypes(resources)
  const label = boundedCatalogText(`Task Artifact snapshot ${record.identity.snapshot_id}`, CATALOG_LABEL_PREVIEW_CHARS)
  const entry: ArtifactCatalogEntry = {
    source: "task_artifact",
    locator: { source: "task_artifact_snapshot", snapshot: record.identity },
    kind: "task_artifact_snapshot",
    schema_diagnostic_truncated: false,
    label: label.value,
    label_truncated: label.truncated,
    goal_id: null,
    import_source_task_id: null,
    producer: record.manifest.producer,
    created_at_ms: record.manifest.created_at_ms,
    bytes: record.manifestBytes.byteLength,
    sha256: record.identity.manifest_sha256,
    resource_count: resources.length,
    resource_media_types: mediaTypes.slice(0, CATALOG_ENTRY_MEDIA_TYPE_LIMIT),
    resource_media_types_truncated: mediaTypes.length > CATALOG_ENTRY_MEDIA_TYPE_LIMIT,
    version: {
      state: "immutable",
      publication_sequence: record.manifest.publication_sequence,
    },
  }
  const fullSearchable = [
    record.identity.snapshot_id,
    entry.kind,
    entry.label,
    ...(record.manifest.producer.owner_kind === "mission"
      ? [record.manifest.producer.mission_id, record.manifest.producer.session_id]
      : record.manifest.producer.owner_kind === "core"
        ? [record.manifest.producer.component_id, record.manifest.producer.operation_id]
        : [
            record.manifest.producer.agent_id,
            record.manifest.producer.expert_squad_id,
            record.manifest.producer.session_id,
          ]),
    ...resources.flatMap((resource) => [resource.tree, resource.path, resource.media_type]),
  ]
    .join("\n")
    .normalize("NFKC")
    .toLowerCase()
  const searchable = boundedCatalogText(fullSearchable, 32 * 1024)
  return {
    entry,
    snapshotResources: resources,
    exactLabel: label.value,
    stableID: `${record.identity.snapshot_id}\u0000${record.manifest.publication_sequence}\u0000${record.identity.manifest_sha256}`,
    identitySearchText: `${record.identity.snapshot_id}\n${record.identity.manifest_sha256}`
      .normalize("NFKC")
      .toLowerCase(),
    labelSearchText: entry.label.normalize("NFKC").toLowerCase(),
    searchText: searchable.value,
    resourceMediaTypes: mediaTypes,
    engineCatalogRevision: null,
    snapshotSequence: record.manifest.publication_sequence,
    searchMetadataTruncated: searchable.truncated,
  }
}

function resourceCandidate(record: TaskArtifactSnapshotRecord, resource: TaskArtifactRef): CatalogCandidate {
  const label = boundedCatalogText(resource.path, CATALOG_LABEL_PREVIEW_CHARS)
  const entry: ArtifactCatalogEntry = {
    source: "task_artifact",
    locator: { source: "task_artifact_resource", ref: resource },
    kind: "task_artifact_resource",
    schema_diagnostic_truncated: false,
    label: label.value,
    label_truncated: label.truncated,
    goal_id: null,
    import_source_task_id: null,
    producer: record.manifest.producer,
    created_at_ms: record.manifest.created_at_ms,
    bytes: resource.bytes,
    sha256: resource.sha256,
    resource_count: 1,
    resource_media_types: [resource.media_type],
    resource_media_types_truncated: false,
    version: {
      state: "immutable",
      publication_sequence: record.manifest.publication_sequence,
    },
  }
  const fullIdentity = [
    record.identity.snapshot_id,
    record.identity.manifest_sha256,
    resource.tree,
    resource.path,
    resource.media_type,
    resource.bytes,
    resource.sha256,
  ]
  const identitySearchText = fullIdentity.join("\n").normalize("NFKC").toLowerCase()
  return {
    entry,
    exactLabel: resource.path,
    stableID: `${record.manifest.publication_sequence}\u0000${fullIdentity.join("\u0000")}`,
    identitySearchText,
    labelSearchText: entry.label.normalize("NFKC").toLowerCase(),
    searchText: [entry.kind, resource.tree, resource.path, resource.media_type, resource.sha256]
      .join("\n")
      .normalize("NFKC")
      .toLowerCase(),
    resourceMediaTypes: [resource.media_type],
    engineCatalogRevision: null,
    snapshotSequence: record.manifest.publication_sequence,
    searchMetadataTruncated: false,
  }
}

export function snapshotCandidates(record: TaskArtifactSnapshotRecord): CatalogCandidate[] {
  const refs = taskArtifactSnapshotResourceRefs(record)
  const resources = refs.map((resource) => resourceCandidate(record, resource))
  return record.manifest.snapshot_kind === "catalog" ? [snapshotCandidate(record, refs), ...resources] : resources
}
