import type { ActivityBoard, TraceEvent, TranscriptMessage } from "./evidence-model"
import { compareTimelineOrderKeys } from "../../../src/timeline/order"
import crypto from "node:crypto"

export function canonicalTranscriptOrder(messages: TranscriptMessage[]): TranscriptMessage[] {
  return [...messages].sort((left, right) => {
    const leftTime = Number(left.info?.time?.created ?? 0)
    const rightTime = Number(right.info?.time?.created ?? 0)
    return (
      leftTime - rightTime ||
      (left.info?.orderKey && right.info?.orderKey
        ? compareTimelineOrderKeys(left.info.orderKey, right.info.orderKey)
        : 0) ||
      String(left.info?.id ?? "").localeCompare(String(right.info?.id ?? ""))
    )
  })
}

export type BenchmarkScheduledWake = {
  id: string
  target: { scope: "session"; sessionID: string } | { scope: "task"; taskID: string }
  nextRun: number
  leaseUntil: number
  state: "scheduled" | "leased"
  claim: {
    leaseID: string
    ownerOccurrenceID: string
    activatedAt: number
  } | null
}

export function benchmarkInactivityDeadline(input: {
  now: number
  currentDeadline: number
  inactivityMs: number
  scheduledWakes: BenchmarkScheduledWake[]
}): number {
  if (
    input.scheduledWakes.some(
      (wake) => wake.state === "leased" || !Number.isFinite(wake.nextRun) || wake.nextRun <= input.now,
    )
  ) {
    return input.currentDeadline
  }
  const earliestFutureWake = input.scheduledWakes
    .filter((wake) => wake.state === "scheduled" && Number.isFinite(wake.nextRun) && wake.nextRun > input.now)
    .sort((left, right) => left.nextRun - right.nextRun || left.id.localeCompare(right.id))[0]
  return earliestFutureWake
    ? Math.max(input.currentDeadline, earliestFutureWake.nextRun + input.inactivityMs)
    : input.currentDeadline
}

export function advanceBenchmarkActivityWindow(input: {
  now: number
  currentDeadline: number
  inactivityMs: number
  previousSignature: string
  observedSignature: string
}) {
  const changed = input.observedSignature !== input.previousSignature
  return {
    changed,
    signature: changed ? input.observedSignature : input.previousSignature,
    deadline: changed ? input.now + input.inactivityMs : input.currentDeadline,
  }
}

const BENCHMARK_OBSERVATION_POLL_MIN_MS = 1_000
const BENCHMARK_OBSERVATION_POLL_MAX_MS = 8_000

/**
 * Pace complete Mission/Task projection snapshots without changing their
 * authority. Every observed activity change resets the caller's unchanged
 * count to zero; stable snapshots back off to a small bound, and the current
 * inactivity deadline always remains the final observation fence.
 */
export function benchmarkObservationPollDelay(input: {
  consecutiveUnchanged: number
  now: number
  deadline: number
  immediate?: boolean
}): number {
  const requestedUnchanged = Number.isSafeInteger(input.consecutiveUnchanged)
    ? Math.max(0, input.consecutiveUnchanged)
    : 0
  const unchanged = input.immediate ? 0 : requestedUnchanged
  const exponent = Math.min(unchanged, Math.log2(BENCHMARK_OBSERVATION_POLL_MAX_MS / BENCHMARK_OBSERVATION_POLL_MIN_MS))
  const scheduled = Math.min(BENCHMARK_OBSERVATION_POLL_MAX_MS, BENCHMARK_OBSERVATION_POLL_MIN_MS * 2 ** exponent)
  return Math.min(scheduled, Math.max(0, input.deadline - input.now))
}

/**
 * A completed canonical projection is also the runner's hard-liveness proof.
 * The coordinator may bound a genuinely stuck projection, but it must not use
 * arbitrary output silence as a second semantic inactivity authority.
 */
export function benchmarkObserverLivenessEvent(input: { observedAt: number; missionID?: string }) {
  return {
    event: "observer_liveness" as const,
    observed_at: input.observedAt,
    ...(input.missionID ? { mission_id: input.missionID } : {}),
  }
}

export function advanceBenchmarkObserverLivenessFrames(input: {
  buffer: string
  chunk: string
  currentDeadline: number
  now: number
  timeoutMs: number
}) {
  const framed = `${input.buffer}${input.chunk}`.split(/\r?\n/)
  const buffer = framed.pop() ?? ""
  let heartbeats = 0
  for (const line of framed) {
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (
      event &&
      typeof event === "object" &&
      (event as { event?: unknown }).event === "observer_liveness" &&
      Number.isFinite((event as { observed_at?: unknown }).observed_at)
    ) {
      heartbeats += 1
    }
  }
  return {
    buffer,
    heartbeats,
    deadline: heartbeats > 0 ? input.now + input.timeoutMs : input.currentDeadline,
  }
}

