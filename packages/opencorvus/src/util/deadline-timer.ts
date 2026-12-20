const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Arm a wall-clock deadline timer without 32-bit setTimeout overflow. */
export function armDeadlineTimer(deadlineAt: number, onExpire: () => void, unref = false): () => void {
  let active = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    if (!active) return
    const remaining = deadlineAt - Date.now()
    if (remaining <= MAX_TIMER_DELAY_MS) {
      timer = setTimeout(
        () => {
          if (!active) return
          if (Date.now() < deadlineAt) return arm()
          active = false
          timer = undefined
          onExpire()
        },
        Math.max(0, remaining),
      )
    } else {
      timer = setTimeout(arm, MAX_TIMER_DELAY_MS)
    }
    if (unref) timer.unref?.()
  }
  arm()
  return () => {
    active = false
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
}
