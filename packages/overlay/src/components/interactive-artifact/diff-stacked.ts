import { Chunk } from "@codemirror/merge"
import { RangeSetBuilder, Text, type Extension } from "@codemirror/state"
import { Decoration, EditorView, gutter, GutterMarker } from "@codemirror/view"

export interface StackedDiffHighlights {
  chunks: readonly Chunk[]
  originalLines: readonly number[]
  modifiedLines: readonly number[]
  originalInline: readonly { from: number; to: number }[]
  modifiedInline: readonly { from: number; to: number }[]
}

const changedLineDecoration = Decoration.line({ class: "cm-changedLine" })
const changedTextDecoration = Decoration.mark({ class: "cm-changedText" })

class StackedChangeGutterMarker extends GutterMarker {
  override elementClass = "cm-changedLineGutter"
}

const changedGutterMarker = new StackedChangeGutterMarker()

function collectSideLines(doc: Text, from: number, to: number, target: Set<number>) {
  if (doc.length === 0) return
  if (from >= to) {
    // Pure insertion/deletion boundary: skip empty range so the unchanged side stays clean.
    return
  }
  const startLine = doc.lineAt(Math.min(from, doc.length)).number
  const endPos = Math.max(from, Math.min(to - 1, doc.length))
  const endLine = doc.lineAt(endPos).number
  for (let line = startLine; line <= endLine; line += 1) {
    target.add(line)
  }
}

/**
 * Compute deterministic line and inline diff ranges for independent stacked
 * read-only CodeMirror editors without instantiating MergeView spacers.
 */
export function computeStackedDiffHighlights(
  originalText: string,
  modifiedText: string,
): StackedDiffHighlights {
  const originalDoc = Text.of(originalText.split("\n"))
  const modifiedDoc = Text.of(modifiedText.split("\n"))
  const chunks = Chunk.build(originalDoc, modifiedDoc)
  const originalLines = new Set<number>()
  const modifiedLines = new Set<number>()
  const originalInline: Array<{ from: number; to: number }> = []
  const modifiedInline: Array<{ from: number; to: number }> = []

  for (const chunk of chunks) {
    collectSideLines(originalDoc, chunk.fromA, chunk.toA, originalLines)
    collectSideLines(modifiedDoc, chunk.fromB, chunk.toB, modifiedLines)
    for (const change of chunk.changes) {
      const fromA = chunk.fromA + change.fromA
      const toA = chunk.fromA + change.toA
      if (toA > fromA && toA <= originalDoc.length) {
        originalInline.push({ from: fromA, to: toA })
      }
      const fromB = chunk.fromB + change.fromB
      const toB = chunk.fromB + change.toB
      if (toB > fromB && toB <= modifiedDoc.length) {
        modifiedInline.push({ from: fromB, to: toB })
      }
    }
  }

  return {
    chunks,
    originalLines: [...originalLines].sort((a, b) => a - b),
    modifiedLines: [...modifiedLines].sort((a, b) => a - b),
    originalInline,
    modifiedInline,
  }
}

export function createStackedDiffExtension(
  side: "original" | "modified",
  doc: Text,
  highlights: StackedDiffHighlights,
): Extension {
  const lines = side === "original" ? highlights.originalLines : highlights.modifiedLines
  const inline = side === "original" ? highlights.originalInline : highlights.modifiedInline

  const lineBuilder = new RangeSetBuilder<Decoration>()
  const gutterBuilder = new RangeSetBuilder<GutterMarker>()
  for (const lineNumber of lines) {
    if (lineNumber < 1 || lineNumber > doc.lines) continue
    const line = doc.line(lineNumber)
    lineBuilder.add(line.from, line.from, changedLineDecoration)
    gutterBuilder.add(line.from, line.from, changedGutterMarker)
  }
  const lineDecorations = lineBuilder.finish()
  const gutterMarkers = gutterBuilder.finish()

  const inlineBuilder = new RangeSetBuilder<Decoration>()
  for (const range of inline) {
    if (range.from < range.to && range.to <= doc.length) {
      inlineBuilder.add(range.from, range.to, changedTextDecoration)
    }
  }
  const inlineDecorations = inlineBuilder.finish()

  return [
    EditorView.decorations.of(lineDecorations),
    EditorView.decorations.of(inlineDecorations),
    gutter({
      class: "cm-changeGutter",
      markers: () => gutterMarkers,
    }),
  ]
}
