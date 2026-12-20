import { McpAuth } from "./auth"
import { Status, OAuthStateError, type RemoteMcpConfig, log, effectiveTimeout } from "./contracts"
import { McpOAuthCallback, type CallbackResolution } from "./oauth-callback"
import {
  type OAuthTerminalClaim,
  registerOAuthTerminalClaim,
  capturedOAuthFinish,
  releaseOAuthTerminalClaim,
  pendingOAuthFinishes,
  oauthFinishKey,
  runtimeHooks,
  pendingOAuthFlows,
  oauthFlowKey,
  type PendingOAuthFlow,
  type FinishingOAuthFlow,
  publishOAuthFinish,
} from "./oauth-flow-state"
import { runWithInitializedIndependentProject } from "../project/independent-project-owner"
import { state } from "./instance-state"
import { Global } from "@/global"
import { Database } from "../storage/db"
import { Project } from "../project/project"
import { mcpAuthKey, isMcpConfigured } from "./identity"
import { Config } from "../config/config"
import { configuredCredentialIdentity } from "./config-admission"
import { Instance } from "../project/instance"
import { McpOAuthTokenCommitUncertainError, McpOAuthProvider } from "./oauth-provider"
import { remoteEstablishment, createRemoteTransport } from "./remote-transport"
import { add } from "./project-connections"

export async function throwRejectedOAuthCallback(
  authKey: string,
  revision: McpAuth.Revision,
  callbackError: Error,
): Promise<never> {
  try {
    await McpAuth.clearOAuthStateIfOwned(authKey, revision)
  } catch (cleanupError) {
    throw new AggregateError(
      [callbackError, cleanupError],
      `MCP OAuth callback failed and state cleanup also failed for ${authKey}`,
      { cause: callbackError },
    )
  }
  throw callbackError
}

function statusFromOAuthTerminal(terminal: McpAuth.OAuthCallbackTerminal): Status {
  if (terminal.outcome === "connected") return { status: "connected" }
  throw new Error(McpAuth.oauthCallbackTerminalMessage(terminal.outcome))
}

async function waitForDurableOAuthTerminal(
  authKey: string,
  oauthState: string,
  expectedRevision: McpAuth.Revision,
): Promise<Status> {
  for (;;) {
    const terminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
    if (terminal) return statusFromOAuthTerminal(terminal)
    const entry = await McpAuth.get(authKey)
    const finishing = entry?.oauthFinishing
    if (!entry || entry.revision !== expectedRevision || finishing?.oauthState !== oauthState) {
      const settled = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
      if (settled) return statusFromOAuthTerminal(settled)
      throw new OAuthStateError({
        mcpName: McpAuth.parseScopedKey(authKey)?.mcpName ?? authKey,
        message: "OAuth finish is no longer durably owned",
      })
    }
    if (finishing.leaseExpiresAt <= Date.now()) {
      const settled = await McpAuth.settleExpiredOAuthFinishing(authKey, oauthState, expectedRevision)
      if (settled) return statusFromOAuthTerminal(settled)
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(100, Math.max(1, finishing.leaseExpiresAt - Date.now()))),
    )
  }
}

/**
 * One project's durable owner of OAuth flows.
 *
 * A callback can arrive with no caller waiting for it in this process: the
 * waiter timed out, its flow was cancelled and re-minted, or the listener
 * outlived the `authenticate` call that started it. None of that makes the
 * callback forged, and every fact the completion needs is durable. Admission
 * is single-use inside the credential store, so a duplicate callback cannot
 * redeem the same authorization code twice.
 */
