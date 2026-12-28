import { Config } from "../config/config"
import { mcpAuthKey, isMcpConfigured, canonicalConfigValue, mcpConfigDigest, mcpConfigIdentity } from "./identity"
import { McpAuth } from "./auth"
import { log, type McpEntry } from "./contracts"
import { McpOAuthCallback } from "./oauth-callback"
import { pendingOAuthFlows, oauthFlowKey } from "./oauth-flow-state"
import { createHash } from "node:crypto"
import { McpOAuthProvider } from "./oauth-provider"
import { Instance } from "../project/instance"
import { Database } from "../storage/db"
import { Project } from "../project/project"

export async function withConfigAdmission<T>(run: () => Promise<T>): Promise<T> {
  // A reader waiting behind a Config writer must not publish initialization
  // that the same writer will then join during runtime reconciliation.
  const { SkillManager } = await import("@/skill/manager")
  return SkillManager.withCatalogMutationOwner(() => Config.withConfigGenerationRead(run))
}

export async function removeStoredAuth(mcpName: string): Promise<void> {
  const authKey = mcpAuthKey(mcpName)
  try {
    await McpAuth.removeOAuth(authKey, async () => {
      await assertProjectOccurrenceCurrent(`removing ${mcpName} oauth credentials`)
    })
    log.info("removed oauth credentials", { mcpName })
  } finally {
    McpOAuthCallback.cancelPending(authKey)
    pendingOAuthFlows.delete(oauthFlowKey(authKey))
  }
}

export function authIdentity(entry: McpEntry | undefined) {
  if (!entry || !isMcpConfigured(entry) || entry.type !== "remote") return
  if (entry.credential) {
    return JSON.stringify(canonicalConfigValue({ url: entry.url, credential: entry.credential }))
  }
  if (entry.oauth === false) return
  return JSON.stringify(canonicalConfigValue({ url: entry.url, oauth: entry.oauth }))
}

export function configuredCredentialIdentity(entry: McpEntry | undefined) {
  if (!entry || !isMcpConfigured(entry) || entry.type !== "remote") return
  if (entry.credential) {
    return createHash("sha256")
      .update(JSON.stringify(canonicalConfigValue({ url: entry.url, credential: entry.credential })))
      .digest("hex")
  }
  if (entry.oauth === false) return
  const oauth = typeof entry.oauth === "object" ? entry.oauth : undefined
  return McpOAuthProvider.credentialIdentity(entry.url, {
    clientId: oauth?.clientId,
    clientSecret: oauth?.clientSecret,
    scope: oauth?.scope,
    issuer: oauth?.issuer,
  })
}

export async function assertProjectOccurrenceCurrent(operation: string): Promise<void> {
  const instanceProject = Instance.project
  const durableOccurrence = Database.runOutsideContext(() => Project.occurrence(instanceProject.id))
  if (
    !durableOccurrence ||
    durableOccurrence.project.worktree !== instanceProject.worktree ||
    durableOccurrence.generation !== Instance.projectGeneration
  ) {
    throw new Error(`MCP Project owner changed while ${operation}`)
  }
}

export async function assertCredentialIdentity(name: string, expected: McpEntry) {
  await assertProjectOccurrenceCurrent(`${name} was connecting`)
  const mcp = (await Config.get()).mcp
  const current = mcp && Object.hasOwn(mcp, name) ? mcp[name] : undefined
  if (!current || authIdentity(current) !== authIdentity(expected)) {
    throw new Error(`MCP credential identity changed while ${name} was connecting`)
  }
  return current
}

export function credentialRuntimeDefinition(name: string, config: McpEntry): McpAuth.RuntimeDefinition {
  return { version: 1, digest: mcpConfigDigest(name, config) }
}

export async function admitCredentialRuntimeDefinition(name: string, expected: McpEntry, ownerIdentity?: string) {
  const current = await assertCredentialIdentity(name, expected)
  if (mcpConfigIdentity(current) !== (ownerIdentity ?? mcpConfigIdentity(expected))) {
    throw new Error(`MCP configuration changed while ${name} was connecting`)
  }
  return credentialRuntimeDefinition(name, current)
}

/**
 * Settle staged configure secrets against the committed project
 * configuration. This is the crash owner: a configure that died between its
 * definition commit and its promotion leaves a staged secret whose identity
 * matches the committed definition, and nothing else would promote it until
 * an unrelated config commit happened to arrive.
 */
export async function settleStagedCredentials(input: {
  projectAuthPrefix: string
  definitions: NonNullable<Config.Info["mcp"]>
}) {
  const entries = await McpAuth.all()
  for (const [authKey, entry] of Object.entries(entries)) {
    if (!authKey.startsWith(input.projectAuthPrefix) || !entry.stagedStaticCredential) continue
    const stagedName = authKey.slice(input.projectAuthPrefix.length)
    const definition = input.definitions[stagedName]
    const nextIdentity = configuredCredentialIdentity(definition)
    const nextUrl = definition && "type" in definition && definition.type === "remote" ? definition.url : undefined
    if (
      nextIdentity &&
      nextUrl &&
      entry.stagedStaticCredential.serverUrl === nextUrl &&
      entry.stagedStaticCredential.credentialIdentity === nextIdentity
    ) {
      await McpAuth.promoteStagedStaticCredential(
        authKey,
        {
          serverUrl: nextUrl,
          credentialIdentity: nextIdentity,
        },
        async () => {
          await assertProjectOccurrenceCurrent(`reconciling ${stagedName} staged credentials`)
        },
      )
    } else {
      await McpAuth.clearStagedStaticCredential(authKey, async () => {
        await assertProjectOccurrenceCurrent(`dropping ${stagedName} staged credentials`)
      })
    }
  }
}
