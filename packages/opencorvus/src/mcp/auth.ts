import * as schema from "./auth-schema"
import { Filesystem } from "../util/filesystem"
import * as store from "./auth-store"
import * as refresh from "./auth-refresh"
import { filepath, EXACT_MUTATION_ATTEMPTS, INITIAL_REVISION, mutate, sameFact, waitForExactMutationRetry, updateStore, retainCallbackTerminals, publishTerminalInEntry, terminalizeActiveFlow } from "./auth-store"

export namespace McpAuth {
  export const Tokens = schema.Tokens
  export type Tokens = schema.Tokens
  export const ClientInfo = schema.ClientInfo
  export type ClientInfo = schema.ClientInfo
  export type CredentialSnapshot = schema.CredentialSnapshot
  export type RefreshSnapshot = schema.RefreshSnapshot
  export const StaticCredential = schema.StaticCredential
  export type StaticCredential = schema.StaticCredential
  export const OAuthCallbackTerminal = schema.OAuthCallbackTerminal
  export type OAuthCallbackTerminal = schema.OAuthCallbackTerminal
  export const oauthCallbackTerminalMessage = schema.oauthCallbackTerminalMessage
  export const OAuthFinishingOccurrence = schema.OAuthFinishingOccurrence
  export type OAuthFinishingOccurrence = schema.OAuthFinishingOccurrence
  export type RuntimeDefinition = schema.RuntimeDefinition
  export const Entry = schema.Entry
  export type Entry = schema.Entry

  export type Revision = store.Revision
  export const revision = store.revision
  export const ensureRevision = store.ensureRevision
  export const projectScopePrefix = store.projectScopePrefix
  export const scopedKey = store.scopedKey
  export const parseScopedKey = store.parseScopedKey
  export const get = store.get
  export const readForUrl = store.readForUrl
  export const all = store.all
  export const RefreshExchangeUncertainError = refresh.RefreshExchangeUncertainError
  export type RefreshExchangeUncertainError = refresh.RefreshExchangeUncertainError
  export const claimRefresh = refresh.claimRefresh
  export const finishFailedRefresh = refresh.finishFailedRefresh
  export const updateTokens = refresh.updateTokens

  let afterProjectRemovalReadForTest: (() => Promise<void>) | undefined


  export function hasCredentialOrFlowMaterial(entry: Entry): boolean {
    const {
      revision: _revision,
      runtimeDefinition: _runtimeDefinition,
      oauthCallbackTerminals: _oauthCallbackTerminals,
      ...material
    } = entry
    return Object.values(material).some((value) => value !== undefined)
  }

  export async function set(
    authKey: string,
    entry: Entry,
    serverUrl?: string,
    expectedRevision?: Revision,
    credentialIdentity?: string,
  ): Promise<void> {
    await updateStore(
      authKey,
      () => ({
        ...structuredClone(entry),
        ...(entry.tokens ? { tokenGeneration: crypto.randomUUID(), refreshExchange: undefined, refreshedFrom: undefined } : {}),
        ...(serverUrl ? { serverUrl } : {}),
        ...(credentialIdentity ? { credentialIdentity } : {}),
      }),
      expectedRevision,
    )
  }

  export async function stageStaticCredential(
    authKey: string,
    secret: string,
    serverUrl: string,
    credentialIdentity: string,
    assertAdmission?: () => Promise<void>,
  ): Promise<void> {
    await updateStore(
      authKey,
      (entry) => ({
        ...(entry ?? {}),
        stagedStaticCredential: { secret, serverUrl, credentialIdentity },
      }),
      undefined,
      undefined,
      assertAdmission,
    )
  }

  /**
   * Promote the staged secret to the active credential iff it matches the
   * committed definition's identity; a staged secret for any other identity
   * is dropped. Returns whether a promotion happened.
   */
  export async function promoteStagedStaticCredential(
    authKey: string,
    expected: { serverUrl: string; credentialIdentity: string },
    assertAdmission?: () => Promise<void>,
  ): Promise<boolean> {
    let promoted = false
    await updateStore(
      authKey,
      (entry) => {
        if (!entry?.stagedStaticCredential) return entry
        const { stagedStaticCredential: staged, ...rest } = entry
        if (staged.serverUrl !== expected.serverUrl || staged.credentialIdentity !== expected.credentialIdentity) {
          const { revision: _revision, ...material } = rest
          return Object.keys(material).length > 0 ? rest : undefined
        }
        promoted = true
        return {
          ...rest,
          staticCredential: StaticCredential.parse({ secret: staged.secret }),
          serverUrl: staged.serverUrl,
          credentialIdentity: staged.credentialIdentity,
        }
      },
      undefined,
      undefined,
      assertAdmission,
    )
    return promoted
  }

