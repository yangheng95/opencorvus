import { Identifier } from "@/id/id"

/** Each copied Message owns one snapshot per referenced original artifact. */
export function prepareInteractiveArtifactCopies(artifactIDs: Iterable<string>): Map<string, string> {
  return new Map([...new Set(artifactIDs)].map((id) => [id, Identifier.ascending("artifact")]))
}

/** Host actions keep the original call number but address the local snapshot. */
export function copiedMcpAppMetadata<T extends Record<string, unknown> | null | undefined>(
  metadata: T, artifacts: ReadonlyMap<string, string>,
): T {
  if (metadata?.origin !== "mcp-app" && metadata?.origin !== "mcp-app-context") return metadata
  const id = typeof metadata.artifactID === "string" && artifacts.get(metadata.artifactID)
  return id ? { ...metadata, artifactID: id } : metadata
}
