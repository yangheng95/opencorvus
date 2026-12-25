let cursor: { sequence: number; epoch: number } | undefined

export function resetSelectedLiveCursor(): void {
  cursor = undefined
}

export function commitSelectedLiveCursor(watermark: { sequence: number; epoch: number }): void {
  cursor = watermark
}

export function selectedLiveReplayQuery(): Record<string, string> {
  return cursor
    ? { after_live: String(cursor.sequence), after_live_epoch: String(cursor.epoch) }
    : { after_live: "0" }
}

export function markSelectedLiveEventConsumed(event: { live_sequence?: unknown; live_epoch?: unknown }): void {
  const { live_sequence: sequence, live_epoch: epoch } = event
  if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= 0 ||
      typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0) return
  if (!cursor || epoch > cursor.epoch || (epoch === cursor.epoch && sequence > cursor.sequence))
    cursor = { sequence, epoch }
}