function durableFlowAuthority(directory: string, projectID: string): McpOAuthCallback.CallbackAuthority {
  const resolutions = new WeakMap<CallbackResolution, OAuthTerminalClaim>()

  async function inProject<R>(label: string, fn: () => Promise<R>): Promise<R> {
    try {
      return await runWithInitializedIndependentProject({ directory, fn })
    } catch (error) {
      throw new Error(`Cannot ${label} for project ${directory}`, { cause: error })
    }
  }

  return {
    async resolveState(oauthState) {
      // Register before the first durable read. A finish that starts and
      // completes while resolution is suspended publishes its exact Promise
      // into this callback-owned receipt, so later map cleanup cannot erase
      // the answer from a contender that was already in flight.
      const claim = registerOAuthTerminalClaim(projectID, oauthState)
      try {
        const resolution = await inProject("resolve the OAuth callback's flow", async () => {
          await state()
          const existingFinish = capturedOAuthFinish(claim)
          if (existingFinish) {
            const entry = await McpAuth.get(McpAuth.scopedKey({ projectID, mcpName: existingFinish.mcpName }))
            if (!entry?.revision) return undefined
            return { mcpName: existingFinish.mcpName, phase: "finishing" as const, revision: entry.revision }
          }
          const prefix = McpAuth.projectScopePrefix(projectID)
          const entries = Object.entries(await McpAuth.all())
          const concurrentFinish = capturedOAuthFinish(claim)
          if (concurrentFinish) {
            const entry = await McpAuth.get(McpAuth.scopedKey({ projectID, mcpName: concurrentFinish.mcpName }))
            if (!entry?.revision) return undefined
            return { mcpName: concurrentFinish.mcpName, phase: "finishing" as const, revision: entry.revision }
          }
          for (const [authKey, entry] of entries) {
            if (!authKey.startsWith(prefix)) continue
            if (entry.oauthState === oauthState) {
              if (!entry.revision) continue
              return { mcpName: authKey.slice(prefix.length), phase: "pending" as const, revision: entry.revision }
            }
            if (entry.oauthFinishing?.oauthState === oauthState) {
              if (!entry.revision) continue
              return { mcpName: authKey.slice(prefix.length), phase: "finishing" as const, revision: entry.revision }
            }
          }
          const finishAfterRead = capturedOAuthFinish(claim)
          if (!finishAfterRead) return undefined
          const entry = await McpAuth.get(McpAuth.scopedKey({ projectID, mcpName: finishAfterRead.mcpName }))
          return entry?.revision
            ? { mcpName: finishAfterRead.mcpName, phase: "finishing" as const, revision: entry.revision }
            : undefined
        })
        if (!resolution) {
          releaseOAuthTerminalClaim(claim)
          return undefined
        }
        resolutions.set(resolution, claim)
        return resolution
      } catch (error) {
        releaseOAuthTerminalClaim(claim)
        throw error
      }
    },
    async finish(input) {
      const claim = resolutions.get(input.resolution)
      if (!claim) throw new Error("OAuth callback resolution is no longer owned")
      try {
        if (claim.finish) {
          const current = pendingOAuthFinishes.get(
            oauthFinishKey(McpAuth.scopedKey({ projectID, mcpName: claim.finish.mcpName }), input.oauthState),
          )
          if (current?.operation === claim.finish.operation) current.joiners++
          return await claim.finish.operation
        }
        try {
          return await inProject("finish the OAuth flow", () =>
            finishAuthCallbackWithClaim(input.resolution.mcpName, input.authorizationCode, input.oauthState, claim),
          )
        } catch (error) {
          const terminal = await McpAuth.getOAuthCallbackTerminal(
            McpAuth.scopedKey({ projectID, mcpName: input.resolution.mcpName }),
            input.oauthState,
          )
          if (terminal) return statusFromOAuthTerminal(terminal)
          throw error
        }
      } finally {
        releaseOAuthTerminalClaim(claim)
      }
    },
    async joinFinish(input) {
      const claim = resolutions.get(input.resolution)
      if (!claim) throw new Error("OAuth callback resolution is no longer owned")
      try {
        if (claim.finish) {
          const current = pendingOAuthFinishes.get(
            oauthFinishKey(McpAuth.scopedKey({ projectID, mcpName: claim.finish.mcpName }), input.oauthState),
          )
          if (current?.operation === claim.finish.operation) current.joiners++
          return await claim.finish.operation
        }
        try {
          return await inProject("join the durable OAuth finish", () =>
            waitForDurableOAuthTerminal(
              McpAuth.scopedKey({ projectID, mcpName: input.resolution.mcpName }),
              input.oauthState,
              input.resolution.revision,
            ),
          )
        } catch (error) {
          const terminal = await McpAuth.getOAuthCallbackTerminal(
            McpAuth.scopedKey({ projectID, mcpName: input.resolution.mcpName }),
            input.oauthState,
          )
          if (terminal) return statusFromOAuthTerminal(terminal)
          throw error
        }
      } finally {
        releaseOAuthTerminalClaim(claim)
      }
    },
    async abandon(input) {
      const claim = resolutions.get(input.resolution)
      if (!claim) throw new Error("OAuth callback resolution is no longer owned")
      try {
        if (claim.finish) {
          const current = pendingOAuthFinishes.get(
            oauthFinishKey(McpAuth.scopedKey({ projectID, mcpName: claim.finish.mcpName }), input.oauthState),
          )
          if (current?.operation === claim.finish.operation) current.joiners++
          return { outcome: "joined", status: await claim.finish.operation }
        }
        return await inProject("terminalize the rejected OAuth flow", () =>
          abandonAuthCallback(input.resolution.mcpName, input.oauthState, input.outcome, claim),
        )
      } finally {
        releaseOAuthTerminalClaim(claim)
      }
    },
  }
}

