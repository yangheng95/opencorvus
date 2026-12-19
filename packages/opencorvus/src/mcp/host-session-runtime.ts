import type { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { MCP } from "."
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import { capabilityRef, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"

type HostSessionRuntimeKind = `mcp:${string}`

const connectionOwners = createInstanceState(
  () => new Map<string, { owner: MCP.ScopedConnectionOwner; generation: string }>(),
  async (owners) => {
    const results = await Promise.allSettled([...owners.values()].map(({ owner }) => owner.close()))
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, "Host Session MCP cleanup failed")
  },
  "host-session-runtime-mcp",
)
const catalogToolIDs = new WeakMap<MCP.ScopedConnectionOwner, readonly string[]>()
const catalogBindings = new WeakMap<MCP.ScopedConnectionOwner, Readonly<Record<string, MCP.CatalogToolBinding>>>()
const catalogPromptBindings = new WeakMap<
  MCP.ScopedConnectionOwner,
  Readonly<Record<string, MCP.CatalogMetadataBinding>>
>()
const catalogResourceBindings = new WeakMap<
  MCP.ScopedConnectionOwner,
  Readonly<Record<string, MCP.CatalogMetadataBinding>>
>()

function ownerKey(kind: HostSessionRuntimeKind, sessionID: string): string {
  return `${kind}:${sessionID}`
}

function projectServerOwnerID(sessionID: string, serverName: string): string {
  const prefix = `session:${sessionID}`
  if (serverName === serverName.trimEnd()) return `${prefix}:mcp:${serverName}`
  // Owner IDs are normalized. Reserve a separate segment for names with trailing whitespace.
  return `${prefix}:mcp-exact:${encodeURIComponent(serverName)}`
}

async function settleOwners(sessionID: string, kinds: readonly HostSessionRuntimeKind[]): Promise<void> {
  const owners = connectionOwners()
  const results = await Promise.allSettled(
    kinds.flatMap((kind) => {
      const key = ownerKey(kind, sessionID)
      const owner = owners.get(key)?.owner
      if (!owner) return []
      owners.delete(key)
      return [owner.close()]
    }),
  )
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, "Host Session MCP disconnect failed")
}

export namespace HostSessionMcpRuntime {
  export class CatalogPreparationError extends Error {
    override readonly name = "HostSessionMcpCatalogPreparationError"

    constructor(
      public readonly serverID: string,
      public readonly code: "inventory_inspection_failed",
      options?: ErrorOptions,
    ) {
      super(`Host Session MCP Catalog could not inspect ${serverID}.`, options)
    }
  }

  export function catalogOwnerRef(ownerID: string): string {
    return `host-session-mcp:${ownerID}`
  }

  export function catalogSnapshots(sessionID: string): readonly {
    owner_revision: string
    owner: MCP.ScopedCatalogSnapshot
    tool_ids: readonly string[]
    tool_bindings: Readonly<Record<string, MCP.CatalogToolBinding>>
    prompt_bindings: Readonly<Record<string, MCP.CatalogMetadataBinding>>
    resource_bindings: Readonly<Record<string, MCP.CatalogMetadataBinding>>
  }[] {
    const owners = connectionOwners()
    return Object.freeze(
      [...owners.entries()].flatMap(([key, { owner }]) => {
        if (!key.endsWith(`:${sessionID}`)) return []
        const snapshot = owner.catalogSnapshot()
        const toolIDs = catalogToolIDs.get(owner) ?? Object.freeze([])
        const toolBindings = catalogBindings.get(owner) ?? Object.freeze({})
        const promptBindings = catalogPromptBindings.get(owner) ?? Object.freeze({})
        const resourceBindings = catalogResourceBindings.get(owner) ?? Object.freeze({})
        return [
          Object.freeze({
            owner_revision: canonicalDigestSource("host-session-mcp-catalog-v2", {
              scoped_owner_revision: snapshot.owner_revision,
              tool_ids: toolIDs,
              tool_bindings: toolBindings,
              prompt_bindings: promptBindings,
              resource_bindings: resourceBindings,
            }).sha256,
            owner: snapshot,
            tool_ids: toolIDs,
            tool_bindings: toolBindings,
            prompt_bindings: promptBindings,
            resource_bindings: resourceBindings,
          }),
        ]
      }),
    )
  }

  export function catalogToolRefs(sessionID: string): readonly CapabilityRef[] {
    return Object.freeze(
      catalogSnapshots(sessionID).flatMap((snapshot) =>
        snapshot.tool_ids.map((toolID) =>
          capabilityRef({
            kind: "mcp_tool",
            source: "project",
            owner_ref: catalogOwnerRef(snapshot.owner.owner_id),
            local_ref: toolID,
          }),
        ),
      ),
    )
  }

