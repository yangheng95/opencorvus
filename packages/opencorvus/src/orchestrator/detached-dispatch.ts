import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"

const detachedDispatchPipelines = new Set<Promise<void>>()
const detachedDispatchPipelineFailures = new Map<string, { generation: number; error: unknown }>()
const detachedDispatchPipelineGenerations = new Map<string, number>()
/** Lineages whose delivery pipeline is still running in this process. */
const detachedDispatchPipelinesInFlight = new Map<string, Set<Promise<void>>>()
let detachedDispatchPipelineGeneration = 0
let detachedDispatchSettlementGate: symbol | undefined

export function reserveDetachedDispatchPipeline(): (input: {
  pipeline: Promise<void>
  dispatchLineageID?: string
}) => void {
  if (detachedDispatchSettlementGate) {
    throw new Error("Detached dispatch admission is closed for runtime settlement")
  }
  const runtimeReservation = RuntimeExecutionSettlement.reserve(
    "detached_dispatch_pipeline",
    `detached-dispatch-pipeline:${detachedDispatchPipelineGeneration + 1}`,
  )
  let settle!: (pipeline: Promise<void>) => void
  const reservation = new Promise<void>((resolve, reject) => {
    settle = (pipeline) => void pipeline.then(resolve, reject)
  })
  detachedDispatchPipelines.add(reservation)
  runtimeReservation.settleWith(reservation)
  let committed = false
  return ({ pipeline, dispatchLineageID }) => {
    if (committed) throw new Error("Detached dispatch pipeline reservation was already committed")
    committed = true
    const generation = ++detachedDispatchPipelineGeneration
    if (dispatchLineageID) {
      detachedDispatchPipelineGenerations.set(dispatchLineageID, generation)
      const active = detachedDispatchPipelinesInFlight.get(dispatchLineageID) ?? new Set<Promise<void>>()
      active.add(reservation)
      detachedDispatchPipelinesInFlight.set(dispatchLineageID, active)
    }
    void reservation
      .then(
        () => {
          if (dispatchLineageID && detachedDispatchPipelineGenerations.get(dispatchLineageID) === generation) {
            detachedDispatchPipelineFailures.delete(dispatchLineageID)
            detachedDispatchPipelineGenerations.delete(dispatchLineageID)
          }
        },
        (error) => {
          if (dispatchLineageID && detachedDispatchPipelineGenerations.get(dispatchLineageID) === generation) {
            detachedDispatchPipelineFailures.set(dispatchLineageID, { generation, error })
          }
        },
      )
      .finally(() => {
        detachedDispatchPipelines.delete(reservation)
        if (dispatchLineageID) {
          const active = detachedDispatchPipelinesInFlight.get(dispatchLineageID)
          active?.delete(reservation)
          if (active?.size === 0) detachedDispatchPipelinesInFlight.delete(dispatchLineageID)
        }
      })
    settle(pipeline)
  }
}

/**
 * Whether this process still owns a detached delivery pipeline for the exact
 * dispatch lineage. Abandonment recovery consults it before settling a
 * dispatch on the owner's behalf: a committed lineage whose pipeline is still
 * registered here is live work, not an orphan.
 */
export function hasLiveDetachedDispatchPipeline(dispatchLineageID: string): boolean {
  return detachedDispatchPipelinesInFlight.has(dispatchLineageID)
}

/** A committed delivery supersedes a failed registration for just this lineage. */
export function retireRecoveredDetachedDispatch(dispatchLineageID: string) {
  const failure = detachedDispatchPipelineFailures.get(dispatchLineageID)
  if (!failure) return
  detachedDispatchPipelineFailures.delete(dispatchLineageID)
  if (detachedDispatchPipelineGenerations.get(dispatchLineageID) === failure.generation) {
    detachedDispatchPipelineGenerations.delete(dispatchLineageID)
  }
}

export type DetachedDispatchSettlementGate = Disposable & {
  waitForIdle(recovered?: (lineageID: string) => boolean): Promise<void>
}

export function acquireDetachedDispatchSettlementGate(): DetachedDispatchSettlementGate {
  if (detachedDispatchSettlementGate) throw new Error("Detached dispatch settlement is already in progress")
  const token = Symbol("detached-dispatch-settlement")
  detachedDispatchSettlementGate = token
  return {
    async waitForIdle(recovered) {
      while (detachedDispatchPipelines.size > 0) {
        await Promise.allSettled([...detachedDispatchPipelines])
      }
      for (const id of detachedDispatchPipelineFailures.keys()) {
        if (recovered?.(id)) retireRecoveredDetachedDispatch(id)
      }
      if (detachedDispatchPipelineFailures.size > 0) {
        const failures = [...detachedDispatchPipelineFailures.entries()].map(
          ([dispatchLineageID, failure]) =>
            new Error(
              `Detached dispatch lineage ${dispatchLineageID} has no successful replacement delivery authority`,
              { cause: failure.error },
            ),
        )
        throw new AggregateError(failures, `Failed to settle ${failures.length} detached dispatch pipeline(s)`)
      }
    },
    [Symbol.dispose]: () => {
      if (detachedDispatchSettlementGate === token) detachedDispatchSettlementGate = undefined
    },
  }
}

export async function waitForDetachedDispatchPipelinesForTest(): Promise<void> {
  while (detachedDispatchPipelines.size > 0) await Promise.all([...detachedDispatchPipelines])
}
