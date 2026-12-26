import { type ExpertSquadManifestV2, ExpertSquadManifestV2Schema } from "../expert-squad-manifest-v2.js"
import { type CapabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import {
  type ExpertSquadValidationDiagnostic,
  CANONICAL_EXPERT_SQUAD_ID,
  throwValidationDiagnostics,
} from "./diagnostics.js"

export function projectionCapabilityLeaves(
  manifest: ExpertSquadManifestV2,
  projection:
    | ExpertSquadManifestV2["capability_projection"]["scheduler"]
    | ExpertSquadManifestV2["capability_projection"]["agents"][string],
): CapabilityRef[] {
  return projection.capability_refs.flatMap((encoded) => {
    const ref = CapabilityRefCodec.decode(encoded)
    if (ref.kind !== "capability_set") return [ref]
    if (ref.source !== "package" || ref.owner_ref !== manifest.id) return []
    return manifest.capability_sets[ref.local_ref]!.member_refs.map(CapabilityRefCodec.decode)
  })
}

export function manifestShapeDiagnostics(input: unknown): {
  manifest?: ExpertSquadManifestV2
  diagnostics: ExpertSquadValidationDiagnostic[]
} {
  const parsed = ExpertSquadManifestV2Schema.safeParse(input)
  if (parsed.success) return { manifest: parsed.data, diagnostics: [] }
  return {
    diagnostics: parsed.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? `manifest.${issue.path.join(".")}` : "manifest",
      message: issue.message,
    })),
  }
}

export function assertCanonicalCollaborationID(value: string, field: string): string {
  if (!CANONICAL_EXPERT_SQUAD_ID.test(value) || value.length > 64) {
    throw new Error(`${field} must be a canonical lower-kebab-case identifier: ${JSON.stringify(value)}`)
  }
  return value
}

export function assertDistinctCanonicalIDs(values: readonly string[], field: string): Set<string> {
  const result = new Set<string>()
  for (const value of values) {
    assertCanonicalCollaborationID(value, field)
    if (result.has(value)) throw new Error(`${field} contains duplicate identifier: ${value}`)
    result.add(value)
  }
  return result
}

export function validateExpertSquadManifestDispatchTopology(input: unknown): ExpertSquadManifestV2 {
  const shape = manifestShapeDiagnostics(input)
  throwValidationDiagnostics(shape.diagnostics)
  return validateParsedTopology(shape.manifest!)
}

export function validateParsedTopology(manifest: ExpertSquadManifestV2): ExpertSquadManifestV2 {
  const diagnostics: ExpertSquadValidationDiagnostic[] = []
  for (const [workflowID, workflow] of Object.entries(manifest.capability_projection.virtual_workflows ?? {})) {
    const workflowPath = `manifest.capability_projection.virtual_workflows.${workflowID}`
    for (const [nodeID, node] of Object.entries(workflow.nodes)) {
      const nodePath = `${workflowPath}.nodes.${nodeID}`
      if (!Object.hasOwn(manifest.capability_projection.agents, node.agent_id)) {
        diagnostics.push({
          path: `${nodePath}.agent_id`,
          message: `references unknown projected agent ${node.agent_id}`,
        })
      }
      for (const dependencyID of node.depends_on) {
        if (workflow.strategy === "dag" && dependencyID === nodeID) {
          diagnostics.push({ path: `${nodePath}.depends_on`, message: "cannot depend on itself" })
        }
        if (!Object.hasOwn(workflow.nodes, dependencyID)) {
          diagnostics.push({ path: `${nodePath}.depends_on`, message: `references unknown dependency ${dependencyID}` })
        }
      }
    }

    const visiting = new Set<string>()
    const visited = new Set<string>()
    const cycleNodes = new Set<string>()
    const visit = (nodeID: string): void => {
      if (visiting.has(nodeID)) {
        cycleNodes.add(nodeID)
        return
      }
      if (visited.has(nodeID)) return
      visiting.add(nodeID)
      for (const dependencyID of workflow.nodes[nodeID]!.depends_on) {
        if (Object.hasOwn(workflow.nodes, dependencyID)) visit(dependencyID)
      }
      visiting.delete(nodeID)
      visited.add(nodeID)
    }
    for (const nodeID of Object.keys(workflow.nodes).sort()) visit(nodeID)
    if (workflow.strategy === "dag" && cycleNodes.size > 0) {
      diagnostics.push({
        path: `${workflowPath}.nodes`,
        message: `contains a dependency cycle involving ${[...cycleNodes].sort().join(", ")}`,
      })
    }
  }
  throwValidationDiagnostics(diagnostics)
  return manifest
}

/** A deterministic read-only view of one dependency depth in a virtual workflow. */
export interface ExpertSquadWorkflowTopologyWave {
  readonly depth: number
  readonly node_ids: readonly string[]
}

/**
 * Author-facing graph facts derived from manifest v2. These facts are not
 * scheduler state and do not impose a minimum width or a preferred topology.
 */
