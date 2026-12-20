import z from "zod"
import {
  MulticaPreviewMcpServerSchema,
  MulticaPreviewMcpReplacementSchema,
  MulticaPreviewMcpOmissionSchema,
  type MulticaSnapshot,
  type MulticaOpenCorvusMapping,
  compareMcpReplacementIdentity,
} from "./contracts"
import { BROWSER_USE_TOOL_IDS } from "../../browser-use/protocol"
import { SOURCE_MCP_SERVER_LIMIT, targetMcpServerID, targetAgentID } from "./identity"
import { MCP } from "../../mcp"

type MulticaMcpAnalysis = {
  blockers: string[]
  servers: z.infer<typeof MulticaPreviewMcpServerSchema>[]
  repairCandidates: z.infer<typeof MulticaPreviewMcpReplacementSchema>[]
  replacements: z.infer<typeof MulticaPreviewMcpReplacementSchema>[]
  omissions: z.infer<typeof MulticaPreviewMcpOmissionSchema>[]
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function portableRemoteMcpURL(value: unknown): { url: string; reason?: never } | { reason: string; url?: never } {
  if (typeof value !== "string") return { reason: "url must be a string" }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { reason: "url is invalid" }
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { reason: "url must not contain user info, query credentials, or a fragment" }
  }
  const loopback = ["127.0.0.1", "[::1]", "::1", "localhost"].includes(parsed.hostname.toLowerCase())
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    return { reason: "url must use HTTPS, or HTTP only for an explicit loopback endpoint" }
  }
  return { url: value }
}

export function mcpReplacementKey(agentID: string, sourceName: string): string {
  return JSON.stringify([agentID, sourceName])
}

function browserUseReplacement(agentID: string, sourceName: string) {
  return MulticaPreviewMcpReplacementSchema.parse({
    agentID,
    sourceName,
    target: "opencorvus-browser",
    targetToolRefs: [...BROWSER_USE_TOOL_IDS],
  })
}

