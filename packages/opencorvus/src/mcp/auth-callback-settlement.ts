import { Filesystem } from "../util/filesystem"
import { ClientInfo, Entry, type OAuthCallbackTerminal } from "./auth-schema"
import {
  all, EXACT_MUTATION_ATTEMPTS, filepath, get, mutate, parseScopedKey, publishTerminalInEntry,
  type Revision, updateStore, waitForExactMutationRetry,
} from "./auth-store"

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
