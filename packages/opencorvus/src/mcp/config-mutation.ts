import type { ProjectConfigReconciliation } from "../config/mcp-reconciliation"
import z from "zod/v4"
import { Config } from "../config/config"
import { McpConfigSchema } from "../config/mcp-schema"
import { advanceServerGeneration, closeHostSessionServer, state, stateSource } from "./instance-state"
import { withRuntimeControl, ensureConfiguredConnections } from "./project-connections"
import { McpAuth } from "./auth"
import { mcpAuthKey, mcpConfigIdentity, mcpNotFound, isMcpConfigured } from "./identity"
import {
  configuredCredentialIdentity,
  assertProjectOccurrenceCurrent,
  withConfigAdmission,
  authIdentity,
  credentialRuntimeDefinition,
  settleStagedCredentials,
} from "./config-admission"
import { runtimeHooks, pendingOAuthFlows, oauthFlowKey } from "./oauth-flow-state"
import { queueConnectionCleanup, settleConnectionCleanup, invalidatePendingConnection } from "./connection-cleanup"
import { catalogStatusProjection } from "./project-catalog"
import { type McpState } from "./contracts"
import { Instance } from "../project/instance"
import { Global } from "@/global"
import { McpOAuthCallback } from "./oauth-callback"

const nonblankConfigureName = /\S/
const exactConfigureNamePattern = /^\S(?:.*\S)?$/

const McpServerNameSchema = z
  .string()
  .superRefine((name, context) => {
    if (!nonblankConfigureName.test(name)) {
      context.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true })
      return
    }
    if (name.trim() !== name) {
      context.addIssue({
        code: "custom",
        message: "MCP server name must not contain leading or trailing whitespace.",
      })
    }
  })
  .describe("Exact MCP server name without leading or trailing whitespace. Requires a non-whitespace character.")
  .meta({ minLength: 1, pattern: exactConfigureNamePattern.source })

export const RemoveConfiguredInput = z
  .object({
    names: z.array(McpServerNameSchema).min(1),
  })
  .strict()
  .meta({ ref: "MCPRemoveConfiguredInput" })

function validateMcpStructure(name: string, config: Config.Mcp, context: z.RefinementCtx) {
  for (const issue of McpConfigSchema.validateMcpDefinitionIssues(name, config)) {
    if (issue.path[0] === "name") continue
    context.addIssue({
      code: "custom",
      path: ["config", ...issue.path],
      message: issue.message,
    })
  }
}

export const ConfigureRequest = z
  .object({
    name: McpServerNameSchema,
    config: Config.Mcp,
    credentialSecret: z.string().min(1).optional(),
  })
  .strict()
  .meta({
    anyOf: [
      { required: ["credentialSecret"] },
      { properties: { config: { not: { required: ["credential"] } } } },
    ],
  })

export const ConfigureInput = ConfigureRequest.superRefine((input, context) => {
  validateMcpStructure(input.name, input.config, context)
  const hasStaticCredential = input.config.type === "remote" && !!input.config.credential
  if (hasStaticCredential === !!input.credentialSecret) return
  context.addIssue({
    code: "custom",
    path: ["credentialSecret"],
    message: hasStaticCredential
      ? "Static MCP credential secret is required"
      : "MCP credential secret requires a static credential descriptor",
  })
})

