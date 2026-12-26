export interface SseActiveElapsedState {
  /** Active-only elapsed ms (milliseconds) for the current Task run, excluding idle intervals. */
  elapsedMs: number
  key: string
  startedAt?: number
  observedAt?: number
  /** Active segment anchor; cleared on pause so idle gaps are never counted as running time. */
  segmentAnchorAt?: number
  /** Current execution occurrence start timestamp when distinct from original task creation. */
  runStartedAt?: number
}

export interface SseActiveElapsedInput {
  activityAt: number
  active: boolean
  key: string
  startedAt: number
  runStartedAt?: number
}

export function advanceSseActiveElapsed(
  state: SseActiveElapsedState,
  input: SseActiveElapsedInput,
): SseActiveElapsedState {
  if (!input.key) return { key: "", elapsedMs: 0 }
  if (!Number.isFinite(input.activityAt) || input.activityAt <= 0) {
    throw new Error(`SSE active elapsed activity timestamp must be positive, got ${input.activityAt}`)
  }
  if (!input.active) {
    if (state.key === input.key) {
      return { ...state, segmentAnchorAt: undefined }
    }
    return { key: input.key, elapsedMs: 0 }
  }
  if (!Number.isFinite(input.startedAt) || input.startedAt <= 0) {
    throw new Error(`SSE active elapsed start timestamp must be positive, got ${input.startedAt}`)
  }

  const normalizedRunStart =
    input.runStartedAt !== undefined && Number.isFinite(input.runStartedAt) && input.runStartedAt > 0
      ? Math.min(input.activityAt, input.runStartedAt)
      : undefined
  const sameKey = state.key === input.key
  const startedNewRun =
    sameKey &&
    normalizedRunStart !== undefined &&
    state.runStartedAt !== undefined &&
    normalizedRunStart > state.runStartedAt

  if (!sameKey || startedNewRun) {
    const anchor = normalizedRunStart ?? input.startedAt
    return {
      key: input.key,
      elapsedMs: Math.max(0, input.activityAt - anchor),
      startedAt: input.startedAt,
      observedAt: input.activityAt,
      segmentAnchorAt: input.activityAt,
      runStartedAt: normalizedRunStart,
    }
  }

  const observedAt =
    state.observedAt === undefined ? input.activityAt : Math.max(state.observedAt, input.activityAt)
  if (state.segmentAnchorAt === undefined) {
    // Resumed after an idle/paused period: start a fresh active segment without adding idle wall time.
    const baseline =
      normalizedRunStart !== undefined && (state.observedAt === undefined || normalizedRunStart > state.observedAt)
        ? Math.max(0, input.activityAt - normalizedRunStart)
        : state.elapsedMs
    return {
      key: input.key,
      elapsedMs: baseline,
      startedAt: input.startedAt,
      observedAt,
      segmentAnchorAt: input.activityAt,
      runStartedAt: normalizedRunStart ?? state.runStartedAt,
    }
  }

  const delta = Math.max(0, input.activityAt - state.segmentAnchorAt)
  return {
    key: input.key,
    elapsedMs: state.elapsedMs + delta,
    startedAt: input.startedAt,
    observedAt,
    segmentAnchorAt: Math.max(state.segmentAnchorAt, input.activityAt),
    runStartedAt: normalizedRunStart ?? state.runStartedAt,
  }
}

export function pauseSseActiveElapsed(state: SseActiveElapsedState, key: string): SseActiveElapsedState {
  if (!key) return { key: "", elapsedMs: 0 }
  if (state.key !== key) return { key, elapsedMs: 0 }
  return {
    ...state,
    segmentAnchorAt: undefined,
  }
}
