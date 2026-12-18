import {
  countScriptCharacters,
  estimateCharacterTokens,
  estimateScriptTokenCount,
  estimateTokenCount,
  isDenseScript as isDenseScriptCode,
  weightScriptCounts,
  type ScriptCharacterCounts,
} from "@opencorvus-ai/util/token-throughput"

export namespace Token {
  export function isDenseScript(code: number): boolean {
    return isDenseScriptCode(code)
  }

  /**
   * Split a string into the two density classes the estimate distinguishes.
   * Exported so a caller that already walks text once can accumulate counts
   * without re-scanning, and so the split itself is directly testable.
   */
  export function countScripts(input: string): ScriptCharacterCounts {
    return countScriptCharacters(input)
  }

  export function estimate(input: string): number {
    return estimateTokenCount(input)
  }

  /** Unrounded weight supports additive accounting without per-fragment rounding drift. */
  export function weightCounts(counts: ScriptCharacterCounts): number {
    return weightScriptCounts(counts)
  }

  export function estimateCounts(counts: ScriptCharacterCounts): number {
    return estimateScriptTokenCount(counts)
  }

  /**
   * Character-count fallback for the few call sites that only carry a length.
   * It necessarily assumes Latin density and therefore underestimates dense
   * scripts; prefer `estimate(text)` wherever the text itself is in hand.
   */
  export function estimateCharacters(characters: number) {
    return estimateCharacterTokens(characters)
  }
}
