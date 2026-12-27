import { Identifier } from "@/id/id"

const INTERACTIVE_ARTIFACT_PUBLISHER_TOOLS = new Set([
  "publish_interactive_artifact",
  "work_artifact_deliver",
])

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

/** Completed artifact-publishing tool results address the copied snapshot ID rather than the source artifact. */
export function copiedInteractiveArtifactToolResult<
  T extends { metadata?: Record<string, unknown>; output?: string },
>(tool: string, result: T, artifacts?: ReadonlyMap<string, string>): {
  metadata: T["metadata"]
  output?: string
} {
  if (!artifacts?.size || !INTERACTIVE_ARTIFACT_PUBLISHER_TOOLS.has(tool)) {
    return {
      metadata: result.metadata,
      ...(result.output !== undefined ? { output: result.output } : {}),
    }
  }
  let metadata = result.metadata
  if (metadata && typeof metadata.artifactID === "string") {
    const copiedID = artifacts.get(metadata.artifactID)
    if (copiedID) metadata = { ...metadata, artifactID: copiedID }
  }
  let output = result.output
  if (typeof output === "string" && output.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(output) as Record<string, unknown>
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.artifactID === "string") {
        const copiedID = artifacts.get(parsed.artifactID)
        if (copiedID) {
          output = JSON.stringify({ ...parsed, artifactID: copiedID })
        }
      }
    } catch {
      // Preserve non-JSON historical tool outputs untouched.
    }
  }
  return {
    metadata,
    ...(output !== undefined ? { output } : {}),
  }
}