  /** Drop an unpromoted staged secret; the active credential is untouched. */
  export async function clearStagedStaticCredential(
    authKey: string,
    assertAdmission?: () => Promise<void>,
  ): Promise<void> {
    await updateStore(
      authKey,
      (entry) => {
        if (!entry?.stagedStaticCredential) return entry
        const { stagedStaticCredential: _staged, ...rest } = entry
        const { revision: _revision, ...material } = rest
        return Object.keys(material).length > 0 ? rest : undefined
      },
      undefined,
      undefined,
      assertAdmission,
    )
  }

  export async function remove(authKey: string, assertAdmission?: () => Promise<void>): Promise<void> {
    await removeMany([authKey], assertAdmission)
  }

  export async function removeProject(projectID: string): Promise<void> {
    for (let attempt = 0; attempt < EXACT_MUTATION_ATTEMPTS; attempt += 1) {
      await waitForExactMutationRetry(attempt)
      try {
        await mutate(async () => {
          const data = await all()
          await afterProjectRemovalReadForTest?.()
          const now = Date.now()
          for (const [authKey, current] of Object.entries(data)) {
            const scope = parseScopedKey(authKey)
            if (scope?.projectID !== projectID) continue
            const entry = structuredClone(current)
            terminalizeActiveFlow(entry, now, "revoked")
            const terminals = retainCallbackTerminals(entry, now)
            if (Object.keys(terminals).length === 0) {
              delete data[authKey]
              continue
            }
            data[authKey] = Entry.parse({
              oauthCallbackTerminals: terminals,
              revision: crypto.randomUUID(),
            })
          }
          await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
        })
        return
      } catch (error) {
        let current: Record<string, Entry>
        try {
          current = await all()
        } catch (readError) {
          if (attempt === EXACT_MUTATION_ATTEMPTS - 1) {
            throw new AggregateError(
              [error, readError],
              `MCP Project credential cleanup could not be reconciled: ${projectID}`,
            )
          }
          continue
        }
        const residue = Object.entries(current).some(
          ([authKey, entry]) =>
            parseScopedKey(authKey)?.projectID === projectID &&
            hasCredentialOrFlowMaterial(entry),
        )
        if (!residue) return
        if (attempt === EXACT_MUTATION_ATTEMPTS - 1) throw error
      }
    }
  }

  export namespace TestHooks {
    export function setAfterProjectRemovalRead(hook: (() => Promise<void>) | undefined): void {
      afterProjectRemovalReadForTest = hook
    }
  }

  export async function removeMany(authKeys: readonly string[], assertAdmission?: () => Promise<void>): Promise<void> {
    const keys = [...new Set(authKeys)]
    const targetRevisions = new Map(keys.map((authKey) => [authKey, crypto.randomUUID()]))
    for (let attempt = 0; attempt < EXACT_MUTATION_ATTEMPTS; attempt += 1) {
      await waitForExactMutationRetry(attempt)
      const targets = new Map<string, { kind: "absent" } | { kind: "entry"; entry: Entry }>()
      let planned = false
      try {
        await mutate(async () => {
          await assertAdmission?.()
          const data = await all()
          const now = Date.now()
          for (const authKey of keys) {
            const current = data[authKey]
            if (!current) {
              targets.set(authKey, { kind: "absent" })
              continue
            }
            const entry = structuredClone(current)
            terminalizeActiveFlow(entry, now, "revoked")
            const terminals = retainCallbackTerminals(entry, now)
            if (Object.keys(terminals).length === 0) {
              delete data[authKey]
              targets.set(authKey, { kind: "absent" })
              continue
            }
            const target = Entry.parse({
              oauthCallbackTerminals: terminals,
              revision: targetRevisions.get(authKey),
            })
            data[authKey] = target
            targets.set(authKey, { kind: "entry", entry: target })
          }
          planned = true
          await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
        })
        return
      } catch (error) {
        if (planned) {
          const current = await all()
          const exactTargetCommitted = keys.every((authKey) => {
            const target = targets.get(authKey)
            if (!target) return false
            if (target.kind === "absent") return current[authKey] === undefined
            return JSON.stringify(current[authKey]) === JSON.stringify(target.entry)
          })
          if (exactTargetCommitted) return
        }
        if (attempt === EXACT_MUTATION_ATTEMPTS - 1) throw error
      }
    }
  }

