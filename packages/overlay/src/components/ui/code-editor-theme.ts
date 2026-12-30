// ── CodeMirror theming and citation reveal ──
//
// `basicSetup` bundles `syntaxHighlighting(defaultHighlightStyle, {fallback:true})`,
// a light-only palette (#219 / #a11 / #708 / #940 …). Rendered on the overlay's
// dark surfaces those tokens sit at roughly 1.2:1 contrast, so an ordinary
// source file reads as an empty document — which is exactly how a citation jump
// looked when it landed. The base theme's caret has the same problem
// (`border-left: 1.2px solid black`; its dark variant only applies to themes
// that declare `dark: true`, and the same build supports light, dark and
// system theme settings).
//
// Both are fixed by driving CodeMirror from the design tokens instead: the
// `--oc-syntax-*` palette already themes highlight.js in rendered markdown, so
// reusing it also makes the editor and the message code blocks finally agree.
// A registered highlighter displaces the fallback one, so `basicSetup` keeps
// contributing everything else it brings.

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { search } from "@codemirror/search"
import { RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state"
import { Decoration, EditorView, tooltips, type DecorationSet, type Rect } from "@codemirror/view"
import { tags } from "@lezer/highlight"
import type { SourceFileRange } from "@opencorvus-ai/sdk"
import { unicodeSimpleCaseFold } from "@opencorvus-ai/util/unicode-search"

/** Where a reveal should land once the document is known. */
export interface CodeEditorRevealTarget {
  /** 1-based line the cursor lands on, clamped to the document. */
  anchorLine: number
  /** 1-based last line of the cited range, clamped to the document. */
  endLine: number
}

// A whole-file citation (a plain `read` of a short file cites lines 1..N) points
// at nothing in particular, so it gets a cursor and a scroll but no banded
// highlight. Longer bands are capped: decorating six figures of lines to mark
// "the file" costs a frame and communicates nothing.
const REVEAL_HIGHLIGHT_LINE_LIMIT = 400
const CODE_EDITOR_TOOLTIP_EDGE_INSET_PX = 8

/**
 * Viewport rectangle available for CodeMirror tooltips, inset from window edges
 * so portaled hover cards never press flush against or clip past the viewport.
 */
function clampCodeEditorTooltipSpace(
  viewportWidth: number,
  viewportHeight: number,
  inset = CODE_EDITOR_TOOLTIP_EDGE_INSET_PX,
): Rect {
  const safeWidth = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 0
  const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0
  const safeInset = Number.isFinite(inset) && inset > 0 ? inset : 0
  const padX = Math.min(safeInset, safeWidth / 2)
  const padY = Math.min(safeInset, safeHeight / 2)
  return {
    top: padY,
    left: padX,
    right: Math.max(padX, safeWidth - padX),
    bottom: Math.max(padY, safeHeight - padY),
  }
}

/**
 * Clamp a cited range onto a concrete document. Returns null when there is
 * nothing to reveal (no range, or a malformed one).
 */
export function resolveRevealTarget(
  documentLines: number,
  range: SourceFileRange | undefined,
): CodeEditorRevealTarget | null {
  if (!range || !Number.isInteger(documentLines) || documentLines < 1) return null
  const { startLine, endLine } = range
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) return null
  if (startLine < 1 || endLine < startLine) return null
  return {
    anchorLine: Math.min(startLine, documentLines),
    endLine: Math.min(endLine, documentLines),
  }
}

/**
 * The line band worth highlighting for a reveal, or null when the range says
 * "this whole file" or is too large to mark usefully.
 */
export function revealHighlightLines(
  documentLines: number,
  target: CodeEditorRevealTarget,
): { fromLine: number; toLine: number } | null {
  if (target.anchorLine === 1 && target.endLine >= documentLines) return null
  if (target.endLine - target.anchorLine + 1 > REVEAL_HIGHLIGHT_LINE_LIMIT) return null
  return { fromLine: target.anchorLine, toLine: target.endLine }
}

