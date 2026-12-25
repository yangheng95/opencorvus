import { sleepAbortable } from "@/util/abort"
import { Entry, Tokens, ClientInfo, type RefreshSnapshot } from "./auth-schema"
import {
  EXACT_MUTATION_ATTEMPTS,
  type Revision,
  get,
  sameFact,
  waitForExactMutationRetry,
  updateStore,
} from "./auth-store"

export class RefreshExchangeUncertainError extends Error {
  override readonly name = "RefreshExchangeUncertainError"
  constructor() {
    super("MCP OAuth refresh outcome is uncertain. Reauthorization is required.")
  }
}

/** Only the selected generation can spend its refresh grant. Peers observe
 * the committed successor, never a second request after a lost response. */
export async function claimRefresh(
  authKey: string,
  revision: Revision,
  input: RefreshSnapshot,
  timeout: number,
  signal?: AbortSignal,
): Promise<{ ownerID: string } | { committed: Entry }> {
  const ownerID = crypto.randomUUID()
  const generation = input.generation ?? ""
  let observed: Entry | undefined
  await updateStore(
    authKey,
    (entry) => {
      signal?.throwIfAborted()
      if (!entry?.tokens || !sameFact(entry.tokenClientInfo ?? entry.clientInfo, input.clientInfo)) {
        throw new Error("MCP OAuth refresh client changed")
      }
      if ((entry.tokenGeneration ?? "") !== generation || entry.refreshExchange) {
        observed = entry
        return entry
      }
      if (!sameFact(entry.tokens, Tokens.parse(input.tokens))) throw new Error("MCP OAuth refresh input changed")
      entry.refreshExchange = { ownerID, deadline: Date.now() + timeout, outcome: "exchanging" }
      return entry
    },
    revision,
  )
  if (!observed) return { ownerID }
  for (;;) {
    if (
      observed?.revision !== revision ||
      !observed.tokens ||
      !sameFact(observed.tokenClientInfo ?? observed.clientInfo, input.clientInfo)
    ) {
      throw new Error("MCP OAuth credentials changed during refresh")
    }
    if (observed.refreshedFrom === generation) return { committed: observed }
    const claim = observed.refreshExchange
    if ((observed.tokenGeneration ?? "") !== generation || !claim) throw new Error("MCP OAuth refresh was superseded")
    if (claim.outcome === "uncertain" || claim.deadline <= Date.now()) throw new RefreshExchangeUncertainError()
    await sleepAbortable(40, signal)
    signal?.throwIfAborted()
    observed = await get(authKey)
  }
}

export async function finishFailedRefresh(authKey: string, revision: Revision, ownerID: string, uncertain: boolean) {
  await updateStore(
    authKey,
    (entry) => {
      if (entry?.refreshExchange?.ownerID === ownerID) {
        if (uncertain) entry.refreshExchange.outcome = "uncertain"
        else delete entry.refreshExchange
      }
      return entry
    },
    revision,
  )
}

