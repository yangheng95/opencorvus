import type { IconName } from "../components/ui/Icon"
import { fileIconName } from "./file-icon"

const RENDERER_ICON_MAP: Readonly<Record<string, IconName>> = {
  "dashboard@1": "gauge",
  "chart@1": "usage-metrics",
  "candlestick@1": "usage-metrics",
  "table@1": "file-spreadsheet",
  "spreadsheet@1": "file-spreadsheet",
  "diagram@1": "workflow",
  "network@1": "config-network",
  "tree@1": "config-expert-squad-details",
  "timeline@1": "calendar",
  "notebook@1": "file-code",
  "code@1": "file-code",
  "diff@1": "git-compare",
  "presentation@1": "presentation",
  "document@1": "file-document",
  "map@1": "avatar-planner",
  "model3d@1": "file-model",
  "terminal@1": "file-terminal",
  "media@1": "file-image",
}

/**
 * Resolve a distinct right-dock tab icon from the interactive artifact's
 * renderer identity first, falling back to filename-based file icons for
 * file previews or untyped payloads.
 */
export function interactiveArtifactIconName(renderer: string | undefined, title: string): IconName {
  if (renderer && Object.prototype.hasOwnProperty.call(RENDERER_ICON_MAP, renderer)) {
    return RENDERER_ICON_MAP[renderer]!
  }
  return fileIconName(title)
}

function commonWordPrefixLength(titles: readonly string[]): number {
  if (titles.length < 2) return 0
  const first = titles[0]!
  let maxLen = first.length
  for (let i = 1; i < titles.length; i++) {
    const current = titles[i]!
    let j = 0
    const limit = Math.min(maxLen, current.length)
    while (j < limit && first[j] === current[j]) j += 1
    maxLen = j
    if (maxLen === 0) return 0
  }
  // Trim back to a clean separator/word boundary so we never slice inside a word.
  const prefix = first.slice(0, maxLen)
  const boundary = /[\s·:\-–—/|]+$/.exec(prefix)
  if (boundary) return prefix.length
  const lastSep = prefix.search(/[\s·:\-–—/|]+[^\s·:\-–—/|]*$/)
  if (lastSep <= 0) return 0
  const trimmed = prefix.slice(0, lastSep)
  const tailSep = prefix.slice(lastSep).match(/^[\s·:\-–—/|]+/)?.[0] ?? ""
  return trimmed.length + tailSep.length
}

/**
 * When multiple open right-dock artifact tabs share a common leading prefix
 * (e.g. "CT chart · Regional..." / "CT tree · Regional..."), strip that shared
 * prefix for the compact tab strip label so adjacent tabs stay distinguishable
 * even at 150% zoom while tooltips and switchers keep the full user title.
 */
export function disambiguateArtifactTabTitles(
  entries: readonly { readonly tabID: string; readonly title: string }[],
): ReadonlyMap<string, string> {
  const result = new Map<string, string>()
  if (entries.length < 2) {
    for (const entry of entries) result.set(entry.tabID, entry.title)
    return result
  }
  const normalized = entries.map((entry) => ({
    tabID: entry.tabID,
    title: entry.title.trim(),
  }))
  const prefixLen = commonWordPrefixLength(normalized.map((entry) => entry.title))
  for (const entry of normalized) {
    if (prefixLen >= 2) {
      const stripped = entry.title.slice(prefixLen).trim()
      if (stripped.length >= 2) {
        result.set(entry.tabID, stripped)
        continue
      }
    }
    result.set(entry.tabID, entry.title)
  }
  return result
}
