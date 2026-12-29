import { type CatalogMetadataBinding, type ScopedCapabilitySnapshot, type CatalogToolBinding } from "./contracts"
import { projectMcpRuntimeNames } from "./identity"
import { isToolVisibilityAppOnly } from "@modelcontextprotocol/ext-apps/app-bridge"
import { toolDefinitionDigest } from "./tool-binding"
import { compareCanonicalStrings } from "@/util/canonical-digest"

export function resourceIdentity(serverID: string, uri: string) {
  return `client:${Buffer.from(serverID, "utf8").toString("base64url")}:uri:${Buffer.from(uri, "utf8").toString("base64url")}`
}

export function resourceTemplateIdentity(serverID: string, uriTemplate: string) {
  return `client:${Buffer.from(serverID, "utf8").toString("base64url")}:template:${Buffer.from(uriTemplate, "utf8").toString("base64url")}`
}

export function catalogPromptBindings(
  serverID: string,
  snapshot: ScopedCapabilitySnapshot,
): readonly CatalogMetadataBinding[] {
  return Object.freeze(
    projectMcpRuntimeNames({
      ownerRef: `mcp-server:${serverID}:prompt`,
      separator: "_",
      capabilities: snapshot.prompt_definitions.map((definition) => ({
        serverID,
        capabilityName: definition.name,
        value: definition,
      })),
    }).map(({ runtimeName, value }) =>
      Object.freeze({
        runtime_name: runtimeName,
        server_id: serverID,
        capability_name: value.name,
        ...(typeof value.description === "string" ? { description: value.description } : {}),
      }),
    ),
  )
}

export function catalogResourceBindings(
  serverID: string,
  snapshot: ScopedCapabilitySnapshot,
): readonly CatalogMetadataBinding[] {
  const concrete = snapshot.resource_definitions.map(({ uri, name, description }) =>
    Object.freeze({
      runtime_name: resourceIdentity(serverID, uri),
      server_id: serverID,
      capability_name: name,
      uri,
      ...(description !== undefined ? { description } : {}),
    }),
  )
  const templates = (snapshot.resource_template_definitions ?? []).map(({ uriTemplate, name, description }) =>
    Object.freeze({
      runtime_name: resourceTemplateIdentity(serverID, uriTemplate),
      server_id: serverID,
      capability_name: name,
      uriTemplate,
      ...(description !== undefined ? { description } : {}),
    }),
  )
  return Object.freeze([...concrete, ...templates])
}

export function catalogToolBindings(
  serverID: string,
  configDigest: string,
  snapshot: ScopedCapabilitySnapshot,
): readonly CatalogToolBinding[] {
  return Object.freeze(
    projectMcpRuntimeNames({
      ownerRef: `mcp-server:${serverID}`,
      separator: "_",
      capabilities: snapshot.tool_definitions
        .filter((tool) => !isToolVisibilityAppOnly(tool))
        .map((tool) => ({ serverID, capabilityName: tool.name, value: tool })),
    })
      .map(({ runtimeName, value: tool }) => {
        return Object.freeze({
          runtime_name: runtimeName,
          server_id: serverID,
          tool_name: tool.name,
          config_digest: configDigest,
          tool_digest: toolDefinitionDigest(tool),
        })
      })
      .sort((left, right) => compareCanonicalStrings(left.runtime_name, right.runtime_name)),
  )
}

export function runtimeToolName(serverID: string, toolName: string): string {
  return projectMcpRuntimeNames({
    ownerRef: "mcp-runtime-name",
    separator: "_",
    capabilities: [{ serverID, capabilityName: toolName, value: null }],
  })[0]!.runtimeName
}
