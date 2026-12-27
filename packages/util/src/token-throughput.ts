/**
 * Single-source CJK-aware token estimation, monotonic step timing capture,
 * and model generation throughput (`tok/s`) computation shared across the
 * backend runtime (`packages/opencorvus`) and overlay UI (`packages/overlay`).
 */

/** Latin prose averages roughly four characters per byte-pair token. */
export const CHARS_PER_TOKEN_LATIN = 4

/**
 * Han, Kana, and Hangul write without word separators and carry close to one
 * morpheme per character, so a byte-pair tokenizer merges at most a short word
 * into a single token. Charging them at the Latin ratio underestimates dense
 * scripts by roughly a factor of three.
 */
export const CHARS_PER_TOKEN_DENSE = 1.5

/**
 * Minimum post-TTFT decode window (milliseconds) required before computing pure
 * decode speed (`outputDurationMs`). Shorter bursts fall back to full step
 * duration so single-packet responses never produce artificial multi-thousand
 * `tok/s` spikes.
 */
export const MIN_DECODE_WINDOW_MS = 100

/** Minimum generated output tokens required for pure decode-window division. */
export const MIN_DECODE_TOKENS = 2

/**
 * Minimum streamed reasoning coverage ratio required to treat billed reasoning
 * tokens as verbatim streamed rather than hidden/summarized reasoning.
 */
export const MIN_STREAMED_REASONING_COVERAGE_RATIO = 0.25

/** Minimum reasoning tokens before applying coverage-ratio hidden detection. */
export const HIDDEN_REASONING_RATIO_MIN_TOKENS = 32

/** Warmup thresholds for live client-side `~tok/s` streaming estimation. */
export const LIVE_THROUGHPUT_MIN_ELAPSED_MS = 300
export const LIVE_THROUGHPUT_MIN_TOKENS = 4

export interface ScriptCharacterCounts {
  readonly dense: number
  readonly latin: number
}

export interface StepTimingLike {
  readonly durationMs: number
  readonly firstTokenMs?: number
  readonly outputDurationMs?: number
  readonly hiddenReasoning?: boolean
}

export interface StepTokenOutputLike {
  readonly output: number
  readonly reasoning?: number
}

export type StepThroughputBasis = "decode" | "step"

export interface ResolvedStepThroughput {
  readonly outputTokens: number
  readonly durationMs: number
  readonly generationMs: number
  readonly firstTokenMs: number | null
  readonly tokensPerSec: number
  readonly basis: StepThroughputBasis
}

export interface StepThroughputSummary<T extends ResolvedStepThroughput = ResolvedStepThroughput> {
  readonly measuredSteps: number
  readonly totalOutputTokens: number
  readonly totalGenerationMs: number
  readonly averageTokensPerSec: number
  readonly averageFirstTokenMs: number | null
  readonly latest: T
}

export interface CapturedStepTiming {
  readonly durationMs: number
  readonly firstTokenMs?: number
  readonly outputDurationMs?: number
  readonly hiddenReasoning?: boolean
}

export interface StepTimingTracker {
  startStep(): void
  ensureStarted(): void
  markOutput(): void
  markReasoningOutput(text: string): void
  pause(ownerID: string): void
  resume(ownerID: string): void
  finish(tokens?: StepTokenOutputLike | null): CapturedStepTiming | undefined
  reset(): void
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** Preserve strictly positive sub-0.1 rates so presentation renders "<0.1" instead of dropping them to 0. */
function projectTokensPerSec(value: number): number {
  return value > 0 && value < 0.1 ? value : round1(value)
}

function finiteNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
}

export function isDenseScript(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x30ff) || // CJK symbols and punctuation, Hiragana, Katakana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Unified Ideographs Extension A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
    (code >= 0xac00 && code <= 0xd7af) || // Hangul syllables
    (code >= 0x1100 && code <= 0x11ff) || // Hangul Jamo
    (code >= 0xff00 && code <= 0xffef) || // Halfwidth and fullwidth forms
    (code >= 0x20000 && code <= 0x3ffff) //  CJK Unified Ideographs Extension B and later
  )
}

