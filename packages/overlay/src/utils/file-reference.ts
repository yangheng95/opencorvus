// ── Cited file locations (`path:line[:column]`, `path:line-end`, `path#Lline[-Lend]`, `path:Lline[-Lend]`) ──
//
// Agents cite source locations the way every terminal and compiler does:
// `src/engine/pipeline.ts:42`. The renderer used to throw the location half
// away and open the file at the top, so a citation click landed nowhere near
// the cited code. Parsing lives here — free of `marked`, i18n and DOM imports —
// so the markdown renderer, the click delegation in `main.tsx` and the unit
// tests all agree on exactly one grammar.

import type { SourceFileRange } from "@opencorvus-ai/sdk"

/** Attribute carrying the cited path on a rendered codespan reference. */
export const FILE_REFERENCE_PATH_ATTRIBUTE = "data-file-path"
/** Attribute carrying the cited path on a rendered markdown link. */
export const PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE = "data-project-file-path"
/** Original encoded destination for a document-owned relative link. */
export const MARKDOWN_FILE_HREF_ATTRIBUTE = "data-markdown-file-href"
const FILE_REFERENCE_LINE_ATTRIBUTE = "data-file-line"
const FILE_REFERENCE_END_LINE_ATTRIBUTE = "data-file-end-line"
const FILE_REFERENCE_COLUMN_ATTRIBUTE = "data-file-column"
const FILE_REFERENCE_MARKDOWN_SECTION_ATTRIBUTE = "data-file-markdown-section"
const FILE_REFERENCE_WORKBENCH_ONLY_ATTRIBUTE = "data-file-workbench-only"