export async function analyzePortableMcp(
  snapshot: MulticaSnapshot,
  projectDirectory: string,
  mapping: MulticaOpenCorvusMapping,
): Promise<MulticaMcpAnalysis> {
  const blockers: string[] = []
  const servers: z.infer<typeof MulticaPreviewMcpServerSchema>[] = []
  const repairCandidates: z.infer<typeof MulticaPreviewMcpReplacementSchema>[] = []
  const replacements: z.infer<typeof MulticaPreviewMcpReplacementSchema>[] = []
  const omissions: z.infer<typeof MulticaPreviewMcpOmissionSchema>[] = []
  const requestedReplacements = new Map(
    mapping.mcp_replacements.map((replacement) => [
      mcpReplacementKey(replacement.source_agent_id, replacement.source_server_name),
      replacement,
    ]),
  )
  const appliedReplacementKeys = new Set<string>()
  const requestedOmissions = new Map(
    mapping.mcp_omissions.map((omission) => [
      mcpReplacementKey(omission.source_agent_id, omission.source_server_name),
      omission,
    ]),
  )
  const appliedOmissionKeys = new Set<string>()
  let sourceServerCount = 0
  for (const agent of snapshot.agents) {
    if (agent.mcp_config_redacted) {
      blockers.push(
        `Agent ${agent.name} MCP configuration is redacted and cannot be imported without its exact source.`,
      )
      continue
    }
    if (agent.mcp_config == null) continue
    const config = recordValue(agent.mcp_config)
    if (!config) {
      blockers.push(`Agent ${agent.name} MCP configuration is not a structured mcpServers object.`)
      continue
    }
    const topLevelFields = Object.keys(config).sort()
    const unknownTopLevelFields = topLevelFields.filter((field) => field !== "mcpServers")
    if (unknownTopLevelFields.length) {
      blockers.push(
        `Agent ${agent.name} MCP configuration has unsupported top-level fields: ${unknownTopLevelFields.join(", ")}.`,
      )
      continue
    }
    const sourceServers = recordValue(config.mcpServers)
    if (!sourceServers) {
      blockers.push(`Agent ${agent.name} MCP configuration requires an object-valued mcpServers field.`)
      continue
    }
    const entries = Object.entries(sourceServers).sort(([left], [right]) => left.localeCompare(right))
    const targetServerIDs = new Set<string>()
    sourceServerCount += entries.length
    if (sourceServerCount > SOURCE_MCP_SERVER_LIMIT) {
      blockers.push(`Squad MCP configuration exceeds the ${SOURCE_MCP_SERVER_LIMIT} server limit.`)
      break
    }
    for (const [sourceName, sourceValue] of entries) {
      const context = `Agent ${agent.name} MCP server ${JSON.stringify(sourceName)}`
      if (!sourceName.trim()) {
        blockers.push(`Agent ${agent.name} has an MCP server with an empty name.`)
        continue
      }
      const sourceKey = mcpReplacementKey(agent.id, sourceName)
      const requestedOmission = requestedOmissions.get(sourceKey)
      if (requestedOmission) {
        omissions.push({ agentID: agent.id, sourceName, reason: requestedOmission.reason })
        appliedOmissionKeys.add(sourceKey)
        continue
      }
      const server = recordValue(sourceValue)
      if (!server) {
        blockers.push(`${context} must be an object.`)
        continue
      }
      const supportedFields = new Set([
        "type",
        "url",
        "command",
        "args",
        "env",
        "headers",
        "oauth",
        "headersHelper",
        "alwaysLoad",
      ])
      const unknownFields = Object.keys(server)
        .filter((field) => !supportedFields.has(field))
        .sort()
      if (unknownFields.length) {
        blockers.push(`${context} has unsupported fields: ${unknownFields.join(", ")}.`)
        continue
      }
      const localDeclaration = server.command !== undefined || server.type === "stdio" || server.type === "local"
      if (localDeclaration) {
        const commandIsValid = typeof server.command === "string" && server.command.trim().length > 0
        const argsAreValid =
          server.args === undefined ||
          (Array.isArray(server.args) && server.args.every((argument) => typeof argument === "string"))
        const localTypeIsValid = server.type === undefined || server.type === "stdio" || server.type === "local"
        const hasRemoteOrSecretMaterial =
          server.url !== undefined ||
          server.env !== undefined ||
          server.headers !== undefined ||
          server.oauth !== undefined ||
          server.headersHelper !== undefined ||
          (server.alwaysLoad !== undefined && server.alwaysLoad !== false)
        if (!commandIsValid || !argsAreValid || !localTypeIsValid || hasRemoteOrSecretMaterial) {
          blockers.push(
            `${context} is a local process that cannot be replaced safely because its command shape or configuration is not portable and secret-free.`,
          )
          continue
        }
        const replacement = browserUseReplacement(agent.id, sourceName)
        const replacementKey = mcpReplacementKey(agent.id, sourceName)
        if (requestedReplacements.has(replacementKey)) {
          replacements.push(replacement)
          appliedReplacementKeys.add(replacementKey)
        } else {
          repairCandidates.push(replacement)
          blockers.push(
            `${context} is a local stdio process; import requires an explicit mapping to native Browser Use tools supported by the source evidence.`,
          )
        }
        continue
      }
      if (server.type !== "http" && server.type !== "streamable-http" && server.type !== "sse") {
        blockers.push(`${context} requires an explicit type of http, streamable-http, or sse.`)
        continue
      }
      if (server.args !== undefined || server.env !== undefined) {
        blockers.push(`${context} contains local-process args or environment and is not a portable remote MCP.`)
        continue
      }
      const headers = recordValue(server.headers)
      if (server.headers !== undefined && !headers) {
        blockers.push(`${context} headers must be an object.`)
        continue
      }
      if (headers && Object.keys(headers).length > 0) {
        blockers.push(
          `${context} contains static headers that may carry credentials and cannot be written to a package.`,
        )
        continue
      }
      if (server.oauth !== undefined && server.oauth !== false) {
        blockers.push(`${context} contains OAuth material; credentials are never copied into an expert-squad package.`)
        continue
      }
      if (server.headersHelper !== undefined) {
        blockers.push(`${context} contains an executable headers helper and cannot be imported as package data.`)
        continue
      }
      if (server.alwaysLoad !== undefined && server.alwaysLoad !== false) {
        blockers.push(`${context} requires alwaysLoad behavior that the package MCP contract does not declare.`)
        continue
      }
      const portableURL = portableRemoteMcpURL(server.url)
      if ("reason" in portableURL) {
        blockers.push(`${context} ${portableURL.reason}.`)
        continue
      }
      const transport = server.type === "sse" ? "sse" : "streamable-http"
      const targetServerID = targetMcpServerID(sourceName)
      if (targetServerIDs.has(targetServerID)) {
        blockers.push(`${context} collides with another stable target MCP server identity.`)
        continue
      }
      targetServerIDs.add(targetServerID)
      try {
        const capabilities = await MCP.inspectScopedCapabilities({
          key: `${targetAgentID(agent.id)}-${targetServerID}`,
          mcp: {
            type: "remote",
            url: portableURL.url,
            transport,
            oauth: false,
          },
          cwd: projectDirectory,
          processAuthority: { kind: "host", cwd: projectDirectory },
        })
        if (capabilities.tools.length + capabilities.prompts.length + capabilities.resources.length === 0) {
          blockers.push(`${context} connected but exposed no tools, prompts, or resources.`)
          continue
        }
        servers.push(
          MulticaPreviewMcpServerSchema.parse({
            agentID: agent.id,
            sourceName,
            targetServerID,
            url: portableURL.url,
            transport,
            capabilities,
          }),
        )
      } catch {
        blockers.push(
          `${context} capability discovery failed; verify endpoint reachability, protocol, and public access.`,
        )
      }
    }
  }
  for (const replacement of mapping.mcp_replacements) {
    const key = mcpReplacementKey(replacement.source_agent_id, replacement.source_server_name)
    if (!appliedReplacementKeys.has(key)) {
      throw new Error(
        `OpenCorvus mapping mcp_replacements entry ${replacement.source_agent_id}/${JSON.stringify(replacement.source_server_name)} does not identify a replaceable local Multica MCP server.`,
      )
    }
  }
  for (const omission of mapping.mcp_omissions) {
    const key = mcpReplacementKey(omission.source_agent_id, omission.source_server_name)
    if (!appliedOmissionKeys.has(key)) {
      throw new Error(
        `OpenCorvus mapping mcp_omissions entry ${omission.source_agent_id}/${JSON.stringify(omission.source_server_name)} does not identify an exact Multica MCP server declaration.`,
      )
    }
  }
  return {
    blockers: [...new Set(blockers)].sort(),
    repairCandidates: repairCandidates.sort((left, right) =>
      compareMcpReplacementIdentity(left.agentID, left.sourceName, right.agentID, right.sourceName),
    ),
    replacements: replacements.sort((left, right) =>
      compareMcpReplacementIdentity(left.agentID, left.sourceName, right.agentID, right.sourceName),
    ),
    omissions: omissions.sort((left, right) =>
      compareMcpReplacementIdentity(left.agentID, left.sourceName, right.agentID, right.sourceName),
    ),
    servers: servers.sort(
      (left, right) => left.agentID.localeCompare(right.agentID) || left.sourceName.localeCompare(right.sourceName),
    ),
  }
}