export async function resolveOAuthCallbackOwner(oauthState: string, callbackGeneration: string) {
  let scope = await McpAuth.findOAuthState(oauthState, callbackGeneration)
  if (!scope) {
    for (const finish of pendingOAuthFinishes.values()) {
      if (finish.root !== Global.Path.root || finish.oauthState !== oauthState) continue
      const parsed = McpAuth.parseScopedKey(finish.authKey)
      const entry = await McpAuth.get(finish.authKey)
      if (!parsed || entry?.callbackGeneration !== callbackGeneration) continue
      scope = { authKey: finish.authKey, ...parsed, phase: "finishing", entry }
      break
    }
  }
  if (!scope) {
    const terminal = await McpAuth.findOAuthCallbackTerminal(oauthState, callbackGeneration)
    return terminal ? { terminal } : undefined
  }
  const capturedRevision = scope.entry.revision
  if (!capturedRevision) return undefined
  const capturedFinishingOwnerID =
    scope.entry.oauthFinishing?.oauthState === oauthState ? scope.entry.oauthFinishing.ownerID : undefined
  await runtimeHooks.afterOAuthCallbackScopeResolutionForTest?.()
  const project = Database.runOutsideContext(() => Project.get(scope.projectID))
  if (!project) {
    const terminal = await McpAuth.revokeOAuthOccurrenceIfOwned(
      scope.authKey,
      oauthState,
      capturedRevision,
      capturedFinishingOwnerID,
    )
    return terminal ? { terminal } : undefined
  }
  const authority = durableFlowAuthority(project.worktree, project.id)
  const resolution = await authority.resolveState(oauthState)
  if (!resolution) {
    const terminal = await McpAuth.findOAuthCallbackTerminal(oauthState, callbackGeneration)
    return terminal ? { terminal } : undefined
  }
  return {
    authority,
    resolution,
    mcpName: resolution.mcpName,
    phase: resolution.phase,
  }
}

async function abandonAuthCallback(
  mcpName: string,
  oauthState: string,
  outcome: "provider_rejected" | "missing_code",
  claim: OAuthTerminalClaim,
): Promise<
  | { outcome: "abandoned" }
  | { outcome: "joined"; status: Status }
  | { outcome: "terminal"; terminal: McpAuth.OAuthCallbackTerminal }
> {
  const authKey = mcpAuthKey(mcpName)
  const joinWinner = () => {
    const finish = claim.finish
    if (!finish) return undefined
    const current = pendingOAuthFinishes.get(oauthFinishKey(authKey, oauthState))
    if (current?.operation === finish.operation) current.joiners++
    return finish.operation.then((status) => ({ outcome: "joined" as const, status }))
  }
  const existingWinner = joinWinner()
  if (existingWinner) return existingWinner

  const localOwner = pendingOAuthFlows.get(oauthFlowKey(authKey))
  const durable = await McpAuth.get(authKey)
  const settled = durable?.oauthCallbackTerminals?.[oauthState]
  if (settled) return { outcome: "terminal", terminal: settled }
  if (!durable?.revision || durable.oauthState !== oauthState) {
    const concurrentWinner = joinWinner()
    if (concurrentWinner) return concurrentWinner
    const finishingRevision = durable?.revision
    if (finishingRevision && durable.oauthFinishing?.oauthState === oauthState) {
      try {
        return {
          outcome: "joined",
          status: await waitForDurableOAuthTerminal(authKey, oauthState, finishingRevision),
        }
      } catch (error) {
        const terminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
        if (terminal) return { outcome: "terminal", terminal }
        throw error
      }
    }
    throw new OAuthStateError({
      mcpName,
      message: "OAuth state is not current - it was already used, superseded, or never issued",
    })
  }
  const abandoned = await McpAuth.abandonOAuthState(authKey, oauthState, durable.revision, outcome)
  if (!abandoned) {
    // resolveState and durable abandon are necessarily separated by awaits.
    // A code callback can create and spend the canonical finish between
    // them. Losing that terminal admission is not a rejection: join the
    // exact in-process winner and publish its one outcome.
    const concurrentWinner = joinWinner()
    if (concurrentWinner) return concurrentWinner
    const current = await McpAuth.get(authKey)
    const terminal = current?.oauthCallbackTerminals?.[oauthState]
    if (terminal) return { outcome: "terminal", terminal }
    if (current?.revision && current.oauthFinishing?.oauthState === oauthState) {
      try {
        return {
          outcome: "joined",
          status: await waitForDurableOAuthTerminal(authKey, oauthState, current.revision),
        }
      } catch (error) {
        const settledTerminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
        if (settledTerminal) return { outcome: "terminal", terminal: settledTerminal }
        throw error
      }
    }
    if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === localOwner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
    throw new OAuthStateError({
      mcpName,
      message: "OAuth state is not current - it was already used, superseded, or never issued",
    })
  }
  if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === localOwner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
  return { outcome: "abandoned" }
}

