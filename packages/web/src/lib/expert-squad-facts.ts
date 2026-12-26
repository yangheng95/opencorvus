import { ExpertSquadRegistry } from "../../../opencorvus/script/website-boundary/src/expert-squad/registry.js"
import { CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"

type FactSource = Pick<
  ExpertSquadRegistry.CatalogPackage,
  | "namespace"
  | "id"
  | "name"
  | "label"
  | "description"
  | "version"
  | "packageDigest"
  | "selector"
  | "manifest"
>

// The website boundary exposes typed projection entries. The market's aggregate
// counts cover installable packages only, so run its producer on each manifest
// (including embedded packages and revisions reconstructed from an archive).
const { materializeExpertSquadCapabilities }: {
  materializeExpertSquadCapabilities(input: {
    manifest: ExpertSquadRegistry.Manifest
    projection: ExpertSquadRegistry.Projection
    runtime: { kind: "scheduler" } | { kind: "worker"; baseRole: ExpertSquadRegistry.AgentProjectionEntry["baseRole"] }
    context: string
  }): { expandedRefs: readonly CapabilityRef[] }
} = require("../../../opencorvus/src/expert-squad/capability-grants")

export function projectExpertSquadFacts(loaded: FactSource) {
  const skills = new Set<string>()
  const tools = new Set<string>()
  const mcp = new Set<string>()
  const packageSkills = new Set<string>()
  const packageTools = new Set<string>()
  const packageMcp = new Set<string>()

  const count = (ref: CapabilityRef) => {
    if (ref.kind === "skill") {
      skills.add(CapabilityRefCodec.encode(ref))
      if (ref.source === "package") packageSkills.add(ref.local_ref)
      return
    }
    if (ref.kind === "tool") {
      tools.add(CapabilityRefCodec.encode(ref))
      if (ref.source === "package") packageTools.add(ref.local_ref)
      return
    }
    if (!ref.kind.startsWith("mcp_")) return
    mcp.add(CapabilityRefCodec.encode(ref))
    if (ref.source === "package") packageMcp.add(ref.local_ref)
  }

  const manifest = loaded.manifest
  const scheduler = materializeExpertSquadCapabilities({
    manifest,
    projection: manifest.capability_projection.scheduler,
    runtime: { kind: "scheduler" },
    context: `${loaded.id}.capability_projection.scheduler`,
  })
  for (const ref of scheduler.expandedRefs) count(ref)
  for (const { agentID, projection, baseRole } of ExpertSquadRegistry.agentProjectionEntries(manifest)) {
    const worker = materializeExpertSquadCapabilities({
      manifest,
      projection,
      runtime: { kind: "worker", baseRole },
      context: `${loaded.id}.capability_projection.agents.${agentID}`,
    })
    for (const ref of worker.expandedRefs) count(ref)
  }

  return {
    identity: {
      namespace: loaded.namespace,
      id: loaded.id,
      version: loaded.version,
      digest: loaded.packageDigest,
    },
    name: loaded.name,
    label: loaded.label,
    description: loaded.description ?? "",
    selectorSummary: loaded.selector.summary,
    pillars: loaded.manifest.product_pillars,
    agents: Object.entries(loaded.manifest.capability_projection.agents).map(([id, projection]) => ({
      id,
      label: projection.label,
      description: projection.description,
      baseRole: projection.base_role,
    })),
    workflows: Object.entries(loaded.manifest.capability_projection.virtual_workflows ?? {}).map(([id, workflow]) => ({
      id,
      label: workflow.label,
      description: workflow.description,
      nodes: Object.entries(workflow.nodes).map(([nodeID, node]) => ({
        id: nodeID,
        agentID: node.agent_id,
        description: node.description,
        dependsOn: node.depends_on,
      })),
    })),
    projectedCapabilities: {
      skills: skills.size,
      tools: tools.size,
      mcp: mcp.size,
    },
    packageOwnedCapabilities: {
      skills: packageSkills.size,
      tools: packageTools.size,
      mcp: packageMcp.size,
    },
    configuration: {
      fields: loaded.manifest.configuration?.fields.length ?? 0,
      required:
        loaded.manifest.configuration?.fields.filter((field: { required: boolean }) => field.required).length ?? 0,
    },
  }
}

export type ExpertSquadFacts = ReturnType<typeof projectExpertSquadFacts>