/**
 * Split a string into the two density classes the token estimator distinguishes.
 * Exported so callers that already walk text once can accumulate counts without
 * re-scanning.
 */
export function countScriptCharacters(input: string): ScriptCharacterCounts {
  let dense = 0
  let latin = 0
  for (let index = 0; index < input.length; ) {
    const code = input.codePointAt(index)!
    if (isDenseScript(code)) dense += 1
    else latin += 1
    index += code > 0xffff ? 2 : 1
  }
  return { dense, latin }
}

/** Unrounded weight supports additive accounting without per-fragment rounding drift. */
export function weightScriptCounts({ dense, latin }: ScriptCharacterCounts): number {
  return dense / CHARS_PER_TOKEN_DENSE + latin / CHARS_PER_TOKEN_LATIN
}

export function estimateScriptTokenCount(counts: ScriptCharacterCounts): number {
  return Math.round(weightScriptCounts(counts))
}

export function estimateTokenCount(input: string): number {
  if (!input) return 0
  return estimateScriptTokenCount(countScriptCharacters(input))
}

/**
 * Character-count fallback for call sites that only carry a length. Assumes
 * Latin density; prefer `estimateTokenCount(text)` wherever text is in hand.
 */
export function estimateCharacterTokens(characters: number): number {
  if (!Number.isFinite(characters) || characters <= 0) return 0
  return Math.round(characters / CHARS_PER_TOKEN_LATIN)
}

/**
 * Detect steps where billed reasoning tokens were generated silently or only
 * surfaced via a brief reasoning summary (e.g. OpenAI Responses API reasoning
 * summaries or encrypted thinking). Dividing `output + reasoning` by the short
 * text burst after silent thinking would otherwise fabricate artificial
 * multi-thousand `tok/s` spikes.
 */
export function isHiddenReasoningStep(input: {
  readonly reasoningTokens: number
  readonly streamedReasoningChars: number
  readonly streamedReasoningTokenWeight: number
}): boolean {
  const reasoningTokens = finiteNonNegative(input.reasoningTokens)
  if (reasoningTokens <= 0) return false
  if (input.streamedReasoningChars <= 0) return true
  if (
    reasoningTokens >= HIDDEN_REASONING_RATIO_MIN_TOKENS &&
    input.streamedReasoningTokenWeight < reasoningTokens * MIN_STREAMED_REASONING_COVERAGE_RATIO
  ) {
    return true
  }
  return false
}

/**
 * Monotonic per-step wall-clock tracker for provider LLM streaming.
 * Subtracts overlapping provider-executed tool pauses (`pause`/`resume`) so
 * only active LLM generation time enters `durationMs`, `firstTokenMs`, and
 * `outputDurationMs`.
 */
