import type { DocumentSymbol } from "./document-symbols"

export interface MarkdownPreviewSectionAnchor {
  fragment: string
  depth: number
  label: string
}

/**
 * Resolve the single active Markdown preview heading fragment using strict
 * precedence: active Preview Find hit -> explicit outline jump -> scroll anchor.
 */
export function resolveMarkdownPreviewActiveFragment(input: {
  findMatchFragment?: string
  explicitFragment?: string
  scrollFragment?: string
  availableFragments: readonly string[]
}): string | undefined {
  if (input.findMatchFragment && input.availableFragments.includes(input.findMatchFragment)) {
    return input.findMatchFragment
  }
  if (input.explicitFragment && input.availableFragments.includes(input.explicitFragment)) {
    return input.explicitFragment
  }
  if (input.scrollFragment && input.availableFragments.includes(input.scrollFragment)) {
    return input.scrollFragment
  }
  return input.availableFragments[0]
}

/**
 * Map a rendered Markdown preview section fragment to its authoritative source
 * heading symbol so breadcrumb, line badge, and clipboard copy share one target.
 */
export function resolveMarkdownSectionHeading(
  fragment: string | undefined,
  sections: readonly MarkdownPreviewSectionAnchor[] | undefined,
  symbols: readonly DocumentSymbol[],
): DocumentSymbol | undefined {
  if (!fragment || !sections?.length) return undefined
  const index = sections.findIndex((section) => section.fragment === fragment)
  if (index < 0) return undefined
  const section = sections[index]!
  const headings = symbols.filter((symbol) => symbol.kind === "heading")
  if (headings.length === sections.length) return headings[index]
  return (
    headings.find((symbol) => symbol.depth === section.depth && symbol.name.trim() === section.label.trim()) ??
    headings[index]
  )
}

/**
 * Resolve the source line to align the CodeMirror selection to when an explicit
 * Contents/outline jump is triggered while Markdown Split view is active.
 */
export function resolveMarkdownSplitOutlineTargetLine(input: {
  splitVisible: boolean
  fragment: string | undefined
  sections: readonly MarkdownPreviewSectionAnchor[] | undefined
  symbols: readonly DocumentSymbol[]
}): number | undefined {
  if (!input.splitVisible) return undefined
  return resolveMarkdownSectionHeading(input.fragment, input.sections, input.symbols)?.line
}