export interface ExpertSquadWorkflowTopologyAnalysis {
  readonly workflow_id: string
  readonly node_count: number
  readonly initial_frontier_node_ids: readonly string[]
  readonly waves: readonly ExpertSquadWorkflowTopologyWave[]
  readonly join_node_ids: readonly string[]
  readonly critical_path_node_count: number | null
  readonly maximum_parallel_width: number | null
  readonly structure: "flat_planner_parallel_workers" | "parallel_workers_join" | "dependency_dag" | "adaptive_graph"
  readonly strategy: "adaptive" | "dag" | "loop" | "choice"
  readonly planner_node_id: string | null
  readonly parallel_worker_node_ids: readonly string[]
}

/**
 * Validate a manifest and describe all dependency-ready depth frontiers.
 * Runtime remains the sole owner of dispatch readiness; this report only helps
 * package authors see joins and accidental serialization before installation.
 */
export function analyzeExpertSquadWorkflowTopology(input: unknown): readonly ExpertSquadWorkflowTopologyAnalysis[] {
  const manifest = validateExpertSquadManifestDispatchTopology(input)
  return Object.entries(manifest.capability_projection.virtual_workflows ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([workflowID, workflow]) => {
      const visiting = new Set<string>()
      const visited = new Set<string>()
      let cyclic = false
      const inspect = (id: string): void => {
        if (visiting.has(id)) {
          cyclic = true
          return
        }
        if (visited.has(id)) return
        visiting.add(id)
        for (const predecessor of workflow.nodes[id]!.depends_on) inspect(predecessor)
        visiting.delete(id)
        visited.add(id)
      }
      for (const id of Object.keys(workflow.nodes)) inspect(id)
      if (cyclic || Object.keys(workflow.nodes).length === 0)
        return {
          workflow_id: workflowID,
          strategy: workflow.strategy ?? "adaptive",
          node_count: Object.keys(workflow.nodes).length,
          initial_frontier_node_ids: Object.keys(workflow.nodes)
            .filter((id) => workflow.nodes[id]!.depends_on.length === 0)
            .sort(),
          waves: [],
          join_node_ids: [],
          critical_path_node_count: null,
          maximum_parallel_width: null,
          structure: "adaptive_graph" as const,
          planner_node_id: null,
          parallel_worker_node_ids: [],
        }
      const depths = new Map<string, number>()
      const depthOf = (nodeID: string): number => {
        const known = depths.get(nodeID)
        if (known !== undefined) return known
        const dependencies = workflow.nodes[nodeID]!.depends_on
        const depth = dependencies.length === 0 ? 0 : Math.max(...dependencies.map(depthOf)) + 1
        depths.set(nodeID, depth)
        return depth
      }
      const waveMap = new Map<number, string[]>()
      for (const nodeID of Object.keys(workflow.nodes).sort()) {
        const depth = depthOf(nodeID)
        const nodeIDs = waveMap.get(depth) ?? []
        nodeIDs.push(nodeID)
        waveMap.set(depth, nodeIDs)
      }
      const waves = [...waveMap.entries()]
        .sort(([left], [right]) => left - right)
        .map(([depth, nodeIDs]) => ({ depth, node_ids: nodeIDs }))
      const initialFrontier = waves[0]?.node_ids ?? []
      const secondFrontier = waves[1]?.node_ids ?? []
      const plannerNodeID =
        waves.length === 2 &&
        initialFrontier.length === 1 &&
        secondFrontier.length >= 2 &&
        secondFrontier.every((nodeID) => {
          const dependencies = workflow.nodes[nodeID]!.depends_on
          return dependencies.length === 1 && dependencies[0] === initialFrontier[0]
        })
          ? initialFrontier[0]!
          : null
      const parallelJoin =
        waves.length === 2 &&
        initialFrontier.length >= 2 &&
        secondFrontier.length === 1 &&
        workflow.nodes[secondFrontier[0]!]!.depends_on.length === initialFrontier.length &&
        initialFrontier.every((nodeID) => workflow.nodes[secondFrontier[0]!]!.depends_on.includes(nodeID))
      return {
        workflow_id: workflowID,
        strategy: workflow.strategy ?? "adaptive",
        node_count: Object.keys(workflow.nodes).length,
        initial_frontier_node_ids: initialFrontier,
        waves,
        join_node_ids: Object.entries(workflow.nodes)
          .filter(([, node]) => node.depends_on.length > 1)
          .map(([nodeID]) => nodeID)
          .sort(),
        critical_path_node_count: waves.length,
        maximum_parallel_width: Math.max(...waves.map((wave) => wave.node_ids.length)),
        structure: plannerNodeID
          ? "flat_planner_parallel_workers"
          : parallelJoin
            ? "parallel_workers_join"
            : "dependency_dag",
        planner_node_id: plannerNodeID,
        parallel_worker_node_ids: plannerNodeID ? secondFrontier : [],
      }
    })
}
