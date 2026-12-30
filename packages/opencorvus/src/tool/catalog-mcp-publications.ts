import { type PublicationDraft, CapabilityOwnerUnavailableError, addPublication, addPublicationsByOwner } from "./catalog-publications"
import type { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { MCP } from "@/mcp"
import { CatalogBindingStaleError } from "@/mcp/contracts"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import {
  createCapabilityCatalogViewEntry,
  createCapabilityDescriptor,
  type CapabilityAvailability,
  type CapabilityBehavior,
  type CapabilityCaller,
  type CapabilityCatalogViewEntry,
  type CapabilityDescriptor,
  type CapabilityNextOwner,
} from "@/capability/descriptor"
import { capabilityRef, CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import { type HarnessGrantSet } from "@/capability/harness-projection"
import type { McpToolParentBindingV2 } from "@/capability/catalog-binding"
import { CapabilityRules } from "@/capability/rules"
import { visibleExecutionToolIDs } from "@/tool/execution-surface"

export function titleFromID(id: string): string {
  return id
    .split(/[-_]/g)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(" ")
}

export async function readOwner<T>(ownerRef: string, read: () => T | Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof CapabilityOwnerUnavailableError) throw error
    throw new CapabilityOwnerUnavailableError(ownerRef, error instanceof Error ? error.message : String(error), {
      cause: error,
    })
  }
}

export function descriptor(input: Parameters<typeof createCapabilityDescriptor>[0]): CapabilityDescriptor {
  return createCapabilityDescriptor(input)
}

export function view(input: {
  descriptor: CapabilityDescriptor
  caller: CapabilityCaller
  availability: CapabilityAvailability
  nextOwner?: CapabilityNextOwner
}): CapabilityCatalogViewEntry {
  return createCapabilityCatalogViewEntry({
    descriptor_ref: input.descriptor.ref,
    descriptor_digest: input.descriptor.metadata_digest,
    discoverable_by: [input.caller],
    availability: input.availability,
    next_owner: input.nextOwner ?? modelNextOwner(input.descriptor.behavior),
  })
}

export function platformToolRef(toolID: string): CapabilityRef {
  return capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: toolID })
}

function modelNextOwner(behavior: CapabilityBehavior): CapabilityNextOwner {
  switch (behavior.kind) {
    case "call_tool":
      return { kind: "call_tool", tool_id: behavior.tool_ref.local_ref }
    case "open_skill":
    case "open_mission_skill":
      return { kind: "load_skill", name: behavior.name }
    case "create_task":
      return { kind: "create_task_with_expert_squad", profile_id: behavior.profile_id }
    case "inspect_mcp":
      return { kind: "open_settings", target: `mcp.${behavior.server_ref.local_ref}` }
    case "manage":
      return { kind: "open_settings", target: behavior.action_tool_ref.local_ref }
    case "open_mcp_prompt":
    case "open_mcp_resource":
      return { kind: "unavailable", reason: `Use exact ${behavior.kind} action owner.` }
    case "unavailable":
      return { kind: "unavailable", reason: behavior.reason_code }
  }
}

export function toolDescriptor(input: {
  toolID: string
  ownerRef: string
  source?: "platform" | "project" | "package"
  description?: string
}): CapabilityDescriptor {
  const title = titleFromID(input.toolID)
  const ref = capabilityRef({
    kind: "tool",
    source: input.source ?? "platform",
    owner_ref: input.ownerRef,
    local_ref: input.toolID,
  })
  return descriptor({
    ref,
    name: input.toolID,
    description: input.description ?? `${title} is available from ${input.ownerRef}.`,
    aliases: [title],
    search_terms: [input.toolID, title],
    behavior: { kind: "call_tool", tool_ref: ref },
  })
}

