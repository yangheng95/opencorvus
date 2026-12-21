import { teardownApp } from "../services/init"

// ── Module teardown ──
// Centralised cleanup for top-level document/window listeners and the Solid root.
// Triggered on final pagehide and on Vite HMR dispose so subsequent module
// re-executions don't stack duplicate handlers and effects.
export const moduleTeardown = new AbortController()

export const disposers: Array<() => void> = []

export function runModuleTeardown() {
  if (moduleTeardown.signal.aborted) return
  moduleTeardown.abort()
  for (const dispose of disposers.splice(0)) {
    try { dispose() } catch (error) { console.error("[overlay] module cleanup failed", error) }
  }
  teardownApp()
}

export const listenerOpts = { signal: moduleTeardown.signal } as const
