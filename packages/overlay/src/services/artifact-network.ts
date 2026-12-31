import type { ElementDefinition } from "cytoscape"
import type { InteractiveArtifactPayload } from "./interactive-artifact"
import { matchesSearchTerms } from "./text-search"

export type ArtifactNetworkPayload = Extract<InteractiveArtifactPayload, { renderer: "network@1" }>

const nodeID = (id: string) => `node:${id}`

/** Search each original node's own identity and readable scalar metadata. */
export function artifactNetworkMatchingIDs(payload: ArtifactNetworkPayload, query: string): Set<string> {
  return new Set(payload.nodes.filter((node) => matchesSearchTerms(query, [
    node.id, node.label, node.group,
    ...Object.entries(node.metadata ?? {}).flatMap(([name, value]) => [name, JSON.stringify(value)]),
  ])).map((node) => node.id))
}

export type NetworkViewportSize = { width: number; height: number }
export type NetworkViewportTransform = { pan: { x: number; y: number }; zoom: number }

/** Project a custom pan/zoom viewport onto a resized host while keeping the same model focal area visible. */
export function projectNetworkViewport(input: {
  pan: { x: number; y: number }
  zoom: number
  from: NetworkViewportSize
  to: NetworkViewportSize
  minZoom: number
  maxZoom: number
}): NetworkViewportTransform {
  const { pan, zoom, from, to, minZoom, maxZoom } = input
  if (
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    !Number.isFinite(from.width) ||
    !Number.isFinite(from.height) ||
    !Number.isFinite(to.width) ||
    !Number.isFinite(to.height) ||
    from.width <= 0 ||
    from.height <= 0 ||
    to.width <= 0 ||
    to.height <= 0
  ) {
    return { pan: { x: pan.x, y: pan.y }, zoom }
  }
  if (from.width === to.width && from.height === to.height) {
    return { pan: { x: pan.x, y: pan.y }, zoom }
  }
  const centerModelX = (from.width / 2 - pan.x) / zoom
  const centerModelY = (from.height / 2 - pan.y) / zoom
  // Preserve the model span along the shorter side. Taking the smaller
  // per-axis ratio at each step would lose zoom on every aspect change.
  const scale = Math.min(to.width, to.height) / Math.min(from.width, from.height)
  const nextZoom = Math.min(maxZoom, Math.max(minZoom, zoom * scale))
  return {
    zoom: nextZoom,
    pan: {
      x: to.width / 2 - centerModelX * nextZoom,
      y: to.height / 2 - centerModelY * nextZoom,
    },
  }
}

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
