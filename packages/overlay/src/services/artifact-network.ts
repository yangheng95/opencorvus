import type { ElementDefinition } from "cytoscape"
import type { InteractiveArtifactPayload } from "./interactive-artifact"

export type ArtifactNetworkPayload = Extract<InteractiveArtifactPayload, { renderer: "network@1" }>

const nodeID = (id: string) => `node:${id}`

/** Graph data is mutable presentation state; the published payload owns exports. */
export function artifactNetworkElements(payload: ArtifactNetworkPayload): ElementDefinition[] {
  return [
    ...payload.nodes.map((node) => ({
      data: { ...structuredClone(node), id: nodeID(node.id), originalID: node.id },
    })),
    ...payload.edges.map((edge) => ({
      data: {
        ...edge,
        id: `edge:${edge.id}`,
        originalID: edge.id,
        source: nodeID(edge.source),
        target: nodeID(edge.target),
        directed: edge.directed ?? true,
        weight: edge.weight ?? 1,
      },
    })),
  ]
}