  /**
   * Establish the next credential lease in one store write.
   *
   * This is how a flow starts: an unspent pending occurrence is terminalized
   * as superseded, and an expired finishing occurrence as exchange-uncertain;
   * a live finishing owner refuses replacement. The caller receives the only
   * copy of the new generation in the same cross-process mutation, so no peer
   * can observe the old lease as current between terminal settlement and the
   * new admission. An absent entry is created bare; a flow that dies before
   * publishing state leaves it for credential reconciliation to collect.
   */
  export async function beginCredentialLease(
    authKey: string,
    serverUrl?: string,
    credentialIdentity?: string,
    admit?: () => Promise<RuntimeDefinition | void>,
    pendingPolicy: "supersede" | "reject" = "supersede",
  ): Promise<Revision> {
    const generation = crypto.randomUUID()
    try {
      await mutate(async () => {
        const definition = (await admit?.()) ?? undefined
        const data = await all()
        const current = data[authKey]
        const now = Date.now()
        if (current?.oauthFinishing && current.oauthFinishing.leaseExpiresAt > now) {
          throw new Error(`MCP OAuth finish is still active: ${authKey}`)
        }
        if (pendingPolicy === "reject" && current?.oauthState) {
          throw new Error(`MCP OAuth authorization is already pending: ${authKey}`)
        }
        const settled = current ? structuredClone(current) : undefined
        if (settled?.oauthFinishing) {
          publishTerminalInEntry(settled, settled.oauthFinishing.oauthState, "exchange_uncertain", now)
        }
        if (settled?.oauthState) publishTerminalInEntry(settled, settled.oauthState, "superseded", now)
        const {
          oauthState: _oauthState,
          oauthFinishing: _oauthFinishing,
          codeVerifier: _codeVerifier,
          callbackGeneration: _callbackGeneration,
          callbackRedirectUrl: _callbackRedirectUrl,
          ...retained
        } = settled ?? {}
        data[authKey] = Entry.parse({
          ...retained,
          ...(serverUrl ? { serverUrl } : {}),
          ...(credentialIdentity ? { credentialIdentity } : {}),
          ...(definition ? { runtimeDefinition: definition } : {}),
          revision: generation,
        })
        await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
      })
    } catch (error) {
      if ((await get(authKey))?.revision === generation) return generation
      throw error
    }
    return generation
  }

  /**
   * End every outstanding lease on one credential without removing it.
   *
   * The write terminalizes any pending occurrence as `revoked`, any finishing
   * occurrence as `exchange_uncertain`, and mints a new durable generation.
   * Any holder that presents the generation it captured is refused from now
   * on, in this process and in every peer backend reading the same store. A key
   * with no entry has nothing to revoke — no lease over it can exist, because
   * the empty generation is never handed out.
   * Configuration settlement supplies the current definition so another
   * observer of that definition joins the revision already written for it.
   */
  export async function invalidate(
    authKey: string,
    assertAdmission?: () => Promise<void>,
    runtime?: { definition: RuntimeDefinition; isCurrent: () => Promise<boolean> },
  ): Promise<Revision | undefined> {
    const revision = crypto.randomUUID()
    let result: Revision | undefined
    try {
      await mutate(async () => {
        await assertAdmission?.()
        if (runtime && !(await runtime.isCurrent())) return
        const data = await all()
        const current = data[authKey]
        if (!current) return
        if (runtime && sameFact(current.runtimeDefinition, runtime.definition)) {
          result = current.revision
          return
        }
        const entry = structuredClone(current)
        terminalizeActiveFlow(entry, Date.now(), "revoked")
        data[authKey] = Entry.parse({ ...entry, ...(runtime ? { runtimeDefinition: runtime.definition } : {}), revision })
        await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
        result = revision
      })
    } catch (error) {
      if ((await get(authKey))?.revision === revision) return revision
      throw error
    }
    return result
  }

