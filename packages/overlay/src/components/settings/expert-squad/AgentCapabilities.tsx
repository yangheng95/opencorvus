import { For, Show } from "solid-js"
import { formatNumber, t } from "../../../utils/i18n"
import { type ExpertSquadDetail } from "../../../services/expert-squad"
import { Icon, type IconName } from "../../ui/Icon"
import { CapabilityRefCodec, type CapabilityKind } from "@opencorvus-ai/util/capability-ref"

type ProjectionEntry = Pick<ExpertSquadDetail["capability_projection"]["scheduler"], "capability_refs">
type CapabilitySets = ExpertSquadDetail["capability_sets"]

function projectionLeafRefs(entry: ProjectionEntry, capabilitySets: CapabilitySets) {
  return entry.capability_refs.flatMap((encoded) => {
    const capability = CapabilityRefCodec.decode(encoded)
    if (capability.kind !== "capability_set") return [capability]
    if (capability.source !== "package") return []
    const definition = capabilitySets[capability.local_ref]
    if (!definition) throw new Error(`Missing package capability set ${capability.local_ref}`)
    return definition.member_refs.map(CapabilityRefCodec.decode)
  })
}

type CapabilityOrigin = "built_in" | "default" | "package"
type McpCapabilityKind = "server" | "tool" | "prompt" | "resource"

interface CapabilityItem {
  ref: string
  origin: CapabilityOrigin
  mcpKind?: McpCapabilityKind
}

function capabilityItems(
  entry: ProjectionEntry,
  capabilitySets: CapabilitySets,
  kinds: readonly CapabilityKind[],
): CapabilityItem[] {
  return projectionLeafRefs(entry, capabilitySets).flatMap((capability) => {
    if (!kinds.includes(capability.kind)) return []
    const origin: CapabilityOrigin =
      capability.source === "package"
        ? "package"
        : capability.source === "platform" && capability.owner_ref === "tool-registry"
          ? "built_in"
          : "default"
    const mcpKind = capability.kind.startsWith("mcp_")
      ? (capability.kind.slice("mcp_".length) as McpCapabilityKind)
      : undefined
    return [{ ref: capability.local_ref, origin, ...(mcpKind ? { mcpKind } : {}) }]
  })
}

export function skillCapabilityItems(entry: ProjectionEntry, capabilitySets: CapabilitySets): CapabilityItem[] {
  return capabilityItems(entry, capabilitySets, ["skill"])
}

export function toolCapabilityItems(entry: ProjectionEntry, capabilitySets: CapabilitySets): CapabilityItem[] {
  return capabilityItems(entry, capabilitySets, ["tool"])
}

export function mcpCapabilityItems(entry: ProjectionEntry, capabilitySets: CapabilitySets): CapabilityItem[] {
  return capabilityItems(entry, capabilitySets, ["mcp_server", "mcp_tool", "mcp_prompt", "mcp_resource"])
}

function capabilityOriginLabel(origin: CapabilityOrigin): string {
  if (origin === "built_in") return t("expert_squad.origin_built_in")
  if (origin === "default") return t("expert_squad.origin_default")
  return t("expert_squad.origin_package")
}

function mcpCapabilityKindLabel(kind: McpCapabilityKind | undefined): string {
  if (kind === "server") return t("expert_squad.mcp_server")
  if (kind === "tool") return t("expert_squad.mcp_tool")
  if (kind === "prompt") return t("expert_squad.mcp_prompt")
  if (kind === "resource") return t("expert_squad.mcp_resource")
  return ""
}

export function AgentCapabilityGroup(props: {
  kind: "tools" | "skills" | "mcp"
  title: string
  icon: IconName
  items: CapabilityItem[]
}) {
  return (
    <section
      class="expert-squad-capability-group"
      data-capability={props.kind}
      data-empty={props.items.length === 0 ? "true" : undefined}
    >
      <header class="expert-squad-capability-head">
        <span class="expert-squad-capability-icon" aria-hidden="true">
          <Icon name={props.icon} size="medium" />
        </span>
        <h3>{props.title}</h3>
        <span class="expert-squad-capability-count">{formatNumber(props.items.length)}</span>
      </header>
      <div class="expert-squad-capability-list">
        <Show
          when={props.items.length > 0}
          fallback={<span class="expert-squad-capability-empty">{t("expert_squad.access_none")}</span>}
        >
          <For each={props.items}>
            {(item) => (
              <div class="expert-squad-capability-item" data-origin={item.origin}>
                <code>{item.ref}</code>
                <span class="expert-squad-capability-item-meta">
                  {capabilityOriginLabel(item.origin)}
                  <Show when={item.mcpKind}> · {mcpCapabilityKindLabel(item.mcpKind)}</Show>
                </span>
              </div>
            )}
          </For>
        </Show>
      </div>
    </section>
  )
}

export function projectionRows(entry: ProjectionEntry) {
  return [["capability_refs", entry.capability_refs]] as const
}