/**
 * Rebuild a flow owner from the durable credential entry.
 *
 * The flow's facts — its OAuth state, its PKCE verifier and its lease
 * generation — are all durable; only the in-process owner record is not. A
 * process restart between authorize and callback therefore used to reject a
 * completion whose every durable fact matched. The rebuilt owner carries the
 * durable lease generation, so all of its writes stay exactly as fenced as
 * the original flow's.
 */
async function rebuildPendingOAuthFlowFromDurableFacts(authKey: string): Promise<PendingOAuthFlow | undefined> {
  const entry = await McpAuth.get(authKey)
  if (
    !entry?.oauthState ||
    !entry.codeVerifier ||
    !entry.revision ||
    !entry.serverUrl ||
    !entry.credentialIdentity ||
    !entry.callbackGeneration ||
    !entry.callbackRedirectUrl
  )
    return undefined
  return {
    root: Global.Path.root,
    authKey,
    state: entry.oauthState,
    revision: entry.revision,
    correlationID: crypto.randomUUID(),
    serverUrl: entry.serverUrl,
    credentialIdentity: entry.credentialIdentity,
    callbackBinding: {
      generation: entry.callbackGeneration,
      redirectUrl: entry.callbackRedirectUrl,
    },
  }
}

async function resolveOAuthStateOwner(mcpName: string, authKey: string, oauthState: string): Promise<PendingOAuthFlow> {
  let owner = pendingOAuthFlows.get(oauthFlowKey(authKey))
  if (owner && owner.state !== oauthState) {
    // A stale in-memory owner must not veto the durable fact another
    // process minted since: if the durable state matches the callback, the
    // durable flow is the current one and the local record is dropped.
    const rebuilt = await rebuildPendingOAuthFlowFromDurableFacts(authKey)
    if (rebuilt?.state === oauthState) {
      if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
      owner = rebuilt
    }
  }
  owner ??= await rebuildPendingOAuthFlowFromDurableFacts(authKey)
  if (!owner) {
    throw new OAuthStateError({ mcpName, message: "OAuth flow is no longer current" })
  }
  if (owner.state !== oauthState) {
    throw new OAuthStateError({ mcpName, message: "OAuth state mismatch - potential CSRF attack" })
  }
  return owner
}

async function assertCurrentOAuthFlowIdentity(
  mcpName: string,
  authKey: string,
  owner: PendingOAuthFlow,
): Promise<RemoteMcpConfig> {
  const current = (await Config.get()).mcp?.[mcpName]
  if (
    isMcpConfigured(current) &&
    current.type === "remote" &&
    current.url === owner.serverUrl &&
    configuredCredentialIdentity(current) === owner.credentialIdentity
  ) {
    return current
  }

  const terminal = await McpAuth.revokeOAuthOccurrenceIfOwned(
    authKey,
    owner.state,
    owner.revision,
    "finishingOwnerID" in owner && typeof owner.finishingOwnerID === "string" ? owner.finishingOwnerID : undefined,
  )
  const local = pendingOAuthFlows.get(oauthFlowKey(authKey))
  if (local?.state === owner.state && local.revision === owner.revision) {
    pendingOAuthFlows.delete(oauthFlowKey(authKey))
  }
  const outcome = terminal?.outcome === "connected" || !terminal ? "superseded" : terminal.outcome
  throw new Error(McpAuth.oauthCallbackTerminalMessage(outcome))
}