  /**
   * Retire one exact credential lease after its owner finishes without handing
   * the lease to another operation. A newer revision wins and is untouched.
   */
  export async function retireCredentialLeaseIfOwned(authKey: string, expectedRevision: Revision): Promise<boolean> {
    const retiredRevision = crypto.randomUUID()
    let retired = false
    try {
      await mutate(async () => {
        const data = await all()
        const current = data[authKey]
        if (!current || (current.revision ?? INITIAL_REVISION) !== expectedRevision) return
        const entry = structuredClone(current)
        terminalizeActiveFlow(entry, Date.now(), "revoked")
        data[authKey] = Entry.parse({ ...entry, revision: retiredRevision })
        await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
        retired = true
      })
    } catch (error) {
      const current = await get(authKey)
      if (current?.revision === retiredRevision) return true
      if ((current?.revision ?? INITIAL_REVISION) !== expectedRevision) return false
      throw error
    }
    return retired
  }

  /**
   * Revoke one exact OAuth occurrence after its authorize-time configuration
   * identity stops matching the canonical definition.
   *
   * A newer flow may acquire the same auth key between the caller's config
   * read and this store lock. The old callback is therefore allowed to mutate
   * only its captured revision + state (+ finishing owner once spent). If a
   * newer lease already won, its admission has retained the old state's
   * terminal and this function observes that fact without touching the new
   * entry.
   */
  export async function revokeOAuthOccurrenceIfOwned(
    authKey: string,
    oauthState: string,
    expectedRevision: Revision,
    finishingOwnerID?: string,
  ): Promise<OAuthCallbackTerminal | undefined> {
    let result: OAuthCallbackTerminal | undefined
    const revokedRevision = crypto.randomUUID()
    try {
      await mutate(async () => {
        const data = await all()
        const current = data[authKey]
        const completed = current?.oauthCallbackTerminals?.[oauthState]
        if (completed) {
          result = completed
          return
        }
        if (!current || (current.revision ?? INITIAL_REVISION) !== expectedRevision) return
        const pendingOwned = finishingOwnerID === undefined && current.oauthState === oauthState
        const finishingOwned =
          finishingOwnerID !== undefined &&
          current.oauthFinishing?.oauthState === oauthState &&
          current.oauthFinishing.ownerID === finishingOwnerID
        if (!pendingOwned && !finishingOwned) return

        const entry = structuredClone(current)
        terminalizeActiveFlow(entry, Date.now(), "revoked")
        data[authKey] = Entry.parse({ ...entry, revision: revokedRevision })
        result = data[authKey]?.oauthCallbackTerminals?.[oauthState]
        await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
      })
    } catch (error) {
      const completed = await getOAuthCallbackTerminal(authKey, oauthState)
      if (completed) return completed
      throw error
    }
    return result
  }


  export async function updateClientInfo(
    authKey: string,
    clientInfo: ClientInfo,
    serverUrl?: string,
    expectedRevision?: Revision,
    credentialIdentity?: string,
    callbackGeneration?: string,
    callbackRedirectUrl?: string,
  ): Promise<void> {
    clientInfo = ClientInfo.required({ issuer: true }).parse(clientInfo)
    await updateStore(
      authKey,
      (entry) => ({
        ...(entry ? { ...entry, staticCredential: undefined } : {}),
        clientInfo,
        ...(serverUrl ? { serverUrl } : {}),
        ...(credentialIdentity ? { credentialIdentity } : {}),
        ...(callbackGeneration ? { clientCallbackGeneration: callbackGeneration } : {}),
        ...(callbackRedirectUrl ? { clientCallbackRedirectUrl: callbackRedirectUrl } : {}),
      }),
      expectedRevision,
    )
  }

  export async function invalidateCredentials(
    authKey: string,
    type: "all" | "client" | "tokens",
    expectedRevision?: Revision,
    expected?: CredentialSnapshot,
  ): Promise<void> {
    try {
      await updateStore(
        authKey,
        (entry) => {
          if (!entry) return entry
          if (
            expected &&
            ((type !== "client" &&
              (entry.tokenGeneration !== expected.generation ||
                !sameFact(entry.tokens, expected.tokens) ||
                !sameFact(entry.tokenClientInfo, expected.tokenClientInfo))) ||
              (type !== "tokens" && !sameFact(entry.clientInfo, expected.clientInfo)))
          ) {
            throw new Error(`MCP OAuth credential input changed before invalidation: ${authKey}`)
          }
          if (type === "all" || type === "tokens") {
            delete entry.tokens
            delete entry.tokenGeneration
            delete entry.refreshedFrom
            delete entry.refreshExchange
            delete entry.tokenClientInfo
          }
          if (type === "all" || type === "client") {
            delete entry.clientInfo
            delete entry.clientCallbackGeneration
            delete entry.clientCallbackRedirectUrl
          }
          if (type === "all") delete entry.staticCredential
          return entry
        },
        expectedRevision,
      )
    } catch (error) {
      const current = await get(authKey)
      const revisionIsExact = expectedRevision === undefined || current?.revision === expectedRevision
      const tokensAreRetired = type === "client" || (!current?.tokens && !current?.tokenClientInfo)
      const clientIsRetired = type === "tokens" || !current?.clientInfo
      const staticCredentialIsRetired = type !== "all" || !current?.staticCredential
      if (revisionIsExact && tokensAreRetired && clientIsRetired && staticCredentialIsRetired) return
      throw error
    }
  }

