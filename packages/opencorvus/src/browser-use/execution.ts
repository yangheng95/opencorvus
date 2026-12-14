import type { Page } from "playwright-core"
import {
  BrowserUseError,
  browserCancellation,
  normalizeBrowserError,
  type BrowserAction,
  type BrowserSessionParams,
  type BrowserWorkerCancel,
  type BrowserWorkerRequest,
} from "./protocol"

// A fresh isolated page already inherits the context's viewport. Only an
// explicit override belongs to this page, and it must apply before navigation.
export async function configureIsolatedTabViewport(
  page: Pick<Page, "viewportSize" | "setViewportSize">,
  override?: BrowserSessionParams["viewport"],
) {
  if (override) await page.setViewportSize(override)
  const viewport = page.viewportSize()
  if (!viewport || (override && (viewport.width !== override.width || viewport.height !== override.height))) {
    throw new BrowserUseError("BROWSER_WORKER_ERROR", "Isolated tab viewport could not be established.", {
      requested: override, actual: viewport,
    })
  }
  return viewport
}

// A cancellation is only valid for its original request in this worker.
export class BrowserWorkerCalls {
  private readonly running = new Map<string, { ownerKey: string; controller: AbortController }>()

  async run<T>(req: BrowserWorkerRequest, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    this.running.set(req.id, { ownerKey: req.ownerKey, controller })
    try {
      return await fn(controller.signal)
    } finally {
      this.running.delete(req.id)
    }
  }

  cancel(message: BrowserWorkerCancel): void {
    const call = this.running.get(message.id)
    if (call?.ownerKey === message.ownerKey) call.controller.abort(browserCancellation(message.code))
  }
}

function failure(error: unknown) {
  const { code, message, details } = normalizeBrowserError(error)
  return { code, message, ...(Object.keys(details).length > 0 ? { details } : {}) }
}

export async function runBrowserActions(
  actions: BrowserAction[],
  signal: AbortSignal,
  execute: (action: BrowserAction) => Promise<Record<string, unknown>>,
  readback: () => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const completed: Array<{ index: number; kind: BrowserAction["kind"]; detail: Record<string, unknown> }> = []
  let failed
  for (const [index, action] of actions.entries()) {
    try {
      signal.throwIfAborted()
      const detail = await execute(action)
      completed.push({ index, kind: action.kind, detail })
    } catch (error) {
      failed = { index, kind: action.kind, ...failure(error) }
      break
    }
  }

  const receipt = {
    ok: !failed,
    completed_actions: completed,
    ...(failed ? { failed_action: failed } : {}),
  }
  if (failed && signal.aborted) return receipt
  try {
    signal.throwIfAborted()
    const observation = await readback()
    signal.throwIfAborted()
    return { ...receipt, ...observation }
  } catch (error) {
    // An observation failure must not make a successful click look retryable.
    return { ...receipt, readback_error: failure(error) }
  }
}

export async function typeBrowserText(
  text: string,
  signal: AbortSignal,
  send: (character: string) => Promise<void>,
): Promise<void> {
  let typed = 0
  try {
    // Playwright types a whole string in one command. Split at Unicode code
    // points so a handoff can stop input without separating surrogate pairs.
    for (const character of text) {
      signal.throwIfAborted()
      await send(character)
      typed++
    }
  } catch (error) {
    const cause = normalizeBrowserError(error)
    throw new BrowserUseError(cause.code, cause.message, { ...cause.details, typed_code_points: typed })
  }
}
