import { createSignal } from "solid-js"
import type { GlobalWelcomeSuggestionsGetResponse } from "@opencorvus-ai/sdk"
import {
  apiJson,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  serverSettledRequest,
  type ApiAuthority,
} from "./api"

export type WelcomeSuggestionsPayload = GlobalWelcomeSuggestionsGetResponse
export type WelcomeSuggestionItem = WelcomeSuggestionsPayload["items"][number]
export type WelcomeSuggestionLaunchMode = WelcomeSuggestionItem["launchMode"]

function recoveryDeadline(payload: WelcomeSuggestionsPayload) {
  if (!payload.stale || !payload.hasPersonalizationSignal) return
  switch (payload.refreshState) {
    case "backoff": return payload.nextRetryAt
    case "refreshing":
    case "leased": return payload.leaseExpiresAt
    case "idle": return
  }
}

async function fetchWelcomeSuggestions(options: {
  directory?: string
  locale: string
  launchMode?: WelcomeSuggestionLaunchMode
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<WelcomeSuggestionsPayload> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const params = new URLSearchParams()
  const dir = options.directory?.trim()
  if (dir) params.set("directory", dir)
  if (options.locale) params.set("locale", options.locale)
  if (options.launchMode) params.set("launchMode", options.launchMode)
  const query = params.size > 0 ? `?${params.toString()}` : ""
  return apiJson<WelcomeSuggestionsPayload>(`global/welcome-suggestions${query}`, {
    authority,
    signal: options.signal,
  })
}

export async function refreshWelcomeSuggestions(options: {
  directory?: string
  locale: string
  launchMode?: WelcomeSuggestionLaunchMode
  force?: boolean
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<WelcomeSuggestionsPayload> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const dir = options.directory?.trim()
  return apiJson<WelcomeSuggestionsPayload>(
    "global/welcome-suggestions/refresh",
    serverSettledRequest({
      authority,
      signal: options.signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(dir ? { directory: dir } : {}),
        locale: options.locale,
        ...(options.launchMode ? { launchMode: options.launchMode } : {}),
        ...(options.force ? { force: true } : {}),
      }),
    }),
  )
}

interface SuggestionOwner {
  authority: ApiAuthority
  directory: string
  selectionEpoch: number
  locale: string
  launchMode: WelcomeSuggestionLaunchMode
  active: boolean
}

/** Each memoized owner represents one selection, including a return to the same project. */
export function createWelcomeSuggestionsController(
  suggestionOwner: () => SuggestionOwner,
  canHotSwapSuggestions: () => boolean,
) {
  let suggestionRequest: AbortController | undefined
  type SuggestionState = {
    owner: SuggestionOwner
    accepted?: WelcomeSuggestionsPayload
    deferred?: WelcomeSuggestionsPayload
    loading: boolean
    failure?: { error: unknown }
  }
  const [suggestionState, setSuggestionState] = createSignal<SuggestionState>()
  const suggestions = () => {
    const state = suggestionState()
    return state && state.owner === suggestionOwner() ? state : undefined
  }

  const flushDeferredSuggestions = () => {
    const state = suggestions()
    if (!state?.deferred || !canHotSwapSuggestions()) return
    setSuggestionState({ ...state, accepted: state.deferred, deferred: undefined })
  }

  async function loadSuggestions(owner: SuggestionOwner, reason: "initial" | "manual" | "recovery") {
    suggestionRequest?.abort()
    const request = new AbortController()
    suggestionRequest = request
    const owns = () => !request.signal.aborted && owner.active && owner === suggestionOwner() && isApiAuthorityCurrent(owner.authority)
    const options = { ...owner, signal: request.signal }
    const manual = reason === "manual"
    const scheduleRecovery = (payload: WelcomeSuggestionsPayload) => {
      // An initial read or refresh may spend one retry. A retry cannot rearm itself.
      if (reason === "recovery") return
      const deadline = recoveryDeadline(payload)
      if (deadline === undefined) return
      const timer = setTimeout(() => {
        if (owns()) void loadSuggestions(owner, "recovery")
      }, Math.max(0, deadline - Date.now()))
      request.signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
    }
    let accepted = reason === "initial" ? undefined : suggestions()?.accepted
    setSuggestionState({ owner, accepted, loading: true })
    try {
      if (reason === "initial") {
        accepted = await fetchWelcomeSuggestions(options)
        if (!owns()) return
        const refresh = accepted.stale && accepted.hasPersonalizationSignal && accepted.refreshState === "idle"
        setSuggestionState({ owner, accepted, loading: refresh })
        if (!refresh) return scheduleRecovery(accepted)
      }
      const next = await refreshWelcomeSuggestions({ ...options, force: manual })
      if (!owns()) return
      setSuggestionState(
        manual || canHotSwapSuggestions()
          ? { owner, accepted: next, loading: false }
          : { owner, accepted, deferred: next, loading: false },
      )
      scheduleRecovery(next)
    } catch (error) {
      if (owns()) setSuggestionState({ owner, accepted, loading: false, failure: { error } })
    }
  }

  function retire() {
    suggestionRequest?.abort()
    suggestionRequest = undefined
    setSuggestionState(undefined)
  }

  return {
    suggestions,
    flushDeferredSuggestions,
    retire,
    load(manual = false) {
      const owner = suggestionOwner()
      if (owner.active && !suggestions()?.loading) return loadSuggestions(owner, manual ? "manual" : "initial")
    },
  }
}