async function assertOAuthState(mcpName: string, authKey: string, oauthState: string): Promise<FinishingOAuthFlow> {
  const owner = await resolveOAuthStateOwner(mcpName, authKey, oauthState)
  await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
  // Spending the state IS the admission: the comparison and the clear happen
  // together inside the credential store's lock, so exactly one caller can
  // proceed to redeem this authorization code. Reading the state and
  // clearing it afterwards let two concurrent finishes both pass.
  const finishingOwnerID = crypto.randomUUID()
  const spent = await McpAuth.spendOAuthState(
    authKey,
    oauthState,
    owner.revision,
    finishingOwnerID,
    Date.now() + runtimeHooks.oauthFinishingLeaseDurationMs,
  )
  if (!spent) {
    if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
    throw new OAuthStateError({
      mcpName,
      message: "OAuth state is not current - it was already used, superseded, or never issued",
    })
  }
  return { ...owner, finishingOwnerID }
}

export function finishAuthCallback(mcpName: string, authorizationCode: string, oauthState: string): Promise<Status> {
  return finishAuthCallbackWithClaim(mcpName, authorizationCode, oauthState)
}

function finishAuthCallbackWithClaim(
  mcpName: string,
  authorizationCode: string,
  oauthState: string,
  claim?: OAuthTerminalClaim,
): Promise<Status> {
  const authKey = mcpAuthKey(mcpName)
  const key = oauthFinishKey(authKey, oauthState)
  if (claim?.finish) {
    const captured = claim.finish.operation
    const current = pendingOAuthFinishes.get(key)
    if (current?.operation === captured) current.joiners++
    return captured
  }
  const current = pendingOAuthFinishes.get(key)
  if (current) {
    current.joiners++
    return current.operation
  }

  const owned = finishAuthCallbackOccurrence(mcpName, authorizationCode, oauthState, authKey)
  const operation = owned
    .then(
      (status) => {
        McpOAuthCallback.resolvePendingFinish(oauthState, status)
        return status
      },
      (cause) => {
        const error = cause instanceof Error ? cause : new Error(String(cause))
        McpOAuthCallback.rejectPendingFinish(oauthState, error)
        throw error
      },
    )
    .finally(() => {
      if (pendingOAuthFinishes.get(key)?.operation === operation) pendingOAuthFinishes.delete(key)
    })
  pendingOAuthFinishes.set(key, { root: Global.Path.root, authKey, oauthState, operation, joiners: 0 })
  publishOAuthFinish(Instance.project.id, oauthState, mcpName, operation)
  return operation
}

async function finishAuthCallbackOccurrence(
  mcpName: string,
  authorizationCode: string,
  oauthState: string,
  authKey: string,
): Promise<Status> {
  await state()
  const completed = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
  if (completed) return statusFromOAuthTerminal(completed)
  const finishingRevision = await McpAuth.get(authKey).then((entry) =>
    entry?.oauthFinishing?.oauthState === oauthState ? entry.revision : undefined,
  )
  if (finishingRevision) return waitForDurableOAuthTerminal(authKey, oauthState, finishingRevision)
  try {
    return await finishAuthCallbackOwned(mcpName, authorizationCode, oauthState, authKey)
  } catch (error) {
    // A concurrent config reconciliation, broker rotation or peer finisher
    // may settle the exact occurrence between the first terminal read and
    // durable-owner admission. Its terminal is the answer; the process-local
    // state error is only evidence that this caller lost that race.
    const settled = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
    if (settled) return statusFromOAuthTerminal(settled)
    const racedFinishingRevision = await McpAuth.get(authKey).then((entry) =>
      entry?.oauthFinishing?.oauthState === oauthState ? entry.revision : undefined,
    )
    if (racedFinishingRevision) {
      return waitForDurableOAuthTerminal(authKey, oauthState, racedFinishingRevision)
    }
    throw error
  }
}