export async function configure(name: string, mcp: Config.Mcp, credentialSecret?: string) {
  Config.assertProjectConfigWritable()
  const parsed = ConfigureInput.parse({ name, config: mcp, credentialSecret })
  const s = await state()
  return Config.withMutationOwner(() =>
    withRuntimeControl(s, parsed.name, async () => {
      const staticCredential = parsed.credentialSecret
        ? McpAuth.StaticCredential.parse({ secret: parsed.credentialSecret })
        : undefined
      const authKey = mcpAuthKey(parsed.name)

      // The secret is STAGED before the definition commits and promoted to the
      // active credential after it — the active credential the previous
      // definition serves is never destroyed ahead of the commit that retires
      // it. Every interruption converges: a crash before the definition
      // commit leaves a staged secret matching no committed definition, which
      // reconciliation drops; a crash between commit and promotion leaves a
      // staged secret matching the committed definition, which reconciliation
      // promotes. No window leaves an enabled definition whose secret is
      // durably absent.
      const stagedIdentity =
        parsed.config.type === "remote" && parsed.config.credential && staticCredential
          ? { serverUrl: parsed.config.url, credentialIdentity: configuredCredentialIdentity(parsed.config)! }
          : undefined
      await runtimeHooks.afterStaticConfigureRuntimeAdmissionForTest?.()
      if (stagedIdentity && staticCredential) {
        await McpAuth.stageStaticCredential(
          authKey,
          staticCredential.secret,
          stagedIdentity.serverUrl,
          stagedIdentity.credentialIdentity,
          async () => {
            await assertProjectOccurrenceCurrent(`staging ${parsed.name} credentials`)
          },
        )
      }
      try {
        await Config.updateProjectPatchAtomic(() => ({ mcp: { [parsed.name]: parsed.config } }), {
          literalField: "mcp",
        })
      } catch (error) {
        if (error instanceof Config.ProjectConfigCommittedReconcileError) {
          const committed = error.config.mcp?.[parsed.name]
          if (stagedIdentity && committed && mcpConfigIdentity(committed) === mcpConfigIdentity(parsed.config)) {
            try {
              await McpAuth.promoteStagedStaticCredential(authKey, stagedIdentity, async () => {
                await assertProjectOccurrenceCurrent(`recovering committed ${parsed.name} credentials`)
              })
            } catch (credentialError) {
              throw new AggregateError(
                [error, credentialError],
                `MCP server ${parsed.name} committed configuration and credential settlement failed`,
              )
            }
          }
          throw error
        }
        // The definition never committed; the staged secret is dropped and
        // the previously active credential was never touched.
        try {
          if (stagedIdentity) {
            await McpAuth.clearStagedStaticCredential(authKey, async () => {
              await assertProjectOccurrenceCurrent(`rolling back ${parsed.name} credentials`)
            })
          }
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `MCP server ${parsed.name} definition commit and staged credential drop failed`,
          )
        }
        throw error
      }
      if (stagedIdentity) {
        await McpAuth.promoteStagedStaticCredential(authKey, stagedIdentity, async () => {
          await assertProjectOccurrenceCurrent(`promoting ${parsed.name} credentials`)
        })
      }

      if (staticCredential) {
        const existing = s.connections[parsed.name]
        if (existing?.configIdentity === mcpConfigIdentity(parsed.config)) {
          queueConnectionCleanup(s, parsed.name, existing)
          await settleConnectionCleanup(s, parsed.name, existing)
          s.status[parsed.name] = { status: "disconnected" }
          s.statusIdentity[parsed.name] = mcpConfigIdentity(parsed.config)
        }
      }
      await ensureConfiguredConnections(s, { [parsed.name]: parsed.config }, false)
      return {
        status: catalogStatusProjection(s, (await Config.get()).mcp),
      }
    }),
  )
}

export async function removeConfigured(raw: z.input<typeof RemoveConfiguredInput>) {
  Config.assertProjectConfigWritable()
  const { names: rawNames } = RemoveConfiguredInput.parse(raw)
  const names = [...new Set(rawNames)]
  const s = await state()
  const effectiveMcp = ((await Config.get()).mcp ?? {}) as NonNullable<Config.Info["mcp"]>
  const committedDefinitions = new Set<string>()
  const updated = await Config.updateProjectPatchAtomic(async (currentProject) => {
    const projectMcp = (currentProject.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    for (const name of names) {
      if (Object.hasOwn(projectMcp, name)) {
        committedDefinitions.add(name)
        continue
      }
      if (s.cleanupPending.has(name)) {
        continue
      }
      if (!Object.hasOwn(effectiveMcp, name) && (await McpAuth.get(mcpAuthKey(name)))) {
        continue
      }
      throw mcpNotFound(name)
    }

    return {
      mcp: Object.fromEntries([...committedDefinitions].map((name) => [name, null])),
    }
  })
  return updated.source
}

async function cleanupRemovedProjectNames(s: McpState, names: readonly string[]) {
  for (const name of names) s.cleanupPending.add(name)
  for (const name of names) {
    invalidatePendingConnection(s, name)
    delete s.clients[name]
    delete s.status[name]
    delete s.statusIdentity[name]
    delete s.runtimeConnectionOverrides[name]
    queueConnectionCleanup(s, name, s.connections[name])
  }
  const tasks = [
    ...names.flatMap((name) =>
      [...(s.connectionCleanupPending.get(name) ?? [])].map((connection) => settleConnectionCleanup(s, name, connection)),
    ),
    ...names.map((name) => closeHostSessionServer(name)),
  ]
  const results = await Promise.allSettled(tasks)
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.reason),
      "MCP definition is absent, but runtime cleanup did not fully settle",
    )
  }
  for (const name of names) s.cleanupPending.delete(name)
}