export class BenchmarkObserverLivenessTimeoutError extends Error {
  readonly timeoutMs: number

  constructor(timeoutMs: number) {
    super(`Trial observation loop emitted no liveness heartbeat for ${timeoutMs}ms`)
    this.name = "BenchmarkObserverLivenessTimeoutError"
    this.timeoutMs = timeoutMs
  }
}

export async function readBenchmarkObserverLivenessStream(input: {
  stream: ReadableStream<Uint8Array>
  timeoutMs: number
  onTimeout: () => Promise<void>
}) {
  const reader = input.stream.getReader()
  const decoder = new TextDecoder()
  let output = ""
  let frameBuffer = ""
  let livenessDeadline = Date.now() + input.timeoutMs
  while (true) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = await Promise.race([
      reader.read(),
      new Promise<{ timeout: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timeout: true }), Math.max(0, livenessDeadline - Date.now()))
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer)
    })
    if ("timeout" in next) {
      await input.onTimeout()
      throw new BenchmarkObserverLivenessTimeoutError(input.timeoutMs)
    }
    if (next.done) return output + decoder.decode()
    const chunk = decoder.decode(next.value, { stream: true })
    output += chunk
    const liveness = advanceBenchmarkObserverLivenessFrames({
      buffer: frameBuffer,
      chunk,
      currentDeadline: livenessDeadline,
      now: Date.now(),
      timeoutMs: input.timeoutMs,
    })
    frameBuffer = liveness.buffer
    livenessDeadline = liveness.deadline
    if (Date.now() >= livenessDeadline) {
      await input.onTimeout()
      throw new BenchmarkObserverLivenessTimeoutError(input.timeoutMs)
    }
  }
}

export type BenchmarkSessionActivity = { session_id: string; last_activity_at: number }

export function benchmarkSessionActivity(input: {
  sessionIDs: readonly string[]
  readActivity: (sessionID: string) => { last_activity_at: number } | undefined
}): BenchmarkSessionActivity[] {
  return [...new Set(input.sessionIDs)].sort().flatMap((sessionID) => {
    const activity = input.readActivity(sessionID)
    if (!activity) return []
    if (!Number.isFinite(activity.last_activity_at)) throw new Error("Invalid Session semantic activity timestamp")
    return [{ session_id: sessionID, last_activity_at: activity.last_activity_at }]
  })
}

export function benchmarkActivitySignature(input: {
  board: { launch_mode?: string; tasks: Array<{ task_id: string; board: ActivityBoard }> }
  transcript: TranscriptMessage[]
  trace: TraceEvent[]
  benchmarkEventCount: number
  scheduledWakes?: BenchmarkScheduledWake[]
  sessionActivity?: BenchmarkSessionActivity[]
}): string {
  const messages = input.transcript.map((message) => ({
    id: message.info?.id,
    role: message.info?.role,
    agent: message.info?.agent,
    updated: message.info?.time?.updated ?? message.info?.time?.completed ?? message.info?.time?.created,
    parts: (message.parts ?? []).map((part) => ({
      id: part.id,
      type: part.type,
      status: part.state?.status,
      start: part.state?.time?.start ?? part.time?.start,
      end: part.state?.time?.end ?? part.time?.end,
      textLength: typeof part.text === "string" ? part.text.length : undefined,
    })),
  }))
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        tasks: (input.board.tasks ?? [])
          .map(({ task_id, board }: { task_id: string; board: ActivityBoard }) => {
            if (board.task.id !== task_id) throw new Error(`Mission Task identity mismatch: ${task_id}`)
            return {
              id: task_id,
              status: board.task.status,
              cancellation: board.task.cancellation,
              occurrences: board.executionProjection.occurrences.map((turn) => [
                turn.sessionID,
                turn.inputMessageID,
                turn.preparedAt,
                turn.latest,
              ]),
              stops: board.executionProjection.stopBoundaries,
              progress: board.goals.map((goal) => [
                goal.goalID,
                goal.deliverySliceRevisionID,
                goal.revision,
                goal.activity,
                goal.reviewAssociations,
                goal.acceptance,
                goal.contribution,
              ]),
              requirements: board.requirements,
              artifacts: board.artifacts.map((artifact) => [
                artifact.id,
                artifact.kind,
                artifact.locator.catalog_revision,
              ]),
            }
          })
          .sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)),
        messages,
        trace: input.trace.map((event) => [event.ts, event.kind, event.sessionID, event.agentName]),
        benchmarkEventCount: input.benchmarkEventCount,
        sessionActivity: (input.sessionActivity ?? []).map((item) => [item.session_id, item.last_activity_at]),
        scheduledWakes: (input.scheduledWakes ?? [])
          .map((wake) => [wake.id, wake.target, wake.nextRun, wake.state, wake.claim])
          .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
      }),
    )
    .digest("hex")
}