const revealLineDecoration = Decoration.line({ class: "cm-oc-reveal-line" })
const setRevealedLines = StateEffect.define<{ fromLine: number; toLine: number } | null>()

const revealedLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(setRevealedLines)) continue
      if (!effect.value) return Decoration.none
      const builder = new RangeSetBuilder<Decoration>()
      const { fromLine, toLine } = effect.value
      for (let line = fromLine; line <= toLine; line += 1) {
        const start = transaction.state.doc.line(line).from
        builder.add(start, start, revealLineDecoration)
      }
      return builder.finish()
    }
    // The band marks where a citation pointed at the text as it was read; once
    // the text changes underneath it the claim no longer holds.
    return transaction.docChanged ? Decoration.none : decorations
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** State effect a reveal dispatches to band (or clear) the cited lines. */
export function revealLinesEffect(band: { fromLine: number; toLine: number } | null): StateEffect<unknown> {
  return setRevealedLines.of(band)
}

/**
 * Tag → token mapping. Colours are `var()` references so one extension serves
 * every theme; anything unmapped inherits `--text`, which keeps punctuation and
 * operators legible instead of pushing them into a token colour.
 */
const overlayHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword], color: "var(--oc-syntax-keyword)" },
  { tag: [tags.moduleKeyword, tags.self, tags.null], color: "var(--oc-syntax-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.escape], color: "var(--oc-syntax-string)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--oc-syntax-comment)", fontStyle: "italic" },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.atom, tags.literal], color: "var(--oc-syntax-number)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName, tags.labelName], color: "var(--oc-syntax-function)" },
  { tag: [tags.variableName, tags.propertyName, tags.attributeName, tags.definition(tags.variableName)], color: "var(--oc-syntax-variable)" },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName, tags.annotation, tags.meta], color: "var(--oc-syntax-meta)" },
  { tag: tags.inserted, color: "var(--oc-syntax-addition-text)" },
  { tag: tags.deleted, color: "var(--oc-syntax-deletion-text)" },
  { tag: tags.invalid, color: "var(--bad)" },
  { tag: tags.link, textDecoration: "underline" },
  { tag: tags.heading, fontWeight: "bold", color: "var(--oc-syntax-keyword)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "bold" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
])

