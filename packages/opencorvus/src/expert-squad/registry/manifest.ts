import { DynamicAgentIDSchema } from "@/agent/dynamic-agent-id"
import { RuntimeTemplateID, type RuntimeTemplateID as RuntimeTemplateIDValue } from "@/agent/runtime-template-id"
import { parseFrontmatter } from "@/util/frontmatter"
import { validateExpertSquadManifestDispatchTopology } from "@opencorvus-ai/sdk/expert-squad-authoring"
import { type AgentProjection, type Manifest } from "./contract"

export function parseReadmeText(text: string, context: string): string {
  const parsed = parseFrontmatter(text)
  const content = parsed.content.trim()
  if (!content) throw new Error(`${context}: referenced file is blank`)
  return content
}

function assertRuntimeTemplateID(value: string, context: string): asserts value is RuntimeTemplateIDValue {
  try {
    RuntimeTemplateID.get(value)
  } catch {
    throw new Error(`${context}: unknown runtime template "${value}"`)
  }
}

export function assertAgentID(value: string, context: string): asserts value is string {
  const parsed = DynamicAgentIDSchema.safeParse(value)
  if (!parsed.success) throw new Error(`${context}: invalid dynamic agent id "${value}"`)
}

export interface AgentProjectionEntry {
  agentID: string
  baseRole: RuntimeTemplateIDValue
  projection: AgentProjection
}

export function projectionBaseRole(projection: AgentProjection, context: string): RuntimeTemplateIDValue {
  assertRuntimeTemplateID(projection.base_role, `${context}.base_role`)
  return projection.base_role
}

export function agentProjectionEntries(manifest: Manifest): AgentProjectionEntry[] {
  return Object.entries(manifest.capability_projection.agents).map(([agentID, projection]) => {
    assertAgentID(agentID, `capability_projection.agents.${agentID}`)
    return {
      agentID,
      projection,
      baseRole: projectionBaseRole(projection, `capability_projection.agents.${agentID}`),
    }
  })
}

export function agentProjectionForID(
  manifest: Manifest,
  agentID: string,
  context = `capability_projection.agents.${agentID}`,
): AgentProjectionEntry | undefined {
  assertAgentID(agentID, context)
  const projection = manifest.capability_projection.agents[agentID]
  if (!projection) return undefined
  return {
    agentID,
    projection,
    baseRole: projectionBaseRole(projection, context),
  }
}

export function validateProjectionTopology(manifest: Manifest) {
  for (const [agentID, projection] of Object.entries(manifest.capability_projection.agents)) {
    const context = `capability_projection.agents.${agentID}`
    projectionBaseRole(projection, context)
  }
  validateExpertSquadManifestDispatchTopology(manifest)
}
