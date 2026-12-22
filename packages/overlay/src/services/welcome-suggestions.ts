import { createSignal } from "solid-js"
import type { LucideIconName } from "../components/ui/Icon.lucide"
import {
  apiJson,
  isApiAuthorityCurrent,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  serverSettledRequest,
  type ApiAuthority,
} from "./api"

export type WelcomeSuggestionLaunchMode = "work" | "code" | "mission"
export type WelcomeSuggestionCategory = "continue" | "personalized" | "starter"

export interface WelcomeSuggestionItem {
  id: string
  category: WelcomeSuggestionCategory
  icon: LucideIconName
  label: string
  prompt: string
  launchMode: WelcomeSuggestionLaunchMode
}

export interface WelcomeSuggestionsPayload {
  scope: "project" | "global"
  locale: "zh-CN" | "en-US"
  source: "personalized" | "starter"
  stale: boolean
  hasPersonalizationSignal: boolean
  updatedAt: number | null
  items: WelcomeSuggestionItem[]
}

export async function fetchWelcomeSuggestions(options: {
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

  async function loadSuggestions(owner: SuggestionOwner, manual: boolean) {
    suggestionRequest?.abort()
    const request = new AbortController()
    suggestionRequest = request
    const owns = () => !request.signal.aborted && owner === suggestionOwner() && isApiAuthorityCurrent(owner.authority)
    const options = { ...owner, signal: request.signal }
    let accepted = manual ? suggestions()?.accepted : undefined
    setSuggestionState({ owner, accepted, loading: true })
    try {
      if (!manual) {
        accepted = await fetchWelcomeSuggestions(options)
        if (!owns()) return
        const refresh = accepted.stale && accepted.hasPersonalizationSignal
        setSuggestionState({ owner, accepted, loading: refresh })
        if (!refresh) return
      }
      const next = await refreshWelcomeSuggestions({ ...options, force: manual })
      if (!owns()) return
      setSuggestionState(
        manual || canHotSwapSuggestions()
          ? { owner, accepted: next, loading: false }
          : { owner, accepted, deferred: next, loading: false },
      )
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
      if (owner.active && !suggestions()?.loading) return loadSuggestions(owner, manual)
    },
  }
}