  export async function updateCodeVerifier(
    authKey: string,
    codeVerifier: string,
    expectedRevision?: Revision,
  ): Promise<void> {
    await updateStore(
      authKey,
      (entry) => ({ ...(entry ? { ...entry, staticCredential: undefined } : {}), codeVerifier }),
      expectedRevision,
    )
  }

  export async function clearCodeVerifier(authKey: string, expectedRevision?: Revision): Promise<void> {
    await updateStore(
      authKey,
      (entry) => {
        if (!entry) return
        delete entry.codeVerifier
        return entry
      },
      expectedRevision,
    )
  }

  export async function updateOAuthState(
    authKey: string,
    oauthState: string,
    expectedRevision?: Revision,
    serverUrl?: string,
    credentialIdentity?: string,
    callbackGeneration?: string,
    callbackRedirectUrl?: string,
  ): Promise<void> {
    await updateStore(
      authKey,
      (entry) => {
        if (entry?.oauthFinishing) throw new Error(`MCP OAuth finish is still active: ${authKey}`)
        const next = entry ? { ...entry, staticCredential: undefined } : {}
        if (entry?.oauthState && entry.oauthState !== oauthState) {
          publishTerminalInEntry(next, entry.oauthState, "superseded", Date.now())
        }
        return {
          ...next,
          oauthState,
          ...(serverUrl ? { serverUrl } : {}),
          ...(credentialIdentity ? { credentialIdentity } : {}),
          ...(callbackGeneration ? { callbackGeneration } : {}),
          ...(callbackRedirectUrl ? { callbackRedirectUrl } : {}),
        }
      },
      expectedRevision,
    )
  }

  /**
   * Settle every fact bound to an obsolete callback broker generation.
   *
   * The mutation is one store replacement, so no backend can publish a new
   * flow under the current generation and have a peer rotation erase it.
   * Existing tokens and static credentials are not callback-bound.
   */
  export async function settleCallbackGeneration(currentGeneration: string): Promise<void> {
    const isSettled = (data: Record<string, Entry>) => {
      const now = Date.now()
      return Object.values(data).every((entry) => {
        if (entry.oauthFinishing && entry.oauthFinishing.leaseExpiresAt <= now) return false
        const flowObsolete =
          !entry.oauthFinishing &&
          (entry.oauthState !== undefined ||
            entry.codeVerifier !== undefined ||
            entry.callbackGeneration !== undefined ||
            entry.callbackRedirectUrl !== undefined) &&
          entry.callbackGeneration !== currentGeneration
        const clientObsolete =
          !entry.oauthFinishing &&
          entry.clientInfo !== undefined &&
          entry.clientCallbackGeneration !== currentGeneration
        return !flowObsolete && !clientObsolete
      })
    }
    try {
      await mutate(async () => {
        const data = await all()
        let changed = false
        const now = Date.now()
        for (const [authKey, current] of Object.entries(data)) {
          const entry = structuredClone(current)
          let entryChanged = false
          if (entry.oauthFinishing && entry.oauthFinishing.leaseExpiresAt <= now) {
            publishTerminalInEntry(entry, entry.oauthFinishing.oauthState, "exchange_uncertain", now)
            delete entry.oauthFinishing
            delete entry.codeVerifier
            delete entry.callbackGeneration
            delete entry.callbackRedirectUrl
            entryChanged = true
          }
          const flowObsolete =
            !entry.oauthFinishing &&
            (entry.oauthState !== undefined ||
              entry.codeVerifier !== undefined ||
              entry.callbackGeneration !== undefined ||
              entry.callbackRedirectUrl !== undefined) &&
            entry.callbackGeneration !== currentGeneration
          const clientObsolete =
            !entry.oauthFinishing &&
            entry.clientInfo !== undefined &&
            entry.clientCallbackGeneration !== currentGeneration
          if (!flowObsolete && !clientObsolete && !entryChanged) continue
          if (flowObsolete) {
            entryChanged = true
            if (entry.oauthState !== undefined) {
              publishTerminalInEntry(entry, entry.oauthState, "broker_rotated", now)
              entry.revision = crypto.randomUUID()
            }
            delete entry.oauthState
            delete entry.codeVerifier
            delete entry.callbackGeneration
            delete entry.callbackRedirectUrl
          }
          if (clientObsolete) {
            entryChanged = true
            if (entry.tokens && entry.clientInfo && !entry.tokenClientInfo) {
              entry.tokenClientInfo = ClientInfo.parse(entry.clientInfo)
            }
            delete entry.clientInfo
            delete entry.clientCallbackGeneration
            delete entry.clientCallbackRedirectUrl
          }
          if (entryChanged) {
            changed = true
            data[authKey] = Entry.parse(entry)
          }
        }
        if (changed) await Filesystem.writeAtomic(filepath(), JSON.stringify(data, null, 2), 0o600)
      })
    } catch (error) {
      if (isSettled(await all())) return
      throw error
    }
  }