export function createStepTimingTracker(now: () => number = () => performance.now()): StepTimingTracker {
  let stepStartedAt: number | undefined
  let firstOutputAt: number | undefined
  let streamedReasoningChars = 0
  let streamedReasoningTokenWeight = 0
  const activePauses = new Set<string>()
  let pauseStartedAt: number | undefined
  let pausedTotalMs = 0
  let pausedBeforeFirstOutputMs = 0

  function reset(): void {
    stepStartedAt = undefined
    firstOutputAt = undefined
    streamedReasoningChars = 0
    streamedReasoningTokenWeight = 0
    activePauses.clear()
    pauseStartedAt = undefined
    pausedTotalMs = 0
    pausedBeforeFirstOutputMs = 0
  }

  function startStep(): void {
    reset()
    stepStartedAt = now()
  }

  function ensureStarted(): void {
    if (stepStartedAt === undefined) {
      startStep()
    }
  }

  function markOutput(): void {
    if (stepStartedAt === undefined) {
      stepStartedAt = now()
    }
    if (firstOutputAt !== undefined) return
    const ts = now()
    // If a pause interval happened to be active before first output, split it
    // cleanly at `firstOutputAt` so `firstTokenMs + outputDurationMs === durationMs`.
    if (pauseStartedAt !== undefined) {
      const priorPause = Math.max(0, ts - pauseStartedAt)
      pausedTotalMs += priorPause
      pausedBeforeFirstOutputMs += priorPause
      pauseStartedAt = ts
    }
    firstOutputAt = ts
  }

  function markReasoningOutput(text: string): void {
    if (!text) return
    markOutput()
    streamedReasoningChars += text.length
    streamedReasoningTokenWeight += weightScriptCounts(countScriptCharacters(text))
  }

  function pause(ownerID: string): void {
    if (!ownerID || stepStartedAt === undefined) return
    if (activePauses.has(ownerID)) return
    activePauses.add(ownerID)
    if (pauseStartedAt === undefined) {
      pauseStartedAt = now()
    }
  }

  function resume(ownerID: string): void {
    if (!ownerID || !activePauses.has(ownerID)) return
    activePauses.delete(ownerID)
    if (activePauses.size === 0 && pauseStartedAt !== undefined) {
      const elapsedPause = Math.max(0, now() - pauseStartedAt)
      pausedTotalMs += elapsedPause
      if (firstOutputAt === undefined) {
        pausedBeforeFirstOutputMs += elapsedPause
      }
      pauseStartedAt = undefined
    }
  }

  function finish(tokens?: StepTokenOutputLike | null): CapturedStepTiming | undefined {
    if (stepStartedAt === undefined) return undefined
    const finishedAt = now()
    let totalPaused = pausedTotalMs
    let pausedBeforeFirst = pausedBeforeFirstOutputMs
    if (pauseStartedAt !== undefined) {
      const trailingPause = Math.max(0, finishedAt - pauseStartedAt)
      totalPaused += trailingPause
      if (firstOutputAt === undefined) {
        pausedBeforeFirst += trailingPause
      }
    }

    const durationMs = Math.max(1, Math.round(finishedAt - stepStartedAt - totalPaused))
    let firstTokenMs: number | undefined
    let outputDurationMs: number | undefined
    if (firstOutputAt !== undefined) {
      firstTokenMs = Math.min(durationMs, Math.max(0, Math.round(firstOutputAt - stepStartedAt - pausedBeforeFirst)))
      outputDurationMs = durationMs - firstTokenMs
    }

    const hiddenReasoning =
      tokens &&
      isHiddenReasoningStep({
        reasoningTokens: finiteNonNegative(tokens.reasoning),
        streamedReasoningChars,
        streamedReasoningTokenWeight,
      })
        ? true
        : undefined

    const captured: CapturedStepTiming = {
      durationMs,
      ...(firstTokenMs !== undefined ? { firstTokenMs } : {}),
      ...(outputDurationMs !== undefined ? { outputDurationMs } : {}),
      ...(hiddenReasoning ? { hiddenReasoning: true } : {}),
    }

    reset()
    return captured
  }

  return {
    startStep,
    ensureStarted,
    markOutput,
    markReasoningOutput,
    pause,
    resume,
    finish,
    reset,
  }
}

/**
 * Compute authoritative single-step generation throughput (`tok/s`) from provider
 * output + reasoning tokens and server-measured monotonic step timing.
 */