export class McpConfigReconciliationScopeError extends Error {
  override readonly name = "McpConfigReconciliationScopeError"

  constructor() {
    super("Prepared MCP configuration reconciliation no longer owns the current Project runtime")
  }
}

export async function prepareProjectConfigReconciliation(input: ProjectConfigReconciliation) {
  const s = await withConfigAdmission(async () => {
    const s = await stateSource()
    try {
      await reconcileProjectCredentials(s, input)
    } catch (error) {
      throw new AggregateError([error], "MCP configuration committed, but runtime cleanup did not fully settle")
    }
    return s
  })
  const directory = Instance.directory
  const generation = Instance.projectGeneration
  const source = stateSource.inspectAll().find((entry) => entry.key === directory)?.state
  return async () => {
    const current = stateSource.inspectAll().find((entry) => entry.key === directory)
    if (
      Instance.directory !== directory ||
      Instance.project.id !== s.projectID ||
      Instance.projectGeneration !== generation ||
      !current ||
      current.state !== source
    ) {
      throw new McpConfigReconciliationScopeError()
    }
    await reconcileProjectConfig(s, input)
  }
}

async function reconcileProjectCredentials(s: McpState, input: ProjectConfigReconciliation) {
  // Admission retains the catalog and Config generation owners. A live
  // configure has therefore committed its definition before we can settle
  // its stage. The pending runtime transition can be older than that file;
  // only the current canonical definitions may retire credential facts.
  const definitions = (await Config.get()).mcp ?? {}
  if (input.ownsTransition?.() === false) return
  const projectAuthPrefix = McpAuth.projectScopePrefix(s.projectID)
  for (const [key, flow] of pendingOAuthFlows) {
    if (flow.root !== Global.Path.root || !flow.authKey.startsWith(projectAuthPrefix)) continue
    const name = flow.authKey.slice(projectAuthPrefix.length)
    const definition = Object.hasOwn(definitions, name) ? definitions[name] : undefined
    if (
      configuredCredentialIdentity(definition) === flow.credentialIdentity &&
      definition &&
      "url" in definition &&
      definition.url === flow.serverUrl
    )
      continue
    McpOAuthCallback.cancelPending(flow.authKey, flow.state)
    pendingOAuthFlows.delete(key)
  }
  for (const [name, previous] of Object.entries(input.before.mcp ?? {})) {
    const afterMcp = input.after.mcp
    const next = afterMcp && Object.hasOwn(afterMcp, name) ? afterMcp[name] : undefined
    const current = Object.hasOwn(definitions, name) ? definitions[name] : undefined
    if (
      !next ||
      !current ||
      mcpConfigIdentity(previous) === mcpConfigIdentity(next) ||
      mcpConfigIdentity(next) !== mcpConfigIdentity(current) ||
      !authIdentity(previous) ||
      authIdentity(previous) !== authIdentity(next)
    )
      continue
    const authKey = mcpAuthKey(name)
    const revision = await McpAuth.invalidate(
      authKey,
      () => assertProjectOccurrenceCurrent(`reconciling ${name} credentials`),
      {
        definition: credentialRuntimeDefinition(name, next),
        async isCurrent() {
          const canonicalMcp = (await Config.get()).mcp
          const canonical = canonicalMcp && Object.hasOwn(canonicalMcp, name) ? canonicalMcp[name] : undefined
          return (
            input.ownsTransition?.() !== false &&
            !!canonical &&
            mcpConfigIdentity(canonical) === mcpConfigIdentity(next)
          )
        },
      },
    )
    const flowKey = oauthFlowKey(authKey)
    const flow = pendingOAuthFlows.get(flowKey)
    if (revision !== undefined && flow && flow.revision !== revision) {
      McpOAuthCallback.cancelPending(authKey, flow.state)
      pendingOAuthFlows.delete(flowKey)
    }
  }
  await settleStagedCredentials({ projectAuthPrefix, definitions })
  const authEntries = await McpAuth.all()
  const staleKeys = Object.entries(authEntries).flatMap(([authKey, entry]) => {
    if (!authKey.startsWith(projectAuthPrefix) || !McpAuth.hasCredentialOrFlowMaterial(entry)) return []
    const mcpKey = authKey.slice(projectAuthPrefix.length)
    const definition = Object.hasOwn(definitions, mcpKey) ? definitions[mcpKey] : undefined
    const identity = configuredCredentialIdentity(definition)
    return identity &&
      definition &&
      "url" in definition &&
      entry.serverUrl === definition.url &&
      entry.credentialIdentity === identity
      ? []
      : [authKey]
  })
  if (staleKeys.length > 0) {
    await McpAuth.removeMany(staleKeys, async () => {
      await assertProjectOccurrenceCurrent("stale MCP credentials were retiring")
    })
  }
}