// Lazy path half plus an anchored numeric tail, so a Windows drive letter
// (`C:\repo\a.ts`) is never mistaken for a location separator: the tail must
// run to the end of the string as digits.
// Numeric colon ranges also retain the EN DASH used in authored prose.
const LOCATION_SUFFIX_RE = /^(.+?)(?::(\d+)(?::(\d+)|[-–](\d+))?|[:#]L(\d+)(?:-L(\d+))?)$/

export interface FileReferenceLocation {
  line: number
  endLine?: number
  column?: number
}

export interface FileReference extends Partial<FileReferenceLocation> {
  path: string
  markdownSection?: string
  workbenchOnly?: true
}

export interface FileDocumentPosition {
  scrollTop: number
  linkOffset: number
  linkIndex: number
  linkPath: string
  linkLabel: string | null
}

const fileLinkSelector = `a[${FILE_REFERENCE_PATH_ATTRIBUTE}], a[${PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE}]`

export function captureFileDocumentPosition(preview: HTMLElement, link: HTMLElement, path: string): FileDocumentPosition {
  return {
    scrollTop: preview.scrollTop,
    linkOffset: link.getBoundingClientRect().top - preview.getBoundingClientRect().top,
    linkIndex: Array.from(preview.querySelectorAll(fileLinkSelector)).indexOf(link),
    linkPath: path,
    linkLabel: link.textContent,
  }
}

export function restoreFileDocumentPosition(preview: HTMLElement, position: FileDocumentPosition): void {
  const link = preview.querySelectorAll<HTMLAnchorElement>(fileLinkSelector)[position.linkIndex]
  const attribute = link?.hasAttribute(FILE_REFERENCE_PATH_ATTRIBUTE)
    ? FILE_REFERENCE_PATH_ATTRIBUTE : PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE
  if (link?.getAttribute(attribute) === position.linkPath &&
      link.textContent === position.linkLabel) {
    preview.scrollTop += link.getBoundingClientRect().top - preview.getBoundingClientRect().top - position.linkOffset
    link.focus({ preventScroll: true })
    return
  }
  preview.scrollTop = position.scrollTop
  preview.focus({ preventScroll: true })
}

export type FileRevealLocation = SourceFileRange | { markdownSection: string }

function positiveLineNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

/**
 * Split a cited reference into its path and optional 1-based location. Text
 * without a well-formed trailing location is returned unchanged as the path —
 * a reference is never rejected just because it has no line number.
 */
export function parseFileReference(raw: string, mode: "citation" | "quick-open" = "citation"): FileReference {
  const text = String(raw ?? "").trim()
  const match = text.match(LOCATION_SUFFIX_RE)
  if (!match) return { path: text }
  // Keep a file searchable while entering numeric coordinates such as :0:5.
  // Literal citations must instead retain the entire malformed suffix.
  const editingPoint = mode === "quick-open" && match[2] !== undefined && match[4] === undefined
  const line = positiveLineNumber(match[2] ?? match[5])
  if (line === undefined) return { path: editingPoint ? match[1]! : text }
  const column = positiveLineNumber(match[3])
  if (match[3] !== undefined && column === undefined && !editingPoint) return { path: text }
  const rawEndLine = match[4] ?? match[6]
  const endLine = positiveLineNumber(rawEndLine)
  if (rawEndLine !== undefined && (endLine === undefined || endLine < line)) return { path: text }
  return {
    path: match[1]!,
    line,
    ...(endLine === undefined ? {} : { endLine }),
    ...(column === undefined ? {} : { column }),
  }
}

/**
 * Convert a cited location into the canonical inclusive editor range. A single
 * line collapses onto itself; a cited range retains its supplied end.
 */
export function fileReferenceRange(
  reference: Partial<FileReferenceLocation> | undefined,
): SourceFileRange | undefined {
  const line = reference?.line
  if (line === undefined || !Number.isSafeInteger(line) || line < 1) return undefined
  const endLine = reference?.endLine ?? line
  if (!Number.isSafeInteger(endLine) || endLine < line) return undefined
  if (reference?.column !== undefined && endLine !== line) return undefined
  return {
    startLine: line,
    endLine,
    ...(reference?.column === undefined ? {} : { startColumn: reference.column }),
  }
}

export function fileReferenceReveal(reference?: Partial<FileReference>): FileRevealLocation | undefined {
  if (reference?.markdownSection) return { markdownSection: reference.markdownSection }
  return fileReferenceRange(reference)
}

/** Serialise a reference into HTML attributes for the delegated click handler. */
export function fileReferenceHtmlAttributes(
  pathAttribute: string,
  reference: FileReference,
  escape: (value: string) => string,
): string {
  const attributes = [`${pathAttribute}="${escape(reference.path)}"`]
  if (reference.line !== undefined) attributes.push(`${FILE_REFERENCE_LINE_ATTRIBUTE}="${reference.line}"`)
  if (reference.endLine !== undefined) attributes.push(`${FILE_REFERENCE_END_LINE_ATTRIBUTE}="${reference.endLine}"`)
  if (reference.column !== undefined) attributes.push(`${FILE_REFERENCE_COLUMN_ATTRIBUTE}="${reference.column}"`)
  if (reference.markdownSection) {
    attributes.push(`${FILE_REFERENCE_MARKDOWN_SECTION_ATTRIBUTE}="${escape(reference.markdownSection)}"`)
  }
  if (reference.workbenchOnly) attributes.push(FILE_REFERENCE_WORKBENCH_ONLY_ATTRIBUTE)
  return ` ${attributes.join(" ")}`
}

/** Read back a reference the renderer serialised onto an element. */
export function elementFileReference(element: Element, pathAttribute: string): FileReference | null {
  const path = element.getAttribute(pathAttribute)
  if (!path?.trim()) return null
  const line = positiveLineNumber(element.getAttribute(FILE_REFERENCE_LINE_ATTRIBUTE) ?? undefined)
  const rawEndLine = element.getAttribute(FILE_REFERENCE_END_LINE_ATTRIBUTE)
  const endLine = positiveLineNumber(rawEndLine ?? undefined)
  const column = positiveLineNumber(element.getAttribute(FILE_REFERENCE_COLUMN_ATTRIBUTE) ?? undefined)
  const markdownSection = element.getAttribute(FILE_REFERENCE_MARKDOWN_SECTION_ATTRIBUTE)
  const workbenchOnly = element.hasAttribute(FILE_REFERENCE_WORKBENCH_ONLY_ATTRIBUTE)
  if (rawEndLine !== null && (line === undefined || endLine === undefined || endLine < line)) return null
  if (column !== undefined && endLine !== undefined && endLine !== line) return null
  return {
    path,
    ...(line === undefined ? {} : { line }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(line === undefined || column === undefined ? {} : { column }),
    ...(markdownSection ? { markdownSection } : {}),
    ...(workbenchOnly ? { workbenchOnly: true } : {}),
  }
}