export function descriptorForProjectedRef(
  ref: CapabilityRef,
  details?: { name?: string; description?: string },
): CapabilityDescriptor {
  const name = details?.name ?? ref.local_ref
  const description = details?.description ?? `Projected ${ref.kind.replaceAll("_", " ")} ${ref.local_ref}.`
  if (ref.kind === "skill" || ref.kind === "mission_skill") {
    return descriptor({
      ref,
      name,
      description,
      aliases: [],
      search_terms: [],
      behavior:
        ref.kind === "mission_skill"
          ? { kind: "open_mission_skill", loader_tool_ref: platformToolRef("mission_skill"), name }
          : { kind: "open_skill", loader_tool_ref: platformToolRef("skill"), name },
    })
  }
  if (ref.kind === "tool" || ref.kind === "mcp_tool") {
    return descriptor({
      ref,
      name,
      description,
      aliases: [titleFromID(ref.local_ref)],
      search_terms: [ref.local_ref, ...(ref.kind === "mcp_tool" ? ["MCP"] : [])],
      behavior: { kind: "call_tool", tool_ref: ref },
    })
  }
  if (ref.kind === "mcp_server") {
    return descriptor({
      ref,
      name,
      description,
      aliases: [],
      search_terms: ["MCP", "Model Context Protocol"],
      behavior: { kind: "unavailable", reason_code: "mcp_server_requires_context_owner" },
    })
  }
  return descriptor({
    ref,
    name,
    description,
    aliases: [],
    search_terms: [`MCP ${ref.kind === "mcp_prompt" ? "prompt" : "resource"}`],
    behavior: { kind: "unavailable", reason_code: `${ref.kind}_requires_exact_owner` },
  })
}

function descriptorForMcpMetadata(
  kind: "mcp_prompt" | "mcp_resource",
  ownerRef: string,
  binding: MCP.CatalogMetadataBinding,
): CapabilityDescriptor {
  const ref = capabilityRef({
    kind,
    source: "project",
    owner_ref: ownerRef,
    local_ref: binding.runtime_name,
  })
  const isTemplate = kind === "mcp_resource" && typeof binding.uriTemplate === "string" && binding.uriTemplate.length > 0
  const label = binding.capability_name.trim().slice(0, 240) || binding.runtime_name.slice(0, 240)
  const baseDescription =
    binding.description?.slice(0, 1_800) ??
    (isTemplate
      ? `Model Context Protocol resource template ${label} (${binding.uriTemplate}).`
      : `Model Context Protocol ${kind === "mcp_prompt" ? "prompt" : "resource"} ${label}.`)
  const description =
    isTemplate && binding.uriTemplate && !baseDescription.includes(binding.uriTemplate)
      ? `${baseDescription} (URI template: ${binding.uriTemplate})`.slice(0, 2_000)
      : baseDescription.slice(0, 2_000)
  const searchTerms = [
    kind === "mcp_prompt" ? "MCP prompt" : isTemplate ? "MCP resource template" : "MCP resource",
    ...(binding.uri ? [binding.uri] : []),
    ...(binding.uriTemplate ? [binding.uriTemplate] : []),
  ]
  const aliases = isTemplate && binding.uriTemplate ? [binding.uriTemplate.slice(0, 240)] : []
  return descriptor({
    ref,
    name: label,
    description,
    aliases,
    search_terms: searchTerms,
    behavior: {
      kind: "unavailable",
      reason_code:
        kind === "mcp_prompt"
          ? "mcp_prompt_metadata_only"
          : isTemplate
            ? "mcp_resource_template_metadata_only"
            : "mcp_resource_metadata_only",
    },
  })
}

function mcpAvailability(status: MCP.Status | undefined, assigned: boolean): CapabilityAvailability {
  if (status?.status === "needs_auth" || status?.status === "needs_client_registration") return "requires_auth"
  if (status?.status === "disabled" || status?.status === "failed") return "unavailable"
  return assigned ? "visible" : "installed_unbound"
}

export function unavailableMcpServerReason(serverID: string, status: MCP.Status | undefined): string {
  if (status?.status === "failed" && status.error.trim()) {
    return `MCP server ${serverID} is unavailable: ${status.error.trim()}`
  }
  return `MCP server ${serverID} is unavailable.`
}

export function scopedMcpAvailability(status: MCP.Status | undefined): CapabilityAvailability {
  if (status?.status === "needs_auth" || status?.status === "needs_client_registration") return "requires_auth"
  if (status?.status === "connected" || status?.status === "connecting") return "visible"
  return "unavailable"
}

export type RuntimeInput = {
  config: Config.Info
  sessionID: string
  agentID: string
  executionToolIDs: readonly string[]
  missionAgent?: SessionAgentRuntime
  harnessGrants?: HarnessGrantSet
  permission: CapabilityRules.Ruleset
  toolSwitches?: Readonly<Record<string, boolean>>
}

