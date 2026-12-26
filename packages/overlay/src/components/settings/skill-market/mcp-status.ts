import { createSignal, onCleanup } from "solid-js"
import type { McpProjectStatusResponse } from "@opencorvus-ai/sdk"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { loadProjectMcpStatus } from "../../../services/extensions"
import { loadMcpDiscoveredTools, type McpDiscoveredTool } from "../../../services/mcp"
import type { McpReadScope, McpStatusRead } from "./model"
import type { ResourceScope } from "./scope"

type Discovery =
  | { status: "ready"; tools: Record<string, McpDiscoveredTool[]> }
  | { status: "failed"; error: unknown }

type StatusSnapshot = McpStatusRead & (
  | { status: "ready"; servers: McpProjectStatusResponse; discovery: Discovery }
  | { status: "failed"; error: unknown }
)

export function createMcpStatus(scope: Pick<ResourceScope, "mcpPanelActive" | "sourceMatchesDirectory" | "currentDirectory" | "refs">) {
  const { mcpPanelActive, sourceMatchesDirectory, currentDirectory, refs } = scope
  const [snapshot, setSnapshot] = createSignal<StatusSnapshot>()
  const [expandedMcpToolServers, setExpandedMcpToolServers] = createSignal<ReadonlySet<string>>(new Set())
  // Each read owns a distinct object, including repeated reads of the same directory.
  let request: McpReadScope | undefined
  let disposed = false
  onCleanup(() => {
    disposed = true
    request = undefined
  })

  function retireMcpStatus() {
    request = undefined
    setSnapshot(undefined)
    setExpandedMcpToolServers(new Set<string>())
  }

  function ownsMcpScope(owner: McpReadScope): boolean {
    return !disposed && mcpPanelActive() && isApiAuthorityCurrent(owner.authority) && sourceMatchesDirectory(owner.directory)
  }

  function currentSnapshot() {
    const read = snapshot()
    return read && ownsMcpScope(read) ? read : undefined
  }

  const mcpStatusCurrent = () => currentSnapshot()?.status === "ready"
  function mcpReadFailure() {
    const read = currentSnapshot()
    return read?.status === "failed" ? read : undefined
  }
  function mcpDiscovery() {
    const read = currentSnapshot()
    return read?.status === "ready" ? read.discovery : undefined
  }
  function mcp(): McpProjectStatusResponse {
    const read = currentSnapshot()
    return read?.status === "ready" ? read.servers : {}
  }

  async function refreshMcpStatus(
    options: { directory?: string; authority?: ApiAuthority; background?: boolean } = {},
  ): Promise<McpProjectStatusResponse | undefined> {
    const directory = options.directory ?? currentDirectory()
    const owner = { directory, authority: options.authority ?? captureApiAuthority() }
    if (!directory || !ownsMcpScope(owner)) return
    if (options.background && request && ownsMcpScope(request)) return
    request = owner
    const current = () => request === owner && ownsMcpScope(owner)
    try {
      const [servers, discovery] = await Promise.all([
        // Detach this read before the shared store can reconcile another
        // response into its servers while discovery is still in flight.
        loadProjectMcpStatus({
          ...owner,
          isCurrentDirectory: (candidate) => candidate === directory && current(),
        }).then(servers => structuredClone(servers)),
        loadMcpDiscoveredTools(owner).then(
          (tools): Discovery => ({ status: "ready", tools }),
          (error: unknown): Discovery => ({ status: "failed", error }),
        ),
      ])
      if (!current()) return
      if (mcpReadFailure() && refs.mcpReadFeedback?.contains(document.activeElement) && refs.mcpStatusHeading?.isConnected) {
        refs.mcpStatusHeading.focus({ preventScroll: true })
      }
      setSnapshot({ ...owner, status: "ready", servers, discovery })
      return servers
    } catch (error) {
      if (current()) setSnapshot({ ...owner, status: "failed", error })
    } finally {
      if (request === owner) request = undefined
    }
  }

  function toggleMcpToolsExpanded(name: string) {
    setExpandedMcpToolServers((previous) => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  return {
    ownsMcpScope, mcpStatusCurrent, mcp, mcpReadFailure, mcpDiscovery,
    refreshMcpStatus, retireMcpStatus, expandedMcpToolServers, toggleMcpToolsExpanded,
  }
}