  async function runtimeScope(input: {
    prepare?: boolean
    config: Config.Info
    sessionID: string
    serverName: string
  }): Promise<{
    owner: MCP.ScopedConnectionOwner
    scope: Parameters<typeof MCP.inspectScopedCapabilitySnapshot>[0]
  } | undefined> {
    const configured = input.config.mcp?.[input.serverName]
    if (!configured || !("type" in configured) || configured.enabled === false) return
    const owners = connectionOwners()
    const key = ownerKey(`mcp:${input.serverName}`, input.sessionID)
    const scope = {
      key: input.serverName,
      credentialAuthority: { kind: "project", serverID: input.serverName },
      mcp: configured,
      cwd: Instance.directory,
      processAuthority: MCP.hostProcessAuthority(Instance.directory),
      globalTimeout: input.config.experimental?.mcp_timeout,
      connectionIdentity: projectServerOwnerID(input.sessionID, input.serverName),
    } satisfies MCP.ScopedConnectionInput
    const generation = MCP.scopedConnectionGeneration(scope)
    const current = owners.get(key)
    let owner = current?.owner
    if (!owner || current?.generation !== generation) {
      if (!input.prepare) throw new MCP.CatalogBindingStaleError([`mcp.${input.serverName}.generation`])
      owner = MCP.createScopedConnectionOwner(scope.connectionIdentity)
      // Drop the old inventory and revoke its tools before waiting for active calls to drain.
      owners.set(key, { owner, generation })
      await current?.owner.close()
      if (owners.get(key)?.owner !== owner) throw new MCP.CatalogBindingStaleError([`mcp.${input.serverName}.generation`])
    }
    return { owner, scope: { ...scope, connectionOwner: owner } }
  }

  async function prepareCatalogSelection(
    config: Config.Info,
    sessionID: string,
    selectedServerRefs: readonly string[],
    settleUnselected: boolean,
  ): Promise<void> {
    const selected = [...new Set(selectedServerRefs)].sort(compareCanonicalStrings)
    const desiredKinds = new Set<HostSessionRuntimeKind>(
      selected.flatMap((serverName) => {
        const configured = config.mcp?.[serverName]
        if (!configured || !("type" in configured) || configured.enabled === false) return []
        return [`mcp:${serverName}` as const]
      }),
    )
    const sessionSuffix = `:${sessionID}`
    const staleKinds = [...connectionOwners().keys()]
      .filter((key) => key.endsWith(sessionSuffix))
      .map((key) => key.slice(0, -sessionSuffix.length) as HostSessionRuntimeKind)
      .filter((kind) => !desiredKinds.has(kind) && (settleUnselected || selected.includes(kind.slice("mcp:".length))))
    if (staleKinds.length > 0) await settleOwners(sessionID, staleKinds)
    const runtimeNames = new Map<string, string>()
    for (const serverName of selected) {
      const runtime = await runtimeScope({ config, sessionID, serverName, prepare: true })
      if (!runtime) continue
      let snapshot: MCP.ScopedCapabilitySnapshot
      try {
        snapshot = await MCP.inspectScopedCapabilitySnapshot(runtime.scope)
      } catch (error) {
        catalogToolIDs.set(runtime.owner, Object.freeze([]))
        catalogBindings.set(runtime.owner, Object.freeze({}))
        catalogPromptBindings.set(runtime.owner, Object.freeze({}))
        catalogResourceBindings.set(runtime.owner, Object.freeze({}))
        const status = runtime.owner
          .catalogSnapshot()
          .entries.find((entry) => entry.server_id === serverName)?.status
        if (
          status?.status === "failed" ||
          status?.status === "needs_auth" ||
          status?.status === "needs_client_registration" ||
          status?.status === "disabled"
        ) {
          continue
        }
        throw new CatalogPreparationError(serverName, "inventory_inspection_failed", { cause: error })
      }
      if (connectionOwners().get(ownerKey(`mcp:${serverName}`, sessionID))?.owner !== runtime.owner) {
        throw new MCP.CatalogBindingStaleError([`mcp.${serverName}.generation`])
      }
      const bindings = MCP.catalogToolBindings(serverName, runtime.scope.mcp, snapshot)
      for (const binding of bindings) {
        const previous = runtimeNames.get(binding.runtime_name)
        if (previous && previous !== `${binding.server_id}:${binding.tool_name}`) {
          throw new MCP.McpRuntimeNameCollisionError(
            `host-session:${sessionID}`,
            binding.runtime_name,
            Object.freeze([previous, `${binding.server_id}:${binding.tool_name}`].sort(compareCanonicalStrings)),
          )
        }
        runtimeNames.set(binding.runtime_name, `${binding.server_id}:${binding.tool_name}`)
      }
      const record = Object.freeze(Object.fromEntries(bindings.map((binding) => [binding.runtime_name, binding])))
      const promptRecord = Object.freeze(
        Object.fromEntries(
          MCP.catalogPromptBindings(serverName, snapshot).map((binding) => [binding.runtime_name, binding]),
        ),
      )
      const resourceRecord = Object.freeze(
        Object.fromEntries(
          MCP.catalogResourceBindings(serverName, snapshot).map((binding) => [binding.runtime_name, binding]),
        ),
      )
      catalogBindings.set(runtime.owner, record)
      catalogToolIDs.set(runtime.owner, Object.freeze(Object.keys(record).sort(compareCanonicalStrings)))
      catalogPromptBindings.set(runtime.owner, promptRecord)
      catalogResourceBindings.set(runtime.owner, resourceRecord)
    }
  }

