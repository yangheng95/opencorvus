import { createHash } from "node:crypto"
import {
  type MulticaSnapshot,
  MulticaPreviewMcpServerSchema,
  MulticaPreviewMcpReplacementSchema,
  MulticaPreviewMcpOmissionSchema,
  type MulticaOpenCorvusMapping,
} from "./contracts"
import z from "zod"

export const SOURCE_CONTRACT = "multica-api/v0.4" as const
export const TARGET_NAMESPACE = "multica" as const
export const REQUEST_INACTIVITY_MS = 30_000
export const RESPONSE_BYTE_LIMIT = 8 * 1024 * 1024
export const SOURCE_AGENT_LIMIT = 128
export const SOURCE_SKILL_LIMIT = 256
export const SOURCE_MCP_SERVER_LIMIT = 64

function sourceID(prefix: string, value: string): string {
  return `${prefix}${value.replaceAll("-", "").toLowerCase()}`
}

export function targetSquadID(sourceSquadID: string): string {
  return sourceID("multica-", sourceSquadID)
}

export function targetAgentID(sourceAgentID: string): string {
  return sourceID("multica-agent-", sourceAgentID)
}

export function targetSkillID(sourceSkillID: string): string {
  return sourceID("multica-skill-", sourceSkillID)
}

export function targetMcpServerID(sourceName: string): string {
  return `multica-mcp-${createHash("sha256").update(sourceName).digest("hex").slice(0, 32)}`
}

function stableJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJSON).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJSON(item)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

export function sourceDigest(
  snapshot: MulticaSnapshot,
  mcpServers: z.infer<typeof MulticaPreviewMcpServerSchema>[],
  mcpReplacements: z.infer<typeof MulticaPreviewMcpReplacementSchema>[],
  mcpOmissions: z.infer<typeof MulticaPreviewMcpOmissionSchema>[],
): string {
  const portableSnapshot = {
    contract: SOURCE_CONTRACT,
    server: configServerURL(snapshot.config.server_url).origin,
    workspaceID: snapshot.config.workspace_id,
    squad: snapshot.squad,
    members: snapshot.members,
    agents: snapshot.agents,
    skills: snapshot.skills,
    mcpServers,
    mcpReplacements,
    mcpOmissions,
  }
  return createHash("sha256").update(stableJSON(portableSnapshot)).digest("hex")
}

export function mappingDigest(mapping: MulticaOpenCorvusMapping): string {
  return createHash("sha256").update(stableJSON(mapping)).digest("hex")
}

export function configServerURL(value: string): URL {
  const url = new URL(value)
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Multica server_url must use HTTP or HTTPS: ${url.protocol}`)
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Multica server_url cannot contain credentials, query parameters, or a fragment")
  }
  return url
}