// Token colors serve every overlay theme. Match native focused selection-layer
// specificity so CodeMirror's light/dark base colors cannot override those tokens.
const overlayEditorTheme = EditorView.theme({
  "&": { color: "var(--text)" },
  ".cm-scroller": { fontFamily: "var(--mono)" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "color-mix(in srgb, var(--accent) 24%, transparent)",
  },
  ".cm-activeLine": { backgroundColor: "var(--ui-highlight-tone)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--ui-highlight-tone)", color: "var(--text)" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 16%, transparent)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warn) 30%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "var(--accent)",
    color: "var(--text-on-accent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected *": {
    color: "inherit",
  },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
    backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent)",
    color: "inherit",
  },
  ".cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket": { color: "var(--bad)" },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--subtle-3)",
    color: "var(--text-muted)",
    border: "none",
  },
  ".cm-panels": {
    backgroundColor: "var(--surface-inset)",
    color: "var(--text)",
    border: "none",
  },
  ".cm-panels-top": {
    borderBottom: "var(--oc-border-width) solid var(--divider-soft)",
  },
  ".cm-panels-bottom": {
    borderTop: "var(--oc-border-width) solid var(--divider-soft)",
  },
  ".cm-tooltip": {
    zIndex: "calc(var(--ui-z-dialog) + 2)",
    boxSizing: "border-box",
    backgroundColor: "var(--menu-panel-bg)",
    color: "var(--text)",
    border: "var(--ui-focused-popup-border)",
    borderRadius: "var(--oc-radius-soft)",
    boxShadow: "var(--ui-focused-popup-shadow)",
  },
  ".cm-textfield, .cm-button": {
    fontFamily: "var(--font)",
    fontSize: "var(--ui-font-caption)",
    lineHeight: "var(--ui-line-height-tight)",
    color: "var(--text-strong)",
    height: "calc(28px * var(--ui-scale))",
    boxSizing: "border-box",
    verticalAlign: "middle",
    border: "var(--oc-border-width) solid var(--border)",
    borderRadius: "var(--oc-radius-soft)",
  },
  ".cm-textfield": {
    backgroundColor: "var(--surface)",
    borderColor: "color-mix(in srgb, var(--text-muted) 84%, var(--surface))",
    caretColor: "var(--accent)",
    padding: "0 var(--ui-gap-sm)",
    margin: "var(--ui-gap-3xs) var(--ui-gap-xs) var(--ui-gap-3xs) 0",
    transition: "border-color var(--ui-duration-fast) var(--ui-timing-standard), box-shadow var(--ui-duration-fast) var(--ui-timing-standard)",
  },
  ".cm-textfield::placeholder": {
    color: "var(--text-muted)",
    opacity: "1",
  },
  ".cm-textfield:hover:not(:focus)": {
    borderColor: "var(--text-soft)",
  },
  ".cm-goto-line-error": {
    display: "block",
    color: "var(--bad)",
    fontSize: "var(--ui-font-secondary)",
    overflowWrap: "anywhere",
  },
  ".cm-button, .cm-button:active": {
    backgroundColor: "var(--subtle-2)",
    backgroundImage: "none",
    fontWeight: "var(--ui-font-weight-medium)",
    padding: "0 var(--ui-gap-md)",
    margin: "var(--ui-gap-3xs) var(--ui-gap-xs) var(--ui-gap-3xs) 0",
    cursor: "pointer",
    transition: "background-color var(--ui-duration-fast) var(--ui-timing-standard), border-color var(--ui-duration-fast) var(--ui-timing-standard), transform var(--ui-duration-fast) var(--ui-timing-spring)",
  },
  ".cm-button:hover": {
    backgroundColor: "var(--subtle-3)",
    borderColor: "var(--border-strong)",
  },
  ".cm-button:active": {
    transform: "scale(0.975)",
  },
  ".cm-textfield:focus-visible, .cm-button:focus-visible, .cm-panel.cm-search [name=close]:focus-visible": {
    outline: "none",
    borderColor: "var(--accent)",
    boxShadow: "var(--oc-control-focus-shadow)",
  },
  ".cm-panel.cm-search": {
    position: "relative",
    boxSizing: "border-box",
    maxWidth: "100%",
    padding: "var(--ui-gap-md) calc(var(--oc-density-icon-button) + var(--ui-gap-lg)) var(--ui-gap-md) var(--ui-gap-lg)",
  },
  ".cm-panel.cm-search .cm-textfield": {
    minWidth: "0",
    maxWidth: "calc(100% - var(--ui-gap-xs))",
  },
  ".cm-panel.cm-search br": {
    display: "block",
    content: "\"\"",
    marginBlock: "var(--ui-gap-xs)",
  },
  ".cm-panel.cm-search label": {
    display: "inline-flex",
    alignItems: "center",
    gap: "var(--ui-gap-xs)",
    margin: "var(--ui-gap-xs) var(--ui-gap-md) var(--ui-gap-xs) 0",
    color: "var(--text-soft)",
    fontSize: "var(--ui-font-caption)",
    cursor: "pointer",
    userSelect: "none",
  },
  ".cm-panel.cm-search input[type=checkbox]": {
    appearance: "none",
    WebkitAppearance: "none",
    position: "relative",
    display: "inline-grid",
    placeItems: "center",
    flex: "none",
    width: "calc(15px * var(--ui-scale))",
    height: "calc(15px * var(--ui-scale))",
    margin: "0",
    border: "var(--oc-border-width) solid var(--text-muted)",
    borderRadius: "calc(var(--oc-radius-sm) / 2)",
    backgroundColor: "var(--surface-strong)",
    cursor: "pointer",
    transition: "background-color var(--ui-duration-fast) var(--ui-timing-standard), border-color var(--ui-duration-fast) var(--ui-timing-standard), box-shadow var(--ui-duration-fast) var(--ui-timing-standard)",
  },
  ".cm-panel.cm-search label:hover input[type=checkbox]:not(:checked)": {
    borderColor: "var(--text-strong)",
    backgroundColor: "var(--surface-hover)",
  },
  ".cm-panel.cm-search input[type=checkbox]:checked": {
    borderColor: "var(--accent)",
    backgroundColor: "var(--accent)",
  },
  ".cm-panel.cm-search input[type=checkbox]:checked::after": {
    content: "\"\"",
    width: "calc(4px * var(--ui-scale))",
    height: "calc(8px * var(--ui-scale))",
    boxSizing: "border-box",
    borderRight: "calc(1.75px * var(--ui-scale)) solid var(--text-on-accent)",
    borderBottom: "calc(1.75px * var(--ui-scale)) solid var(--text-on-accent)",
    transform: "translateY(calc(-1px * var(--ui-scale))) rotate(45deg)",
  },
  ".cm-panel.cm-search input[type=checkbox]:focus-visible": {
    outline: "none",
    boxShadow: "var(--oc-control-focus-shadow)",
  },
  ".cm-panel.cm-search [name=close]": {
    top: "var(--ui-gap-sm)",
    right: "var(--ui-gap-sm)",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "var(--oc-density-icon-button)",
    height: "var(--oc-density-icon-button)",
    boxSizing: "border-box",
    border: "var(--oc-border-width) solid transparent",
    borderRadius: "var(--oc-radius-soft)",
    fontSize: "var(--oc-icon-size-large)",
    lineHeight: "var(--ui-line-height-flat)",
    color: "var(--text-soft)",
    cursor: "pointer",
  },
  ".cm-panel.cm-search [name=close]:hover": { backgroundColor: "var(--surface-hover)", color: "var(--text-strong)" },
  ".cm-collapsedLines": {
    background: "var(--subtle-2)",
    color: "var(--text-muted)",
    borderRadius: "var(--oc-radius-soft)",
    boxShadow: "inset 0 0 0 var(--oc-border-width) var(--border)",
  },
  ".cm-collapsedLines:hover": { background: "var(--subtle-3)" },
  ".cm-collapsedLines:focus-visible": {
    outline: "none",
    boxShadow: "inset 0 0 0 calc(2px * var(--ui-scale)) var(--accent)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--subtle-3)",
    color: "var(--text-strong)",
  },
  // The citation band. Deliberately distinct from `.cm-activeLine` so "where I
  // was sent" stays readable next to "where the cursor is".
  ".cm-oc-reveal-line": {
    backgroundColor: "color-mix(in srgb, var(--accent) 13%, transparent)",
    boxShadow: "inset 2px 0 0 0 var(--accent)",
  },
})

/** Theme, syntax palette, literal search policy, portaled tooltips, and citation-band state for every overlay code surface. */
export function overlayCodeEditorExtensions(): Extension[] {
  const tooltipExtension = tooltips({
    position: "fixed",
    ...(typeof document !== "undefined" && document.body ? { parent: document.body } : {}),
    tooltipSpace: (view) => {
      const root = view.dom.ownerDocument.documentElement
      return clampCodeEditorTooltipSpace(root.clientWidth, root.clientHeight)
    },
  })
  return [
    overlayEditorTheme,
    syntaxHighlighting(overlayHighlightStyle),
    revealedLines,
    tooltipExtension,
    search({ caseFold: unicodeSimpleCaseFold }),
  ]
}