  /** Reconcile the complete selected Host Session inventory without constructing Provider Tools. */
  export async function prepareCatalog(
    config: Config.Info,
    sessionID: string,
    selectedServerRefs: readonly string[],
  ): Promise<void> {
    await prepareCatalogSelection(config, sessionID, selectedServerRefs, true)
  }

  /** Rebuild only exact occurrence parents while retaining other searchable or active owners. */
  export async function ensureCatalog(
    config: Config.Info,
    sessionID: string,
    selectedServerRefs: readonly string[],
  ): Promise<void> {
    await prepareCatalogSelection(config, sessionID, selectedServerRefs, false)
  }

  export async function exactTool(
    config: Config.Info,
    sessionID: string,
    runtimeName: string,
    expectedOwnerRevision?: string,
  ) {
    const snapshots = catalogSnapshots(sessionID)
    const matches = snapshots.flatMap((snapshot) => {
      const binding = snapshot.tool_bindings[runtimeName]
      return binding ? [{ binding, snapshot }] : []
    })
    if (matches.length !== 1) {
      throw new Error(`Host Session MCP Catalog publishes ${matches.length} bindings for ${runtimeName}.`)
    }
    const { binding, snapshot: boundSnapshot } = matches[0]!
    const ownerRef = catalogOwnerRef(boundSnapshot.owner.owner_id)
    if (expectedOwnerRevision !== undefined && boundSnapshot.owner_revision !== expectedOwnerRevision) {
      throw new MCP.CatalogBindingStaleError([`owner_revision_vector.${ownerRef}`])
    }
    const runtime = await runtimeScope({ config, sessionID, serverName: binding.server_id })
    if (!runtime) throw new MCP.CatalogBindingStaleError([`tool_binding.${runtimeName}.server_enabled`])
    const tool = await MCP.exactScopedCatalogTool({ ...runtime.scope, binding })
    if (expectedOwnerRevision !== undefined) {
      const afterSnapshot = catalogSnapshots(sessionID).find(
        (candidate) => catalogOwnerRef(candidate.owner.owner_id) === ownerRef,
      )
      if (afterSnapshot?.owner_revision !== expectedOwnerRevision) {
        throw new MCP.CatalogBindingStaleError([`owner_revision_vector.${ownerRef}`])
      }
    }
    const authority = MCP.toolAuthorityBinding(tool)
    if (
      !authority ||
      authority.configDigest !== binding.config_digest ||
      authority.toolDigest !== binding.tool_digest
    ) {
      throw new MCP.CatalogBindingStaleError([`tool_binding.${runtimeName}.definition`])
    }
    const scopedAssertion = MCP.exactToolAssertion(tool)
    MCP.bindExactToolAssertion(tool, async () => {
      await scopedAssertion?.()
      if (expectedOwnerRevision !== undefined) {
        const current = catalogSnapshots(sessionID).find(
          (candidate) => catalogOwnerRef(candidate.owner.owner_id) === ownerRef,
        )
        if (current?.owner_revision !== expectedOwnerRevision) {
          throw new MCP.CatalogBindingStaleError([`owner_revision_vector.${ownerRef}`])
        }
      }
    })
    return tool
  }

  export async function dispose(sessionID: string): Promise<void> {
    const ownedKinds = [...connectionOwners().keys()]
      .filter((key) => key.endsWith(`:${sessionID}`))
      .map((key) => key.slice(0, -(`:${sessionID}`).length) as HostSessionRuntimeKind)
    await settleOwners(sessionID, ownedKinds)
  }

}
