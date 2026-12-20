import { createSignal } from "solid-js"

/** Ownership follows navigation, independently of the request that stop clears. */
export function composerStopScope(revision: number, directory: string, source?: { kind: string; id: string } | null) {
  return JSON.stringify([revision, directory, source?.kind, source?.id])
}

/** Each invocation owns its completion, including an A → B → A selection. */
export function createComposerStopOwner(target: () => string) {
  let generation = 0
  const [current, setCurrent] = createSignal<{ target: string; generation: number }>()
  return {
    pending: () => current()?.target === target(),
    retire: () => setCurrent(undefined),
    begin(expected: string) {
      if (target() !== expected || current()?.target === expected) return
      const operation = { target: expected, generation: ++generation }
      setCurrent(operation)
      const owns = () => current() === operation && target() === expected
      return {
        owns,
        finish: () => {
          if (current() === operation) setCurrent(undefined)
        },
      }
    },
  }
}
