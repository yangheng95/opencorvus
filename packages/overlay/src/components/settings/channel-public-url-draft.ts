import { setUnsavedExitGuardState } from "../../services/unsaved-exit-guard"

const MAX_EPHEMERAL_CHANNEL_PUBLIC_URL_DRAFTS = 64

const ephemeralChannelPublicUrlDrafts = new Map<string, string>()

function syncChannelPublicUrlExitGuard(): void {
  setUnsavedExitGuardState("settings:channel-public-url", ephemeralChannelPublicUrlDrafts.size > 0)
}

function pruneDrafts(): void {
  while (ephemeralChannelPublicUrlDrafts.size > MAX_EPHEMERAL_CHANNEL_PUBLIC_URL_DRAFTS) {
    const oldest = ephemeralChannelPublicUrlDrafts.keys().next().value
    if (oldest === undefined) break
    ephemeralChannelPublicUrlDrafts.delete(oldest)
  }
}

/**
 * Read a scoped unsaved Channel public base URL draft preserved across Settings
 * page switches within the same server authority and project directory (R7-03).
 */
export function readEphemeralChannelPublicUrlDraft(scopeKey: string, savedUrl: string): string | undefined {
  const key = scopeKey.trim()
  if (!key) return undefined
  const cached = ephemeralChannelPublicUrlDrafts.get(key)
  if (cached === undefined) return undefined
  if (cached.trim() === savedUrl.trim()) {
    ephemeralChannelPublicUrlDrafts.delete(key)
    syncChannelPublicUrlExitGuard()
    return undefined
  }
  return cached
}

/**
 * Persist or clear a scoped unsaved Channel public base URL draft.
 */
export function writeEphemeralChannelPublicUrlDraft(
  scopeKey: string,
  draft: string | undefined,
  savedUrl: string,
): void {
  const key = scopeKey.trim()
  if (!key) return
  if (draft === undefined || draft.trim() === savedUrl.trim()) {
    ephemeralChannelPublicUrlDrafts.delete(key)
    syncChannelPublicUrlExitGuard()
    return
  }
  ephemeralChannelPublicUrlDrafts.delete(key)
  ephemeralChannelPublicUrlDrafts.set(key, draft)
  pruneDrafts()
  syncChannelPublicUrlExitGuard()
}

export function clearEphemeralChannelPublicUrlDraft(scopeKey: string): void {
  const key = scopeKey.trim()
  if (!key) return
  ephemeralChannelPublicUrlDrafts.delete(key)
  syncChannelPublicUrlExitGuard()
}

export function resetEphemeralChannelPublicUrlDraftsForTest(): void {
  ephemeralChannelPublicUrlDrafts.clear()
  syncChannelPublicUrlExitGuard()
}
