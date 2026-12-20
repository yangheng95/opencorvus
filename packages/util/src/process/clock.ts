const DEADLINE_CLOCK_INTERVAL_MS = 25

type DeadlineEntry = { deadlineAt: number; expire(): void }

const deadlineEntries = new Map<symbol, DeadlineEntry>()

const deadlineClockCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))

const waitForDeadlineClock = (
  Atomics as unknown as {
    waitAsync(
      array: Int32Array,
      index: number,
      value: number,
      timeout: number,
    ): {
      value: string | Promise<string>
    }
  }
).waitAsync

let deadlineClockRunning = false

let deadlineKeepalive: ReturnType<typeof setInterval> | undefined

function stopDeadlineKeepaliveWhenIdle() {
  if (deadlineEntries.size || !deadlineKeepalive) return
  clearInterval(deadlineKeepalive)
  deadlineKeepalive = undefined
}

function expireDeadlines() {
  const now = Date.now()
  for (const [id, entry] of deadlineEntries) {
    if (entry.deadlineAt > now) continue
    deadlineEntries.delete(id)
    entry.expire()
  }
  stopDeadlineKeepaliveWhenIdle()
}

async function runDeadlineClock() {
  if (deadlineClockRunning) return
  deadlineClockRunning = true
  try {
    while (deadlineEntries.size) {
      expireDeadlines()
      if (!deadlineEntries.size) break
      await waitForDeadlineClock(deadlineClockCell, 0, 0, DEADLINE_CLOCK_INTERVAL_MS).value
    }
  } finally {
    deadlineClockRunning = false
    stopDeadlineKeepaliveWhenIdle()
    // A deadline can be registered after the loop observes an empty map but
    // before the running flag is released.
    if (deadlineEntries.size) void runDeadlineClock()
  }
}

export function scheduleDeadline(deadlineAt: number, expire: () => void): () => void {
  if (deadlineAt <= Date.now()) {
    expire()
    return () => undefined
  }
  const id = Symbol("process-deadline")
  deadlineEntries.set(id, { deadlineAt, expire })
  // The empty interval only keeps an admission-only deadline alive in hosts
  // where a pending Promise is not an event-loop root. Expiration itself is
  // driven by Atomics.waitAsync, outside the host timer queue.
  deadlineKeepalive ??= setInterval(() => undefined, 1_000)
  void runDeadlineClock()
  return () => {
    deadlineEntries.delete(id)
    stopDeadlineKeepaliveWhenIdle()
  }
}