  export async function findOAuthState(
    oauthState: string,
    callbackGeneration: string,
  ): Promise<
    { authKey: string; projectID: string; phase: "pending" | "finishing"; entry: Entry } | undefined
  > {
    for (const [authKey, entry] of Object.entries(await all())) {
      const phase =
        entry.oauthState === oauthState
          ? ("pending" as const)
          : entry.oauthFinishing?.oauthState === oauthState
            ? ("finishing" as const)
            : undefined
      if (!phase || entry.callbackGeneration !== callbackGeneration) continue
      const scope = parseScopedKey(authKey)
      if (!scope) continue
      return { authKey, projectID: scope.projectID, phase, entry }
    }
    return undefined
  }

  export async function getOAuthCallbackTerminal(
    authKey: string,
    oauthState: string,
  ): Promise<OAuthCallbackTerminal | undefined> {
    return (await get(authKey))?.oauthCallbackTerminals?.[oauthState]
  }

  export async function findOAuthCallbackTerminal(
    oauthState: string,
    callbackGeneration: string,
  ): Promise<OAuthCallbackTerminal | undefined> {
    for (const [authKey, entry] of Object.entries(await all())) {
      const terminal = entry.oauthCallbackTerminals?.[oauthState]
      if (!terminal || terminal.callbackGeneration !== callbackGeneration) continue
      if (parseScopedKey(authKey)) return terminal
    }
    return undefined
  }

  export async function publishOAuthCallbackTerminal(
    authKey: string,
    oauthState: string,
    outcome: OAuthCallbackTerminal["outcome"],
    expectedRevision: Revision,
    ownerID: string,
  ): Promise<void> {
    for (let attempt = 0; attempt < EXACT_MUTATION_ATTEMPTS; attempt += 1) {
      await waitForExactMutationRetry(attempt)
      try {
        await updateStore(
          authKey,
          (entry) => {
            const terminal = entry?.oauthCallbackTerminals?.[oauthState]
            if (terminal) {
              if (terminal.outcome === outcome) return entry
              throw new Error(`MCP OAuth callback occurrence already settled as ${terminal.outcome}: ${oauthState}`)
            }
            if (
              !entry ||
              entry.oauthFinishing?.oauthState !== oauthState ||
              entry.oauthFinishing.ownerID !== ownerID ||
              entry.oauthFinishing.leaseExpiresAt <= Date.now()
            ) {
              throw new Error(`MCP OAuth finishing occurrence is not current: ${authKey}`)
            }
            publishTerminalInEntry(entry, oauthState, outcome, Date.now())
            delete entry.oauthFinishing
            delete entry.codeVerifier
            delete entry.callbackGeneration
            delete entry.callbackRedirectUrl
            return entry
          },
          expectedRevision,
          { oauthState, ownerID },
        )
        return
      } catch (error) {
        let current: Entry | undefined
        try {
          current = await get(authKey)
        } catch (readError) {
          if (attempt === EXACT_MUTATION_ATTEMPTS - 1) {
            throw new AggregateError(
              [error, readError],
              `MCP OAuth callback terminal could not be reconciled: ${authKey}`,
            )
          }
          continue
        }
        const terminal = current?.oauthCallbackTerminals?.[oauthState]
        if (terminal?.outcome === outcome) return
        const ownerIsStillExact =
          current?.revision === expectedRevision &&
          current.oauthFinishing?.oauthState === oauthState &&
          current.oauthFinishing.ownerID === ownerID &&
          current.oauthFinishing.leaseExpiresAt > Date.now()
        if (!ownerIsStillExact || attempt === EXACT_MUTATION_ATTEMPTS - 1) throw error
      }
    }
  }

