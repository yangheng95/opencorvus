import type { TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"

export function resourceIdentity(resource: TaskArtifactRef): string {
  return [
    resource.snapshot.schema_version,
    resource.snapshot.project_id,
    resource.snapshot.task_id,
    resource.snapshot.snapshot_id,
    resource.snapshot.manifest_sha256,
    resource.tree,
    resource.path,
    resource.media_type,
    resource.bytes,
    resource.sha256,
  ].join("\u0000")
}
