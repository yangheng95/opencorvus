let requestDrain: (() => void) | undefined

export function installSchedulerMessageDrainSignal(request: () => void): Disposable {
  const previous = requestDrain
  requestDrain = request
  return {
    [Symbol.dispose]() {
      if (requestDrain === request) requestDrain = previous
    },
  }
}

export function signalSchedulerMessageDrain(): void {
  requestDrain?.()
}
