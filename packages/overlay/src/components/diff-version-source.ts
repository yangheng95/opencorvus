/**
 * Pure version-text completeness and identity helpers for Git diff search and
 * version download (Slice CL-01). Ensures the "Find in version text" reader and
 * "Download version text" button consume verified full-file sides instead of
 * default 3-line-context diff hunks.
 */

export type DiffVersionSides = {
  before: string
  after: string
}

export type DiffVersionLoadState =
  | { status: "idle" }
  | { status: "loading"; requestKey: string }
  | { status: "ready"; requestKey: string; sides: DiffVersionSides }
  | { status: "unavailable"; requestKey: string; cause?: unknown }

export interface ResolvedVersionReaderState {
  ready: boolean
  loading: boolean
  unavailable: boolean
  canDownload: boolean
  canSearch: boolean
  text: string
  cause?: unknown
}

export function diffVersionRequestKey(input: {
  directory?: string
  mode?: string
  file?: string
  patch?: string
}): string {
  return JSON.stringify([
    input.directory?.trim() ?? "",
    input.mode ?? "",
    input.file ?? "",
    input.patch ?? "",
  ])
}

/**
 * Resolve what the version reader modal should display and whether search /
 * download actions are authorized. When `requiresFullLoad` is true (Git diffs
 * whose list payload carries only 3-line hunks), search and download remain
 * unavailable until verified full sides arrive for the exact current requestKey.
 */
export function resolveVersionReaderState(input: {
  requiresFullLoad: boolean
  requestKey: string
  loadState: DiffVersionLoadState
  fallbackBefore: string
  fallbackAfter: string
  side: "before" | "after"
}): ResolvedVersionReaderState {
  if (!input.requiresFullLoad) {
    const text = input.side === "before" ? input.fallbackBefore : input.fallbackAfter
    return {
      ready: true,
      loading: false,
      unavailable: false,
      canDownload: true,
      canSearch: true,
      text,
    }
  }
  if (input.loadState.status === "ready" && input.loadState.requestKey === input.requestKey) {
    const text = input.side === "before" ? input.loadState.sides.before : input.loadState.sides.after
    return {
      ready: true,
      loading: false,
      unavailable: false,
      canDownload: true,
      canSearch: true,
      text,
    }
  }
  if (input.loadState.status === "unavailable" && input.loadState.requestKey === input.requestKey) {
    return {
      ready: false,
      loading: false,
      unavailable: true,
      canDownload: false,
      canSearch: false,
      text: "",
      cause: input.loadState.cause,
    }
  }
  return {
    ready: false,
    loading: true,
    unavailable: false,
    canDownload: false,
    canSearch: false,
    text: "",
  }
}