  export async function renewOAuthFinishing(
    authKey: string,
    oauthState: string,
    expectedRevision: Revision,
    ownerID: string,
    leaseExpiresAt: number,
  ): Promise<boolean> {
    if (leaseExpiresAt <= Date.now()) throw new Error("MCP OAuth finishing renewal must extend into the future")
    for (let attempt = 0; attempt < EXACT_MUTATION_ATTEMPTS; attempt += 1) {
      let renewed = false
      await waitForExactMutationRetry(attempt)
      try {
        await updateStore(
          authKey,
          (entry) => {
            const current = entry?.oauthFinishing
            if (
              !entry ||
              !current ||
              current.oauthState !== oauthState ||
              current.ownerID !== ownerID ||
              current.leaseExpiresAt <= Date.now()
            ) {
              return entry
            }
            current.leaseExpiresAt = leaseExpiresAt
            renewed = true
            return entry
          },
          expectedRevision,
          { oauthState, ownerID },
        )
        return renewed
      } catch (error) {
        let current: Entry | undefined
        try {
          current = await get(authKey)
        } catch (readError) {
          if (attempt === EXACT_MUTATION_ATTEMPTS - 1) {
            throw new AggregateError(
              [error, readError],
              `MCP OAuth finishing renewal could not be reconciled: ${authKey}`,
            )
          }
          continue
        }
        if (
          current?.revision === expectedRevision &&
          current.oauthFinishing?.oauthState === oauthState &&
          current.oauthFinishing.ownerID === ownerID &&
          current.oauthFinishing.leaseExpiresAt >= leaseExpiresAt
        ) {
          return true
        }
        const ownerIsStillExact =
          current?.revision === expectedRevision &&
          current.oauthFinishing?.oauthState === oauthState &&
          current.oauthFinishing.ownerID === ownerID &&
          current.oauthFinishing.leaseExpiresAt > Date.now()
        if (!ownerIsStillExact || attempt === EXACT_MUTATION_ATTEMPTS - 1) throw error
      }
    }
    return false
  }

  export async function settleExpiredOAuthFinishing(
    authKey: string,
    oauthState: string,
    expectedRevision: Revision,
  ): Promise<OAuthCallbackTerminal | undefined> {
    const settle = async () => {
      let result: OAuthCallbackTerminal | undefined
      await updateStore(
        authKey,
        (entry) => {
          const existing = entry?.oauthCallbackTerminals?.[oauthState]
          if (existing) {
            result = existing
            return entry
          }
          if (!entry || entry.oauthFinishing?.oauthState !== oauthState) return entry
          const now = Date.now()
          if (entry.oauthFinishing.leaseExpiresAt > now) return entry
          publishTerminalInEntry(entry, oauthState, "exchange_uncertain", now)
          delete entry.oauthFinishing
          delete entry.codeVerifier
          delete entry.callbackGeneration
          delete entry.callbackRedirectUrl
          result = entry.oauthCallbackTerminals?.[oauthState]
          return entry
        },
        expectedRevision,
        "expired",
      )
      return result
    }
    try {
      return await settle()
    } catch (error) {
      const terminal = await getOAuthCallbackTerminal(authKey, oauthState)
      if (terminal) return terminal
      throw error
    }
  }

  export async function getOAuthState(authKey: string): Promise<string | undefined> {
    const entry = await get(authKey)
    return entry?.oauthState
  }

  export async function clearOAuthState(authKey: string, expectedRevision?: Revision): Promise<void> {
    await updateStore(
      authKey,
      (entry) => {
        if (!entry) return
        delete entry.oauthState
        return entry
      },
      expectedRevision,
    )
  }

