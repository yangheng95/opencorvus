import "./assembly"
import { exactConnectedRuntime, projectCatalogBinding, verifyProjectConnection, withRuntimeControl } from "./project-connections"
import { AsyncLocalStorage } from "node:async_hooks"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import {
  type ScopedConnectionInput,
  type ScopedConnectionOwner,
  type ScopedCatalogSnapshot,
  type CatalogToolBinding,
  type CatalogMetadataBinding,
  CatalogBindingStaleError,
  HostSessionMcpCatalogPreparationError,
  effectiveTimeout,
  hostProcessAuthority,
  mcpRequestOptions,
} from "./contracts"
import { projectMcpRuntimeNames, scopedConnectionGeneration } from "./identity"
import { catalogToolBindings, catalogPromptBindings, catalogResourceBindings } from "./catalog-bindings"
import { bindExactToolAssertion, exactToolAssertion, toolAuthorityBinding } from "./tool-binding"
import { createScopedConnectionOwner, withScopedClient } from "./scoped-connections"
import { inspectScopedCapabilitySnapshot, exactScopedCatalogTool } from "./scoped-tools"
import {
  hostSessionConnectionOwners as connectionOwners,
  isManuallyDisconnected,
  owningProjectDirectory,
  owningProjectState,
  retireSessionConnections,
  sessionMayOwnConnections,
  type HostSessionRuntimeKind,
  type SessionConnection,
} from "./instance-state"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import { capabilityRef, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"

const log = Log.create({ service: "host-session-mcp" })
const replacements = createInstanceState(
  () => new Map<string, Promise<unknown>>(), undefined, "host-session-mcp-replacements",
)
const preparing = new AsyncLocalStorage<{
  owners: Map<string, SessionConnection>
  sessionID: string
  staged: Map<string, SessionConnection>
}>()

function bindingRecord<T extends { readonly runtime_name: string }>(
  bindings: readonly T[],
): Readonly<Record<string, T>> {
  return Object.freeze(Object.fromEntries(bindings.map((binding) => [binding.runtime_name, binding])))
}

function ownerKey(kind: HostSessionRuntimeKind, sessionID: string): string {
  return `${kind}:${sessionID}`
}

function projectServerOwnerID(sessionID: string, serverName: string): string {
  const prefix = `session:${sessionID}`
  if (serverName === serverName.trimEnd()) return `${prefix}:mcp:${serverName}`
  // Owner IDs are normalized. Reserve a separate segment for names with trailing whitespace.
  return `${prefix}:mcp-exact:${encodeURIComponent(serverName)}`
}

export namespace HostSessionMcpRuntime {
  function attachments(sessionID: string) {
    return [...connectionOwners()].filter(([, entry]) => entry.attachment && entry.sessionID === sessionID)
  }

  export function attachedServerNames(sessionID: string) {
    return attachments(sessionID).map(([, entry]) => entry.attachment!.key)
  }

  export function attachedServerGrants(sessionID: string): readonly CapabilityRef[] {
    return Object.freeze(
      attachments(sessionID)
        .map(([, entry]) =>
          capabilityRef({
            kind: "mcp_server",
            source: "project",
            owner_ref: catalogOwnerRef(entry.owner.catalogSnapshot().owner_id),
            local_ref: entry.attachment!.key,
          }),
        )
        .sort((left, right) => compareCanonicalStrings(left.local_ref, right.local_ref)),
    )
  }

  /** Only the initializing command catalog sees the staged inventory. Publish
   * the complete set and logical ACP state in one synchronous commit. */
  export async function attachSessionServers(
    sessionID: string,
    servers: Record<string, Config.Mcp>,
    signal: AbortSignal,
    initialize?: () => Promise<(detach: () => Promise<void>) => void>,
  ) {
    return withKeyedLock(replacements(), sessionID, async () => {
      const owners = connectionOwners()
      const generation = crypto.randomUUID()
      const staged = new Map<string, SessionConnection>()
      let commit: ((detach: () => Promise<void>) => void) | undefined
      const detach = async () => {
        const results = await Promise.allSettled([...staged].map(async ([key, entry]) => {
          if (owners.get(key) === entry) owners.delete(key)
          await entry.owner.close()
        }))
        const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
        if (errors.length) throw new AggregateError(errors, "ACP session MCP release failed")
      }
      try {
        for (const [name, mcp] of Object.entries(servers)) {
          signal.throwIfAborted()
          const key = ownerKey(`mcp:${name}`, sessionID)
          const connectionIdentity = "acp:" + generation + ":" + projectServerOwnerID(sessionID, name)
          const owner = createScopedConnectionOwner(connectionIdentity)
          const scope: ScopedConnectionInput = {
            key: name, mcp, cwd: Instance.directory, connectionIdentity, connectionOwner: owner,
            credentialAuthority: { kind: "independent" }, processAuthority: hostProcessAuthority(Instance.directory),
          }
          staged.set(key, {
            owner, sessionID, projectID: Instance.project.id, generation: scopedConnectionGeneration(scope), attachment: scope,
          })
          await inspectScopedCapabilitySnapshot({ ...scope, signal })
        }
        signal.throwIfAborted()
        if (initialize) commit = await preparing.run({ owners, sessionID, staged }, initialize)
        signal.throwIfAborted()
        if (connectionOwners() !== owners) throw new CatalogBindingStaleError([sessionID])
      } catch (error) {
        try {
          await detach()
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], "ACP session MCP attachment failed")
        }
        throw error
      }
      const prior = new Map(attachments(sessionID))
      for (const key of staged.keys()) {
        const old = owners.get(key)
        if (old) prior.set(key, old)
      }
      for (const key of prior.keys()) owners.delete(key)
      for (const [key, entry] of staged) owners.set(key, entry)
      try {
        commit?.(detach)
      } catch (error) {
        for (const [key, entry] of prior) owners.set(key, entry)
        await detach()
        throw error
      }

      const closed = await Promise.allSettled([...prior.values()].map(entry => entry.owner.close()))
      for (const result of closed) {
        if (result.status === "rejected") log.error("Previous session MCP release failed", { sessionID, error: result.reason })
      }
      return detach
    }, undefined, signal)
  }

  export function attachedPrompts(sessionID: string) {
    const candidate = preparing.getStore()
    const inventory = candidate?.sessionID === sessionID && candidate.owners === connectionOwners()
      ? [...candidate.staged] : attachments(sessionID)
    const capabilities = inventory.flatMap(([key, entry]) => {
      const scope = entry.attachment!
      return entry.owner.catalogSnapshot().entries.flatMap(server =>
        server.inventory.prompt_definitions.map(prompt => ({
          serverID: scope.key,
          capabilityName: prompt.name,
          value: {
            ...prompt,
            read(args: Record<string, string>) {
              if (connectionOwners().get(key) !== entry) throw new CatalogBindingStaleError([key])
              return withScopedClient(scope, async (client, timeout, connection) => {
                if (connection.capabilitySnapshot !== server.inventory) throw new CatalogBindingStaleError([key])
                return client.getPrompt({ name: prompt.name, arguments: args }, mcpRequestOptions(timeout))
              }, { skipToolListVerification: true })
            },
          },
        })),
      )
    })
    return Object.fromEntries(projectMcpRuntimeNames({ ownerRef: "acp:" + sessionID, separator: ":", capabilities })
      .map(({ runtimeName, value }) => [runtimeName, value]))
  }

  export const CatalogPreparationError = HostSessionMcpCatalogPreparationError
  export type CatalogPreparationError = HostSessionMcpCatalogPreparationError

  export function catalogOwnerRef(ownerID: string): string {
    return `host-session-mcp:${ownerID}`
  }

  export function catalogSnapshots(sessionID: string): readonly {
    owner_revision: string
    owner: ScopedCatalogSnapshot
    tool_ids: readonly string[]
    tool_bindings: Readonly<Record<string, CatalogToolBinding>>
    prompt_bindings: Readonly<Record<string, CatalogMetadataBinding>>
    resource_bindings: Readonly<Record<string, CatalogMetadataBinding>>
  }[] {
    const owners = connectionOwners()
    return Object.freeze(
      [...owners.values()].flatMap(({ owner, sessionID: ownerSessionID }) => {
        if (ownerSessionID !== sessionID) return []
        const snapshot = owner.catalogSnapshot()
        const active = snapshot.entries.filter((entry) => entry.status.status === "connected")
        const bindings = active.flatMap((entry) =>
          catalogToolBindings(entry.server_id, entry.config_digest, entry.inventory),
        )
        const toolBindings = bindingRecord(bindings)
        const toolIDs = Object.freeze(Object.keys(toolBindings).sort(compareCanonicalStrings))
        const promptBindings = bindingRecord(
          active.flatMap((entry) => catalogPromptBindings(entry.server_id, entry.inventory)),
        )
        const resourceBindings = bindingRecord(
          active.flatMap((entry) => catalogResourceBindings(entry.server_id, entry.inventory)),
        )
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
    binding?: ReturnType<typeof projectCatalogBinding>
    ownerDirectory?: string
    config: Config.Info
    sessionID: string
    serverName: string
  }): Promise<
    | {
        owner: ScopedConnectionOwner
        assertCurrent?: () => void
        scope: Parameters<typeof inspectScopedCapabilitySnapshot>[0]
      }
    | undefined
  > {
    const key = ownerKey(`mcp:${input.serverName}`, input.sessionID)
    const attached = connectionOwners().get(key)
    if (attached?.attachment) return { owner: attached.owner, scope: attached.attachment }
    const configured = input.config.mcp?.[input.serverName]
    if (!configured || !("type" in configured) || configured.enabled === false) return
    const ownerDirectory = owningProjectDirectory(input.ownerDirectory ?? attached?.ownerDirectory)
    const project = await owningProjectState(ownerDirectory)
    const binding = input.binding ?? projectCatalogBinding(project, input.serverName, configured, project.projectID)
    return withRuntimeControl(project, input.serverName, async () => {
      binding.assertCurrent()
      if (isManuallyDisconnected(project, input.serverName)) return
      const owners = connectionOwners()
      const scope = {
        key: input.serverName,
        credentialAuthority: { kind: "project", serverID: input.serverName },
        mcp: configured,
        cwd: Instance.directory,
        processAuthority: hostProcessAuthority(Instance.directory),
        globalTimeout: input.config.experimental?.mcp_timeout,
        connectionIdentity: projectServerOwnerID(input.sessionID, input.serverName),
      } satisfies ScopedConnectionInput
      const generation = JSON.stringify([binding.generation, scopedConnectionGeneration(scope)])
      const current = owners.get(key)
      if (current?.attachment) return { owner: current.owner, scope: current.attachment }
      let owner = current?.owner
      const assertCurrent = () => {
        binding.assertCurrent()
        if (
          owners.get(key)?.owner !== owner ||
          isManuallyDisconnected(project, input.serverName) ||
          !sessionMayOwnConnections(project.projectID, input.sessionID)
        )
          throw new CatalogBindingStaleError([`mcp.${input.serverName}.generation`])
      }
      assertCurrent()
      if (!owner || current?.generation !== generation) {
        if (!input.prepare) throw new CatalogBindingStaleError([`mcp.${input.serverName}.generation`])
        owner = createScopedConnectionOwner(scope.connectionIdentity, undefined, { identity: binding.identity, assertCurrent })
        // Drop the old inventory and revoke its tools before waiting for active calls to drain.
        owners.set(key, {
          owner,
          generation,
          sessionID: input.sessionID,
          serverName: input.serverName,
          projectID: project.projectID,
          ownerDirectory,
        })
        await current?.owner.close()
        assertCurrent()
      }
      return { owner, assertCurrent, scope: { ...scope, connectionOwner: owner } }
    })
  }

  async function prepareCatalogSelection(
    config: Config.Info,
    sessionID: string,
    selectedServerRefs: readonly string[],
    settleUnselected: boolean,
    explicitOwnerDirectory?: string,
  ): Promise<void> {
    const selected = [...new Set(selectedServerRefs)].sort(compareCanonicalStrings)
    const ownerDirectory = owningProjectDirectory(explicitOwnerDirectory)
    const project = await owningProjectState(ownerDirectory)
    const bindings = new Map<string, ReturnType<typeof projectCatalogBinding>>()
    const effectiveConfigs = new Map<string, Config.Info>()
    const desiredServers = new Set<string>()
    let liveConfigCache: Config.Info | undefined
    const getLiveConfig = async () => {
      liveConfigCache ??= await Instance.provide({ directory: ownerDirectory, fn: () => Config.get() })
      return liveConfigCache
    }
    for (const serverName of selected) {
      const configured = config.mcp?.[serverName]
      if (!configured || !("type" in configured) || configured.enabled === false) continue
      if (connectionOwners().get(ownerKey(`mcp:${serverName}`, sessionID))?.attachment) continue
      try {
        bindings.set(serverName, projectCatalogBinding(project, serverName, configured, project.projectID))
        effectiveConfigs.set(serverName, config)
      } catch (error) {
        if (!(error instanceof CatalogBindingStaleError) || !sessionMayOwnConnections(project.projectID, sessionID)) {
          throw error
        }
        const liveConfig = await getLiveConfig()
        const liveConfigured = liveConfig.mcp?.[serverName]
        if (!liveConfigured || !("type" in liveConfigured) || liveConfigured.enabled === false) continue
        bindings.set(serverName, projectCatalogBinding(project, serverName, liveConfigured, project.projectID))
        effectiveConfigs.set(serverName, liveConfig)
      }
      if (isManuallyDisconnected(project, serverName)) continue
      desiredServers.add(serverName)
    }
    const owners = connectionOwners()
    const stale = [...owners].filter(([, entry]) =>
      entry.sessionID === sessionID && entry.projectID === project.projectID && entry.serverName !== undefined &&
      !desiredServers.has(entry.serverName) && (settleUnselected || selected.includes(entry.serverName)))
    if (stale.length) await retireSessionConnections(owners, stale)
    const prepareOne = async (
      cfg: Config.Info,
      serverName: string,
      binding: ReturnType<typeof projectCatalogBinding> | undefined,
    ) => {
      const runtime = await runtimeScope({
        config: cfg,
        sessionID,
        serverName,
        binding,
        ownerDirectory,
        prepare: true,
      })
      if (!runtime) return
      const configured = cfg.mcp?.[serverName]
      const observed = runtime.assertCurrent && configured && "type" in configured && configured.type === "remote"
        ? exactConnectedRuntime(project, serverName, configured)
        : undefined
      try {
        await inspectScopedCapabilitySnapshot(runtime.scope)
      } catch (error) {
        runtime.assertCurrent?.()
        const status = runtime.owner.catalogSnapshot().entries.find((entry) => entry.server_id === serverName)?.status
        // The session and project use separate transports. Only retire the project
        // inventory if its own connection is still current and also unreachable.
        const assertCurrent = runtime.assertCurrent
        if (status?.status === "failed" && observed && assertCurrent) {
          await withRuntimeControl(project, serverName, async () => {
            assertCurrent()
            if (exactConnectedRuntime(project, serverName, configured)?.connection !== observed.connection) return
            await verifyProjectConnection(
              project,
              serverName,
              observed.connection,
              effectiveTimeout(observed.mcp, cfg.experimental?.mcp_timeout),
              assertCurrent,
            )
            assertCurrent()
          })
        }
        if (
          status?.status === "failed" ||
          status?.status === "needs_auth" ||
          status?.status === "needs_client_registration" ||
          status?.status === "disabled"
        ) {
          return
        }
        throw new CatalogPreparationError(serverName, "inventory_inspection_failed", { cause: error })
      }
      runtime.assertCurrent?.()
      if (connectionOwners().get(ownerKey(`mcp:${serverName}`, sessionID))?.owner !== runtime.owner) {
        throw new CatalogBindingStaleError([`mcp.${serverName}.generation`])
      }
    }
    for (const serverName of selected) {
      const hasAttachment = Boolean(connectionOwners().get(ownerKey(`mcp:${serverName}`, sessionID))?.attachment)
      if (!hasAttachment && !bindings.has(serverName)) continue
      try {
        await prepareOne(effectiveConfigs.get(serverName) ?? config, serverName, bindings.get(serverName))
      } catch (error) {
        if (!(error instanceof CatalogBindingStaleError) || !sessionMayOwnConnections(project.projectID, sessionID)) {
          throw error
        }
        // A concurrent MCP deletion or edit invalidated the pre-turn binding
        // before model execution started. Resolve the live project catalog once:
        // retire removed/disabled servers cleanly, or rebind once against the
        // updated definition instead of stranding the accepted user turn.
        const liveConfig = await Instance.provide({ directory: ownerDirectory, fn: () => Config.get() })
        const liveConfigured = liveConfig.mcp?.[serverName]
        if (!liveConfigured || !("type" in liveConfigured) || liveConfigured.enabled === false) {
          const currentOwners = connectionOwners()
          const key = ownerKey(`mcp:${serverName}`, sessionID)
          const staleEntry = currentOwners.get(key)
          if (staleEntry && !staleEntry.attachment) {
            await retireSessionConnections(currentOwners, [[key, staleEntry]])
          }
          continue
        }
        if (isManuallyDisconnected(project, serverName)) continue
        const refreshedBinding = projectCatalogBinding(project, serverName, liveConfigured, project.projectID)
        await prepareOne(liveConfig, serverName, refreshedBinding)
      }
    }
    projectMcpRuntimeNames({
      ownerRef: `host-session:${sessionID}`,
      separator: "_",
      capabilities: catalogSnapshots(sessionID).flatMap(catalog =>
        Object.values(catalog.tool_bindings).map(binding => ({
          serverID: binding.server_id, capabilityName: binding.tool_name, value: binding,
        }))),
    })
  }

  /** Reconcile the complete selected Host Session inventory without constructing Provider Tools. */
  export async function prepareCatalog(
    config: Config.Info,
    sessionID: string,
    selectedServerRefs: readonly string[],
    ownerDirectory?: string,
  ): Promise<void> {
    await prepareCatalogSelection(config, sessionID, selectedServerRefs, true, ownerDirectory)
  }

  /** Rebuild only exact occurrence parents while retaining other searchable or active owners. */
  export async function ensureCatalog(
    config: Config.Info,
    sessionID: string,
    selectedServerRefs: readonly string[],
    ownerDirectory?: string,
  ): Promise<void> {
    await prepareCatalogSelection(config, sessionID, selectedServerRefs, false, ownerDirectory)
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
      throw new CatalogBindingStaleError([`owner_revision_vector.${ownerRef}`])
    }
    const runtime = await runtimeScope({ config, sessionID, serverName: binding.server_id })
    if (!runtime) throw new CatalogBindingStaleError([`tool_binding.${runtimeName}.server_enabled`])
    const tool = await exactScopedCatalogTool({ ...runtime.scope, binding })
    runtime.assertCurrent?.()
    if (expectedOwnerRevision !== undefined) {
      const afterSnapshot = catalogSnapshots(sessionID).find(
        (candidate) => catalogOwnerRef(candidate.owner.owner_id) === ownerRef,
      )
      if (afterSnapshot?.owner_revision !== expectedOwnerRevision) {
        throw new CatalogBindingStaleError([`owner_revision_vector.${ownerRef}`])
      }
    }
    const authority = toolAuthorityBinding(tool)
    if (
      !authority ||
      authority.configDigest !== binding.config_digest ||
      authority.toolDigest !== binding.tool_digest
    ) {
      throw new CatalogBindingStaleError([`tool_binding.${runtimeName}.definition`])
    }
    const scopedAssertion = exactToolAssertion(tool)
    bindExactToolAssertion(tool, async () => {
      await scopedAssertion?.()
      runtime.assertCurrent?.()
      if (expectedOwnerRevision !== undefined) {
        const current = catalogSnapshots(sessionID).find(
          (candidate) => catalogOwnerRef(candidate.owner.owner_id) === ownerRef,
        )
        if (current?.owner_revision !== expectedOwnerRevision) {
          throw new CatalogBindingStaleError([`owner_revision_vector.${ownerRef}`])
        }
      }
    })
    return tool
  }

  export async function dispose(sessionID: string): Promise<void> {
    return withKeyedLock(replacements(), sessionID, async () => {
      const owners = connectionOwners()
      await retireSessionConnections(owners, [...owners].filter(([, entry]) =>
        entry.sessionID === sessionID && entry.projectID === Instance.project.id))
    })
  }
}
