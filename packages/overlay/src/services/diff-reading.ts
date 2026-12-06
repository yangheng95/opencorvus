import type { Chunk } from "@codemirror/merge"
import { ChangeSet, type ChangeDesc, type Text } from "@codemirror/state"

/** Use the mounted Merge's actual changes; retain only native position metadata. */
export function diffReadingChanges(original: Text, modified: Text, chunks: readonly Chunk[]): ChangeDesc {
  return ChangeSet.of(chunks.flatMap((chunk) => chunk.changes.map((change) => ({
    from: chunk.fromA + change.fromA,
    to: chunk.fromA + change.toA,
    insert: modified.slice(chunk.fromB + change.fromB, chunk.fromB + change.toB),
  }))), original.length).desc
}

/** A public expansion may originate on either side, including a sibling selection. */
export function diffExpansionPositions(changes: ChangeDesc, side: "original" | "modified", at: number) {
  return side === "original"
    ? { original: at, modified: changes.mapPos(at) }
    : { original: changes.invertedDesc.mapPos(at), modified: at }
}