export async function publishMcpCapabilities(
  input: RuntimeInput,
  caller: CapabilityCaller,
  harnessGrants: HarnessGrantSet | undefined,
  discoverableGrantRefs: readonly CapabilityRef[],
  publications: Map<string, PublicationDraft>,
  mcpToolParentBindings: McpToolParentBindingV2[],
) {
  let directlyProjectedMcpToolDescriptors =
    harnessGrants
      ? discoverableGrantRefs.filter((ref) => ref.kind === "mcp_tool").map((ref) => descriptorForProjectedRef(ref))
      : []

  if (caller === "conversation" || caller === "mission") {
    const attachedServers = HostSessionMcpRuntime.attachedServerNames(input.sessionID)
    const authorizedAttachedServers = harnessGrants
      ? attachedServers.filter((serverID) =>
          discoverableGrantRefs.some(
            (ref) =>
              ref.kind === "mcp_server" &&
              ref.owner_ref.startsWith("host-session-mcp:") &&
              ref.local_ref === serverID,
          ),
        )
      : attachedServers
    const assignedMcpServerRefs = discoverableGrantRefs
      .filter((ref) => ref.kind === "mcp_server" && ref.owner_ref === "mcp-config")
      .map((ref) => ref.local_ref)
    assignedMcpServerRefs.push(...authorizedAttachedServers)
    const ownerDirectory = await readOwner("project-config", () =>
      EffectiveConfig.capabilityProjectDirectory({ sessionID: input.sessionID }),
    )
    let liveConfig = input.config
    let mcpCatalog: Awaited<ReturnType<typeof MCP.observedCatalogSnapshot>> | undefined
    for (let attempt = 0; attempt < 3; attempt += 1) {
      mcpCatalog = await readOwner("mcp-config", () => MCP.observedCatalogSnapshot(liveConfig, ownerDirectory))
      try {
        await HostSessionMcpRuntime.prepareCatalog(liveConfig, input.sessionID, assignedMcpServerRefs, ownerDirectory)
        break
      } catch (error) {
        if (!(error instanceof CatalogBindingStaleError) || attempt + 1 >= 3) throw error
        liveConfig = await readOwner("project-config", () =>
          EffectiveConfig.effective({ sessionID: input.sessionID }),
        )
      }
    }
    mcpCatalog ??= await readOwner("mcp-config", () => MCP.observedCatalogSnapshot(liveConfig, ownerDirectory))
    const hostSessionCatalogs = await readOwner("host-session-mcp", () =>
      HostSessionMcpRuntime.catalogSnapshots(input.sessionID),
    )
    const assignedServers = new Set(assignedMcpServerRefs)
    const candidateChildToolIDs = [
      ...hostSessionCatalogs.flatMap((catalog) =>
        Object.values(catalog.tool_bindings)
          .filter((binding) => assignedServers.has(binding.server_id))
          .map((binding) => binding.runtime_name),
      ),
      ...directlyProjectedMcpToolDescriptors.map((entry) => entry.ref.local_ref),
    ]
    const eligibleChildToolIDs = new Set(
      visibleExecutionToolIDs({
        toolIDs: [...new Set(candidateChildToolIDs)],
        permission: input.permission,
        switches: input.toolSwitches,
      }),
    )
    directlyProjectedMcpToolDescriptors = directlyProjectedMcpToolDescriptors.filter((entry) =>
      eligibleChildToolIDs.has(entry.ref.local_ref),
    )
    const descendantToolRefs = [
      ...hostSessionCatalogs.flatMap((catalog) => {
        const ownerRef = HostSessionMcpRuntime.catalogOwnerRef(catalog.owner.owner_id)
        return Object.values(catalog.tool_bindings)
          .filter((binding) => assignedServers.has(binding.server_id) && eligibleChildToolIDs.has(binding.runtime_name))
          .map((binding) =>
            capabilityRef({
              kind: "mcp_tool" as const,
              source: "project" as const,
              owner_ref: ownerRef,
              local_ref: binding.runtime_name,
            }),
          )
      }),
    ]
    const projectedMcpChildren = new Map(
      [...directlyProjectedMcpToolDescriptors.map((entry) => entry.ref), ...descendantToolRefs].map((ref) => [
        CapabilityRefCodec.encode(ref),
        descriptorForProjectedRef(ref),
      ]),
    )
    directlyProjectedMcpToolDescriptors = [...projectedMcpChildren.values()]
    const attachedServerSet = new Set(attachedServers)
    const configuredServerIDs = Object.keys(mcpCatalog.statuses).sort(compareCanonicalStrings)
    const configuredServerSet = new Set(configuredServerIDs)
    const makeMcpServerDescriptor = (ownerRef: string, serverID: string) => {
      const name = displayMcpName(serverID)
      const label = name.length > 240 ? `${name.slice(0, 239)}…` : name
      return descriptor({
        ref: capabilityRef({
          kind: "mcp_server",
          source: "project",
          owner_ref: ownerRef,
          local_ref: serverID,
        }),
        name: label,
        description: `Configured Model Context Protocol server ${label}.`,
        aliases: [],
        search_terms: ["MCP", "Model Context Protocol"],
        behavior: { kind: "unavailable", reason_code: "mcp_server_managed_in_settings" },
      })
    }
    // Publish ONLY project-configured servers under `mcp-config` so its
    // descriptor set is strictly determined by `mcpCatalog.owner_revision`
    // and never mutates when a session attaches or detaches ACP editor MCPs.
    const mcpServerDescriptors = configuredServerIDs.map((serverID) => makeMcpServerDescriptor("mcp-config", serverID))
    const mcpConfigToolDescriptors = mcpCatalog.tool_ids.map((toolID) =>
      descriptorForProjectedRef(
        capabilityRef({
          kind: "mcp_tool",
          source: "project",
          owner_ref: "mcp-config",
          local_ref: toolID,
        }),
      ),
    )
    for (const binding of Object.values(mcpCatalog.tool_bindings).filter((candidate) =>
      directlyProjectedMcpToolDescriptors.some(
        (entry) => entry.ref.owner_ref === "mcp-config" && entry.ref.local_ref === candidate.runtime_name,
      ),
    )) {
      mcpToolParentBindings.push({
        tool_ref: capabilityRef({
          kind: "mcp_tool",
          source: "project",
          owner_ref: "mcp-config",
          local_ref: binding.runtime_name,
        }),
        server_ref: capabilityRef({
          kind: "mcp_server",
          source: "project",
          owner_ref: "mcp-config",
          local_ref: binding.server_id,
        }),
      })
    }
    const mcpConfigDescriptors = [...mcpServerDescriptors, ...mcpConfigToolDescriptors]
    const projectedMcpRefIDs = new Set(
      directlyProjectedMcpToolDescriptors.map((entry) => CapabilityRefCodec.encode(entry.ref)),
    )
    const hostCatalogByOwner = new Map(
      hostSessionCatalogs.map((entry) => [HostSessionMcpRuntime.catalogOwnerRef(entry.owner.owner_id), entry]),
    )
    const hostStatusByServer = new Map(
      hostSessionCatalogs.flatMap((catalog) =>
        catalog.owner.entries.map((entry) => [entry.server_id, entry.status] as const),
      ),
    )
    for (const projected of directlyProjectedMcpToolDescriptors) {
      const inventory =
        projected.ref.owner_ref === "mcp-config"
          ? mcpCatalog.tool_ids
          : hostCatalogByOwner.get(projected.ref.owner_ref)?.tool_ids
      if (projected.ref.owner_ref.startsWith("host-session-mcp:") && !inventory) {
        throw new CapabilityOwnerUnavailableError(
          projected.ref.owner_ref,
          `Harness projects ${CapabilityRefCodec.encode(projected.ref)}, but its exact Host Session owner is absent.`,
        )
      }
      if (inventory && !inventory.includes(projected.ref.local_ref)) {
        throw new CapabilityOwnerUnavailableError(
          projected.ref.owner_ref,
          `Harness projects MCP Tool ${CapabilityRefCodec.encode(projected.ref)}, but its exact owner inventory does not publish it.`,
        )
      }
    }
    addPublication(publications, {
      ownerRef: "mcp-config",
      ownerRevision: mcpCatalog.owner_revision,
      descriptors: mcpConfigDescriptors,
      views: mcpConfigDescriptors.flatMap((entry) => {
        if (entry.ref.kind !== "mcp_server") {
          return projectedMcpRefIDs.has(CapabilityRefCodec.encode(entry.ref))
            ? [view({ descriptor: entry, caller, availability: "visible" })]
            : []
        }
        const assigned = assignedServers.has(entry.ref.local_ref)
        const effectiveStatus = assigned
          ? (hostStatusByServer.get(entry.ref.local_ref) ?? mcpCatalog.statuses[entry.ref.local_ref])
          : mcpCatalog.statuses[entry.ref.local_ref]
        const availability = mcpAvailability(effectiveStatus, assigned)
        return [
          view({
            descriptor: entry,
            caller,
            availability,
            nextOwner:
              availability === "unavailable"
                ? { kind: "unavailable", reason: unavailableMcpServerReason(entry.ref.local_ref, effectiveStatus) }
                : assigned
                  ? { kind: "open_settings", target: `mcp.${entry.ref.local_ref}` }
                  : { kind: "open_settings", target: `${input.agentID}.capability.mcp` },
          }),
        ]
      }),
    })
    for (const hostCatalog of hostSessionCatalogs) {
      const ownerRef = HostSessionMcpRuntime.catalogOwnerRef(hostCatalog.owner.owner_id)
      const attachedEntryIDs = [
        ...new Set(
          hostCatalog.owner.entries
            .map((entry) => entry.server_id)
            .filter((serverID) => attachedServerSet.has(serverID)),
        ),
      ].sort(compareCanonicalStrings)
      const attachedServerDescriptors = attachedEntryIDs.map((serverID) =>
        makeMcpServerDescriptor(ownerRef, serverID),
      )
      const toolDescriptors = hostCatalog.tool_ids.map((toolID) =>
        descriptorForProjectedRef(
          capabilityRef({ kind: "mcp_tool", source: "project", owner_ref: ownerRef, local_ref: toolID }),
        ),
      )
      const metadataDescriptors = [
        ...Object.values(hostCatalog.prompt_bindings).map((binding) =>
          descriptorForMcpMetadata("mcp_prompt", ownerRef, binding),
        ),
        ...Object.values(hostCatalog.resource_bindings).map((binding) =>
          descriptorForMcpMetadata("mcp_resource", ownerRef, binding),
        ),
      ]
      const descriptors = [...attachedServerDescriptors, ...toolDescriptors, ...metadataDescriptors]
      for (const binding of Object.values(hostCatalog.tool_bindings).filter(
        (candidate) => assignedServers.has(candidate.server_id) && eligibleChildToolIDs.has(candidate.runtime_name),
      )) {
        const serverOwnerRef =
          attachedServerSet.has(binding.server_id) || !configuredServerSet.has(binding.server_id)
            ? ownerRef
            : "mcp-config"
        mcpToolParentBindings.push({
          tool_ref: capabilityRef({
            kind: "mcp_tool",
            source: "project",
            owner_ref: ownerRef,
            local_ref: binding.runtime_name,
          }),
          server_ref: capabilityRef({
            kind: "mcp_server",
            source: "project",
            owner_ref: serverOwnerRef,
            local_ref: binding.server_id,
          }),
        })
      }
      addPublication(publications, {
        ownerRef,
        ownerRevision: hostCatalog.owner_revision,
        descriptors,
        views: [
          ...attachedServerDescriptors.map((entry) => {
            const effectiveStatus = hostStatusByServer.get(entry.ref.local_ref)
            const availability = mcpAvailability(effectiveStatus, true)
            return view({
              descriptor: entry,
              caller,
              availability,
              nextOwner:
                availability === "unavailable"
                  ? { kind: "unavailable", reason: unavailableMcpServerReason(entry.ref.local_ref, effectiveStatus) }
                  : { kind: "open_settings", target: `mcp.${entry.ref.local_ref}` },
            })
          }),
          ...toolDescriptors
            .filter((entry) => projectedMcpRefIDs.has(CapabilityRefCodec.encode(entry.ref)))
            .map((entry) => view({ descriptor: entry, caller, availability: "visible" })),
          ...metadataDescriptors.map((entry) => view({ descriptor: entry, caller, availability: "visible" })),
        ],
      })
    }
    const foreignMcpToolDescriptors = directlyProjectedMcpToolDescriptors.filter(
      (entry) => entry.ref.owner_ref !== "mcp-config" && !hostCatalogByOwner.has(entry.ref.owner_ref),
    )
    addPublicationsByOwner(publications, {
      ownerRevision: harnessGrants?.owner_revision ?? "direct-mcp-projection",
      descriptors: foreignMcpToolDescriptors,
      views: foreignMcpToolDescriptors.map((entry) => view({ descriptor: entry, caller, availability: "visible" })),
    })
  } else if (directlyProjectedMcpToolDescriptors.length > 0) {
    addPublicationsByOwner(publications, {
      ownerRevision: harnessGrants?.owner_revision ?? "direct-mcp-projection",
      descriptors: directlyProjectedMcpToolDescriptors,
      views: directlyProjectedMcpToolDescriptors.map((entry) =>
        view({ descriptor: entry, caller, availability: "visible" }),
      ),
    })
  }
}
