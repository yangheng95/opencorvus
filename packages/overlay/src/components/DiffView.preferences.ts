import { createSignal } from "solid-js"

const DIFF_VIEW_MODE_STORAGE_KEY = "opencorvus.diff.viewMode"
const DIFF_IGNORE_WHITESPACE_STORAGE_KEY = "opencorvus.diff.ignoreWhitespace"
const DIFF_WORD_WRAP_STORAGE_KEY = "opencorvus.diff.wordWrap"

function readStoredDiffViewMode(): "unified" | "split" {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(DIFF_VIEW_MODE_STORAGE_KEY) : null
    return raw === "split" ? "split" : "unified"
  } catch {
    return "unified"
  }
}

function readStoredDiffIgnoreWhitespace(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(DIFF_IGNORE_WHITESPACE_STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

function readStoredDiffWordWrap(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem(DIFF_WORD_WRAP_STORAGE_KEY) !== "0"
  } catch {
    return true
  }
}

const [sharedDiffViewMode, setSharedDiffViewModeSignal] = createSignal<"unified" | "split">(readStoredDiffViewMode())
const [sharedDiffIgnoreWhitespace, setSharedDiffIgnoreWhitespaceSignal] = createSignal<boolean>(
  readStoredDiffIgnoreWhitespace(),
)
const [sharedDiffWordWrap, setSharedDiffWordWrapSignal] = createSignal<boolean>(readStoredDiffWordWrap())

export { sharedDiffViewMode, sharedDiffIgnoreWhitespace, sharedDiffWordWrap }

export function setSharedDiffViewMode(mode: "unified" | "split"): void {
  setSharedDiffViewModeSignal(mode)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DIFF_VIEW_MODE_STORAGE_KEY, mode)
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function setSharedDiffIgnoreWhitespace(ignore: boolean): void {
  setSharedDiffIgnoreWhitespaceSignal(ignore)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DIFF_IGNORE_WHITESPACE_STORAGE_KEY, ignore ? "1" : "0")
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function setSharedDiffWordWrap(wrap: boolean): void {
  setSharedDiffWordWrapSignal(wrap)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DIFF_WORD_WRAP_STORAGE_KEY, wrap ? "1" : "0")
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