export function resolveStepThroughput(
  tokens: StepTokenOutputLike | null | undefined,
  timing: StepTimingLike | null | undefined,
): ResolvedStepThroughput | null {
  if (!tokens || !timing) return null
  const outputTokens = Math.round(finiteNonNegative(tokens.output) + finiteNonNegative(tokens.reasoning))
  if (outputTokens <= 0) return null
  if (typeof timing.durationMs !== "number" || !Number.isFinite(timing.durationMs) || timing.durationMs <= 0) {
    return null
  }

  const durationMs = timing.durationMs
  const firstTokenMs =
    typeof timing.firstTokenMs === "number" && Number.isFinite(timing.firstTokenMs) && timing.firstTokenMs >= 0
      ? Math.min(timing.firstTokenMs, durationMs)
      : null

  const candidateDecodeMs =
    !timing.hiddenReasoning &&
    outputTokens >= MIN_DECODE_TOKENS &&
    typeof timing.outputDurationMs === "number" &&
    Number.isFinite(timing.outputDurationMs)
      ? Math.min(timing.outputDurationMs, durationMs)
      : null

  const useDecodeBasis = candidateDecodeMs !== null && candidateDecodeMs >= MIN_DECODE_WINDOW_MS
  const generationMs = useDecodeBasis ? candidateDecodeMs : durationMs
  const basis: StepThroughputBasis = useDecodeBasis ? "decode" : "step"
  const tokensPerSec = projectTokensPerSec(outputTokens / (generationMs / 1000))

  return {
    outputTokens,
    durationMs,
    generationMs,
    firstTokenMs,
    tokensPerSec,
    basis,
  }
}

/**
 * Weighted multi-step throughput summary:
 * `Σ(outputTokens) / (Σ(generationMs) / 1000)` computed strictly over the same
 * set of measured steps (avoiding Simpson's paradox and unmeasured legacy skew).
 */
export function summarizeStepThroughputs<T extends ResolvedStepThroughput>(
  steps: readonly T[],
): StepThroughputSummary<T> | null {
  if (steps.length === 0) return null
  let totalOutputTokens = 0
  let totalGenerationMs = 0
  let firstTokenSumMs = 0
  let firstTokenCount = 0

  for (const step of steps) {
    totalOutputTokens += step.outputTokens
    totalGenerationMs += step.generationMs
    if (step.firstTokenMs !== null && Number.isFinite(step.firstTokenMs) && step.firstTokenMs >= 0) {
      firstTokenSumMs += step.firstTokenMs
      firstTokenCount += 1
    }
  }

  if (totalOutputTokens <= 0 || totalGenerationMs <= 0) return null

  return {
    measuredSteps: steps.length,
    totalOutputTokens,
    totalGenerationMs,
    averageTokensPerSec: projectTokensPerSec(totalOutputTokens / (totalGenerationMs / 1000)),
    averageFirstTokenMs: firstTokenCount > 0 ? Math.round(firstTokenSumMs / firstTokenCount) : null,
    latest: steps[steps.length - 1]!,
  }
}

/**
 * Compute a live streaming estimated rate (`~tok/s`) once both warmup duration
 * and token thresholds are satisfied.
 */
export function computeLiveStreamingTokensPerSec(input: {
  readonly estimatedTokens: number
  readonly elapsedMs: number
  readonly minElapsedMs?: number
  readonly minTokens?: number
}): number | null {
  const minElapsedMs = input.minElapsedMs ?? LIVE_THROUGHPUT_MIN_ELAPSED_MS
  const minTokens = input.minTokens ?? LIVE_THROUGHPUT_MIN_TOKENS
  if (
    !Number.isFinite(input.estimatedTokens) ||
    !Number.isFinite(input.elapsedMs) ||
    input.elapsedMs < minElapsedMs ||
    input.estimatedTokens < minTokens
  ) {
    return null
  }
  const rate = input.estimatedTokens / (input.elapsedMs / 1000)
  return Number.isFinite(rate) && rate > 0 ? projectTokensPerSec(rate) : null
}

/** Format a positive `tok/s` value without unit suffix (`<0.1`, `4.2`, `68.4`, `142`). */
export function formatTokensPerSecValue(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return ""
  if (rate < 0.1) return "<0.1"
  if (rate >= 99.95) return String(Math.round(rate))
  return rate.toFixed(1)
}

/** Format compact millisecond durations for HUD tooltips and popovers (`420ms`, `1.24s`, `14.2s`, `1m 15s`). */
export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ""
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 9995) return `${(ms / 1000).toFixed(2)}s`
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}
