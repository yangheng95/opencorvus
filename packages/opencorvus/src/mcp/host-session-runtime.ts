import "./assembly"
import { withRuntimeControl, projectCatalogBinding } from "./project-connections"
import { AsyncLocalStorage } from "node:async_hooks"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import type { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import {
  type ScopedConnectionInput,
  type ScopedConnectionOwner,
  type ScopedCatalogSnapshot,
  type CatalogToolBinding,
  type CatalogMetadataBinding,
  CatalogBindingStaleError,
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
  function attachments(sessionID: string) {
    return [...connectionOwners()].filter(([key, entry]) => entry.attachment && key.endsWith(":" + sessionID))
  }

  export function attachedServerNames(sessionID: string) {
    return attachments(sessionID).map(([, entry]) => entry.attachment!.key)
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
          staged.set(key, { owner, generation: scopedConnectionGeneration(scope), attachment: scope })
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
    owner: ScopedCatalogSnapshot
    tool_ids: readonly string[]
    tool_bindings: Readonly<Record<string, CatalogToolBinding>>
    prompt_bindings: Readonly<Record<string, CatalogMetadataBinding>>
    resource_bindings: Readonly<Record<string, CatalogMetadataBinding>>
  }[] {
    const owners = connectionOwners()
    return Object.freeze(
      [...owners.entries()].flatMap(([key, { owner }]) => {
        if (!key.endsWith(`:${sessionID}`)) return []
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
        if (owners.get(key)?.owner !== owner || isManuallyDisconnected(project, input.serverName))
          throw new CatalogBindingStaleError([`mcp.${input.serverName}.generation`])
      }
      if (!owner || current?.generation !== generation) {
        if (!input.prepare) throw new CatalogBindingStaleError([`mcp.${input.serverName}.generation`])
        owner = createScopedConnectionOwner(scope.connectionIdentity, undefined, { identity: binding.identity, assertCurrent })
        // Drop the old inventory and revoke its tools before waiting for active calls to drain.
        owners.set(key, {
          owner,
          generation,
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
    const desiredKinds = new Set<HostSessionRuntimeKind>()
    for (const serverName of selected) {
      const configured = config.mcp?.[serverName]
      if (!configured || !("type" in configured) || configured.enabled === false) continue
      if (connectionOwners().get(ownerKey(`mcp:${serverName}`, sessionID))?.attachment) continue
      bindings.set(serverName, projectCatalogBinding(project, serverName, configured, project.projectID))
      if (isManuallyDisconnected(project, serverName)) continue
      desiredKinds.add(`mcp:${serverName}`)
    }
    const sessionSuffix = `:${sessionID}`
    const staleKinds = [...connectionOwners().keys()]
      .filter(key => !connectionOwners().get(key)?.attachment)
      .filter((key) => key.endsWith(sessionSuffix))
      .map((key) => key.slice(0, -sessionSuffix.length) as HostSessionRuntimeKind)
      .filter((kind) => !desiredKinds.has(kind) && (settleUnselected || selected.includes(kind.slice("mcp:".length))))
    if (staleKinds.length > 0) await settleOwners(sessionID, staleKinds)
    for (const serverName of selected) {
      const runtime = await runtimeScope({
        config,
        sessionID,
        serverName,
        binding: bindings.get(serverName),
        ownerDirectory,
        prepare: true,
      })
      if (!runtime) continue
      try {
        await inspectScopedCapabilitySnapshot(runtime.scope)
      } catch (error) {
        runtime.assertCurrent?.()
        const status = runtime.owner.catalogSnapshot().entries.find((entry) => entry.server_id === serverName)?.status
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
      runtime.assertCurrent?.()
      if (connectionOwners().get(ownerKey(`mcp:${serverName}`, sessionID))?.owner !== runtime.owner) {
        throw new CatalogBindingStaleError([`mcp.${serverName}.generation`])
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
      const ownedKinds = [...connectionOwners().keys()]
        .filter((key) => key.endsWith(`:${sessionID}`))
        .map((key) => key.slice(0, -`:${sessionID}`.length) as HostSessionRuntimeKind)
      await settleOwners(sessionID, ownedKinds)
    })
  }
}