  /**
   * Spend an OAuth state, exactly once.
   *
   * The comparison and the clear are one read-modify-write inside the
   * cross-process lock, so of any number of callbacks bearing the same state
   * exactly one observes it present and gets `true`. That is what makes an
   * authorization code single-use: a duplicate callback — an identity
   * provider's double redirect, a browser retry, a link prefetcher — cannot
   * drive a second token exchange for a code the first exchange already
   * redeemed, which on a compliant authorization server would revoke the
   * credentials the flow just obtained.
   *
   * Returns false when the state is absent, already spent, or superseded.
   */
  export async function spendOAuthState(
    authKey: string,
    oauthState: string,
    expectedRevision: Revision,
    ownerID: string,
    leaseExpiresAt: number,
  ): Promise<boolean> {
    if (leaseExpiresAt <= Date.now()) throw new Error("MCP OAuth finishing lease must expire in the future")
    let spent = false
    try {
      await updateStore(
        authKey,
        (entry) => {
          if (!entry || entry.oauthState !== oauthState) return entry
          delete entry.oauthState
          entry.oauthFinishing = { oauthState, ownerID, leaseExpiresAt }
          spent = true
          return entry
        },
        expectedRevision,
        "observe",
      )
    } catch (error) {
      const current = await get(authKey)
      if (
        current?.revision === expectedRevision &&
        current.oauthFinishing?.oauthState === oauthState &&
        current.oauthFinishing.ownerID === ownerID
      ) {
        return true
      }
      // A lease that was revoked or a credential that was removed between
      // authorize and callback are both answers to the question this asks —
      // "is this state still current?" — and the answer is no. Letting the
      // store's raw revocation error escape made a stale flow a 500 from an
      // UnknownError where a spent one is a typed 400, for the same fact.
      if (!isLeaseRevokedError(error)) throw error
      return false
    }
    return spent
  }

  function isLeaseRevokedError(error: unknown): boolean {
    return error instanceof store.LeaseRevokedError
  }

  /**
   * Terminalize a rejected OAuth flow in one durable write.
   *
   * State and PKCE verifier are one flow identity. Clearing only the state
   * lets a later lease that dies after writing its new state be reconstructed
   * with the rejected flow's verifier.
   */
  export async function abandonOAuthState(
    authKey: string,
    oauthState: string,
    expectedRevision: Revision,
    outcome: "provider_rejected" | "missing_code",
  ): Promise<boolean> {
    for (let attempt = 0; attempt < EXACT_MUTATION_ATTEMPTS; attempt += 1) {
      let abandoned = false
      await waitForExactMutationRetry(attempt)
      try {
        await updateStore(
          authKey,
          (entry) => {
            const terminal = entry?.oauthCallbackTerminals?.[oauthState]
            if (terminal) {
              abandoned = terminal.outcome === outcome
              return entry
            }
            if (!entry || entry.oauthState !== oauthState) return entry
            publishTerminalInEntry(entry, oauthState, outcome, Date.now())
            delete entry.oauthState
            delete entry.codeVerifier
            delete entry.callbackGeneration
            delete entry.callbackRedirectUrl
            abandoned = true
            return entry
          },
          expectedRevision,
          "observe",
        )
        return abandoned
      } catch (error) {
        let current: Entry | undefined
        try {
          current = await get(authKey)
        } catch (readError) {
          if (attempt === EXACT_MUTATION_ATTEMPTS - 1) {
            throw new AggregateError(
              [error, readError],
              `MCP OAuth callback abandonment could not be reconciled: ${authKey}`,
            )
          }
          continue
        }
        if (current?.oauthCallbackTerminals?.[oauthState]?.outcome === outcome) return true
        const ownerIsStillExact = current?.revision === expectedRevision && current.oauthState === oauthState
        if (!ownerIsStillExact || attempt === EXACT_MUTATION_ATTEMPTS - 1) throw error
      }
    }
    return false
  }

  export async function clearOAuthStateIfOwned(authKey: string, expectedRevision: Revision): Promise<boolean> {
    if ((await revision(authKey)) !== expectedRevision) return false
    try {
      await clearOAuthState(authKey, expectedRevision)
      return true
    } catch (error) {
      if ((await revision(authKey)) !== expectedRevision) return false
      throw error
    }
  }

  /**
   * Check if stored tokens are expired.
   * Returns null if no tokens exist, false if no expiry or not expired, true if expired.
   */
  export async function isTokenExpired(authKey: string): Promise<boolean | null> {
    const entry = await get(authKey)
    if (!entry?.tokens) return null
    if (entry.tokens.expiresAt === undefined) return false
    return entry.tokens.expiresAt <= Date.now() / 1000
  }
}