export async function updateTokens(
  authKey: string,
  tokens: Tokens,
  serverUrl?: string,
  expectedRevision?: Revision,
  credentialIdentity?: string,
  finishing?: { oauthState: string; ownerID: string },
  expectedRefresh?: RefreshSnapshot,
): Promise<void> {
  const tokenGeneration = crypto.randomUUID()
  const committedTokens = Tokens.required({ issuer: true }).parse(tokens)
  let target:
    | {
        tokenClientInfo: ClientInfo | undefined
        serverUrl: string | undefined
        credentialIdentity: string | undefined
      }
    | undefined
  for (let attempt = 0; attempt < EXACT_MUTATION_ATTEMPTS; attempt += 1) {
    await waitForExactMutationRetry(attempt)
    try {
      await updateStore(
        authKey,
        (entry) => {
          if (finishing) {
            const occurrence = entry?.oauthFinishing
            if (
              !occurrence ||
              occurrence.oauthState !== finishing.oauthState ||
              occurrence.ownerID !== finishing.ownerID ||
              occurrence.leaseExpiresAt <= Date.now()
            ) {
              throw new Error(`MCP OAuth finishing occurrence is not current: ${authKey}`)
            }
          } else if (expectedRefresh) {
            const currentRefreshClient =
              entry?.tokens && entry.tokenClientInfo ? entry.tokenClientInfo : entry?.clientInfo
            if (
              entry?.tokenGeneration !== expectedRefresh.generation ||
              entry?.refreshExchange?.ownerID !== expectedRefresh.ownerID ||
              !sameFact(entry?.tokens, Tokens.parse(expectedRefresh.tokens)) ||
              !sameFact(currentRefreshClient, expectedRefresh.clientInfo)
            ) {
              throw new Error(`MCP OAuth refresh input changed before token commit: ${authKey}`)
            }
          }
          target = {
            tokenClientInfo: expectedRefresh
              ? expectedRefresh.clientInfo
              : entry?.clientInfo
                ? ClientInfo.parse(entry.clientInfo)
                : entry?.tokenClientInfo
                  ? ClientInfo.parse(entry.tokenClientInfo)
                  : undefined,
            serverUrl: serverUrl ?? entry?.serverUrl,
            credentialIdentity: credentialIdentity ?? entry?.credentialIdentity,
          }
          if (target.tokenClientInfo)
            target.tokenClientInfo = ClientInfo.required({ issuer: true }).parse(target.tokenClientInfo)
          return {
            ...(entry ? { ...entry, staticCredential: undefined } : {}),
            tokens: committedTokens,
            tokenGeneration,
            refreshedFrom: expectedRefresh ? (expectedRefresh.generation ?? "") : undefined,
            refreshExchange: undefined,
            ...(target.tokenClientInfo ? { tokenClientInfo: target.tokenClientInfo } : {}),
            ...(serverUrl ? { serverUrl } : {}),
            ...(credentialIdentity ? { credentialIdentity } : {}),
          }
        },
        expectedRevision,
        finishing,
      )
      return
    } catch (error) {
      let current: Entry | undefined
      try {
        current = await get(authKey)
      } catch (readError) {
        if (attempt === EXACT_MUTATION_ATTEMPTS - 1) {
          throw new AggregateError([error, readError], `MCP OAuth token commit could not be reconciled: ${authKey}`)
        }
        continue
      }
      const revisionIsExact = expectedRevision !== undefined && current?.revision === expectedRevision
      const finishingIsExact =
        finishing !== undefined &&
        current?.oauthFinishing?.oauthState === finishing.oauthState &&
        current.oauthFinishing.ownerID === finishing.ownerID &&
        current.oauthFinishing.leaseExpiresAt > Date.now()
      const currentRefreshClient =
        current?.tokens && current.tokenClientInfo ? current.tokenClientInfo : current?.clientInfo
      const refreshInputIsExact =
        expectedRefresh !== undefined &&
        current?.tokenGeneration === expectedRefresh.generation &&
        current?.refreshExchange?.ownerID === expectedRefresh.ownerID &&
        sameFact(current?.tokens, expectedRefresh.tokens) &&
        sameFact(currentRefreshClient, expectedRefresh.clientInfo)
      const credentialInputIsExact =
        (!serverUrl || current?.serverUrl === serverUrl) &&
        (!credentialIdentity || current?.credentialIdentity === credentialIdentity)
      if (
        target &&
        current &&
        revisionIsExact &&
        (finishing === undefined || finishingIsExact) &&
        current.tokenGeneration === tokenGeneration &&
        sameFact(current.tokens, committedTokens) &&
        sameFact(current.tokenClientInfo, target.tokenClientInfo) &&
        current.serverUrl === target.serverUrl &&
        current.credentialIdentity === target.credentialIdentity &&
        current.staticCredential === undefined
      ) {
        return
      }
      const inputIsStillExact = revisionIsExact && credentialInputIsExact && (finishingIsExact || refreshInputIsExact)
      if (!inputIsStillExact || attempt === EXACT_MUTATION_ATTEMPTS - 1) throw error
    }
  }
}
