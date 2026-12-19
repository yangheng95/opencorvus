import { batch } from "solid-js"
import { createAnimationFrameScheduler } from "../utils/animation-frame"

// Both projections hold complete values keyed by part. Drain them together
// before paint, in event registration order. Terminal events can flush early.
const pending = new Set<() => void>()
const frame = createAnimationFrameScheduler(() => {
  const writers = [...pending]
  pending.clear()
  batch(() => {
    for (const flush of writers) flush()
  })
})

export function scheduleConversationDeltas(flush: () => void) {
  pending.add(flush)
  frame.schedule()
}

export function cancelConversationDeltas(flush: () => void) {
  pending.delete(flush)
  if (!pending.size) frame.cancel()
}