async function finishAuthCallbackOwned(
  mcpName: string,
  authorizationCode: string,
  oauthState: string,
  authKey: string,
): Promise<Status> {
  const owner = await assertOAuthState(mcpName, authKey, oauthState)
  let renewal: Promise<boolean> | undefined
  const renew = async () => {
    renewal ??= McpAuth.renewOAuthFinishing(
      authKey,
      oauthState,
      owner.revision,
      owner.finishingOwnerID,
      Date.now() + runtimeHooks.oauthFinishingLeaseDurationMs,
    ).finally(() => {
      renewal = undefined
    })
    if (!(await renewal)) throw new Error(`MCP OAuth finishing lease was lost: ${authKey}`)
  }
  const renewalTimer = setInterval(() => {
    void renew().catch((error) => {
      log.warn("MCP OAuth finishing lease renewal did not settle", {
        authKey,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }, runtimeHooks.oauthFinishingRenewIntervalMs)
  ;(renewalTimer as ReturnType<typeof setInterval> & { unref?: () => void }).unref?.()
  const convergeTerminalPublicationFailure = async (terminalError: unknown): Promise<Status> => {
    clearInterval(renewalTimer)
    await renewal?.catch(() => undefined)
    try {
      return await waitForDurableOAuthTerminal(authKey, oauthState, owner.revision)
    } catch (settlementError) {
      const terminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState).catch(() => undefined)
      if (terminal) return statusFromOAuthTerminal(terminal)
      throw new AggregateError(
        [terminalError, settlementError],
        `MCP OAuth callback terminal publication could not converge for ${authKey}`,
        { cause: terminalError },
      )
    }
  }
  try {
    let status: Status
    try {
      status = await finishAuth(mcpName, authorizationCode, owner, renew)
    } catch (error) {
      const terminalOutcome = error instanceof McpOAuthTokenCommitUncertainError ? "exchange_uncertain" : "failed"
      try {
        await McpAuth.publishOAuthCallbackTerminal(
          authKey,
          oauthState,
          terminalOutcome,
          owner.revision,
          owner.finishingOwnerID,
        )
      } catch (terminalError) {
        return await convergeTerminalPublicationFailure(terminalError)
      }
      throw new Error(McpAuth.oauthCallbackTerminalMessage(terminalOutcome), { cause: error })
    }
    await renew()
    try {
      await McpAuth.publishOAuthCallbackTerminal(
        authKey,
        oauthState,
        "connected",
        owner.revision,
        owner.finishingOwnerID,
      )
    } catch (terminalError) {
      return await convergeTerminalPublicationFailure(terminalError)
    }
    return status
  } finally {
    clearInterval(renewalTimer)
    // The state was already spent by the admission above; clearing it again
    // here would be a second owner of the same fact.
    if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
  }
}

/**
 * Complete OAuth authentication with the authorization code. Private and
 * flow-required: the ONLY finish path is finishAuthCallback, whose
 * assertOAuthState resolves the owner — live or rebuilt from the durable
 * facts — under the state fence. There is no second, weaker finish.
 */
async function finishAuth(
  mcpName: string,
  authorizationCode: string,
  flow: FinishingOAuthFlow,
  renewFinishing: () => Promise<void>,
): Promise<Status> {
  const cfg = await Config.get()
  const authKey = mcpAuthKey(mcpName)

  const owner = flow
  const mcpConfig = await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
  const authorizeIdentity = McpOAuthProvider.parseCredentialIdentity(owner.credentialIdentity)
  if (
    authorizeIdentity.serverUrl !== owner.serverUrl ||
    McpOAuthProvider.credentialIdentity(authorizeIdentity.serverUrl, authorizeIdentity.config) !==
      owner.credentialIdentity
  ) {
    throw new Error(`MCP OAuth authorize-time credential identity is invalid: ${authKey}`)
  }
  const exchangeConfig: RemoteMcpConfig = { ...mcpConfig, url: owner.serverUrl }
  const authRevision = owner.revision
  const callbackBinding = owner.callbackBinding
  const authProvider = new McpOAuthProvider(
    mcpName,
    authKey,
    owner.serverUrl,
    authorizeIdentity.config,
    "authorization",
    callbackBinding,
    {
      onRedirect: async () => {},
    },
    authRevision,
    async () => {
      await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
      await renewFinishing()
    },
    owner.state,
    owner.correlationID,
    owner.finishingOwnerID,
  )
  const authTimeout = effectiveTimeout(mcpConfig, cfg.experimental?.mcp_timeout)
  const opening = remoteEstablishment(authTimeout)
  const { transport } = createRemoteTransport(exchangeConfig, authProvider, { signal: opening.signal })

  try {
    // Call finishAuth on the transport
    await renewFinishing()
    await opening.run(() => transport.finishAuth(authorizationCode))
    await renewFinishing()

    // Re-add the MCP server to establish connection
    if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
    const currentConfig = await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
    const result = await add(mcpName, currentConfig)

    const statusRecord = result.status as Record<string, Status>
    const status = statusRecord[mcpName]
    if (!status) throw new Error("Unknown error after auth")
    if (status.status !== "connected") {
      throw new Error(McpAuth.oauthCallbackTerminalMessage("failed"))
    }
    return status
  } catch (error) {
    log.error("failed to finish oauth", { mcpName, correlationID: owner.correlationID })
    throw error
  } finally {
    if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
    await transport.close()
  }
}