async function reconcileProjectConfig(s: McpState, input: { before: Config.Info; after: Config.Info }) {
  const before = (input.before.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
  const after = (input.after.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
  const initialNames = [
    ...new Set([
      ...Object.keys(before),
      ...Object.keys(after),
      ...s.cleanupPending,
      ...s.connectionCleanupPending.keys(),
      ...s.reconcilePending,
    ]),
  ]
  const changed = initialNames.filter((name) => {
    const previous = Object.hasOwn(before, name) ? before[name] : undefined
    const next = Object.hasOwn(after, name) ? after[name] : undefined
    if (!previous || !next) return previous !== next
    return mcpConfigIdentity(previous) !== mcpConfigIdentity(next)
  })
  const removedNames: string[] = []
  for (const name of changed) {
    s.reconcilePending.add(name)
    const next = Object.hasOwn(after, name) ? after[name] : undefined
    advanceServerGeneration(s, name, next && mcpConfigIdentity(next))
    delete s.runtimeConnectionOverrides[name]
    invalidatePendingConnection(s, name)
    const connection = s.connections[name]
    delete s.clients[name]
    queueConnectionCleanup(s, name, connection)
    if (!next) {
      s.cleanupPending.add(name)
      removedNames.push(name)
      delete s.status[name]
      delete s.statusIdentity[name]
      continue
    }
    if (!isMcpConfigured(next) || next.enabled === false) {
      s.status[name] = { status: "disabled" }
      s.statusIdentity[name] = mcpConfigIdentity(next)
      continue
    }
    s.status[name] = { status: "disconnected" }
    s.statusIdentity[name] = mcpConfigIdentity(next)
  }
  const names = initialNames
  const changedNames = new Set(changed)
  const retryNames = names.filter(
    (name) => !changedNames.has(name) && s.cleanupPending.has(name) && !Object.hasOwn(after, name),
  )
  if (
    changed.length === 0 &&
    retryNames.length === 0 &&
    s.connectionCleanupPending.size === 0 &&
    s.reconcilePending.size === 0
  )
    return
  const cleanupTasks: Promise<void>[] = []
  for (const [name, pending] of s.connectionCleanupPending) {
    for (const connection of pending) cleanupTasks.push(settleConnectionCleanup(s, name, connection))
  }
  for (const name of changed) {
    cleanupTasks.push(closeHostSessionServer(name))
  }

  const cleanup = await Promise.allSettled(cleanupTasks)
  const failures = cleanup.filter((result): result is PromiseRejectedResult => result.status === "rejected")
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.reason),
      "MCP configuration committed, but runtime cleanup did not fully settle",
    )
  }
  for (const name of removedNames) s.cleanupPending.delete(name)
  for (const name of names) s.reconcilePending.delete(name)
  if (retryNames.length > 0) await cleanupRemovedProjectNames(s, retryNames)
}
