import {
  type BrowserPreviewNativeLease, type BrowserPreviewNativeRequestKind, type BrowserPreviewNativeRequestOwner,
  DetachedBrowserPreviewNativeLeaseError,
} from "./BrowserPreviewPanel.contract"

// This tail belongs to the mounted tab. A replacement task must wait for
// the previous surface to release its lease before acquiring its own.
export function createNativeTransitions() {
  let nativeLeaseTransitionTail = Promise.resolve()

  function runNativeLeaseTransition<T>(operation: () => Promise<T>): Promise<T> {
    const previous = nativeLeaseTransitionTail
    let release: () => void = () => undefined
    nativeLeaseTransitionTail = new Promise<void>((resolve) => {
      release = resolve
    })
    return previous.then(operation).finally(release)
  }

  return { runNativeLeaseTransition, awaitNativeTransitions: () => nativeLeaseTransitionTail }
}

export function createNativeCommands(activeNativeLease: () => BrowserPreviewNativeLease | undefined) {
  function runNativeLeaseCommand<T>(
    lease: BrowserPreviewNativeLease,
    kind: BrowserPreviewNativeRequestKind,
    operation: () => Promise<T>,
    settlement: {
      success?: (value: T, owner: BrowserPreviewNativeRequestOwner) => void | Promise<void>
      failure?: (error: unknown, owner: BrowserPreviewNativeRequestOwner) => void | Promise<void>
    } = {},
    requireActive = true,
  ): Promise<T> {
    const requestID = ++lease.nextRequestID
    const owner: BrowserPreviewNativeRequestOwner = {
      leaseKey: lease.key,
      kind,
      requestID,
      navigationOwner: 0,
    }
    const previous = lease.commandTail
    let release: () => void = () => undefined
    lease.commandTail = new Promise<void>((resolve) => {
      release = resolve
    })
    return previous
      .then(async () => {
        if (requireActive && activeNativeLease() !== lease) {
          throw new DetachedBrowserPreviewNativeLeaseError()
        }
        if (kind === "navigation") lease.navigationOwner += 1
        owner.navigationOwner = lease.navigationOwner
        lease.activeRequest[kind] = requestID
        try {
          const value = await operation()
          await settlement.success?.(value, owner)
          return value
        } catch (error) {
          await settlement.failure?.(error, owner)
          throw error
        } finally {
          if (lease.activeRequest[kind] === requestID) delete lease.activeRequest[kind]
        }
      })
      .finally(release)
  }

  function observeSettledNativeLeaseCommand(result: Promise<unknown>): void {
    void result.catch(() => undefined)
  }

  const requestOwnerIsCurrent = (
    lease: BrowserPreviewNativeLease,
    owner: BrowserPreviewNativeRequestOwner,
    requireActive = true,
  ): boolean =>
    (!requireActive || activeNativeLease() === lease) &&
    owner.leaseKey === lease.key &&
    lease.activeRequest[owner.kind] === owner.requestID &&
    (owner.kind !== "current-page" || owner.navigationOwner === lease.navigationOwner)

  return { runNativeLeaseCommand, observeSettledNativeLeaseCommand, requestOwnerIsCurrent }
}
