import { createSignal } from "solid-js"
import type { ComposerProjectOperation } from "./workspace"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"

export interface ComposerUploadToken {
  readonly operation: ComposerProjectOperation
  readonly authority: ApiAuthority
  readonly settled: Promise<void>
  readonly release: () => void
}

/** File and folder inputs share this component-owned set of live operations. */
export function createComposerUploadLifetime() {
  const [tokens, setTokens] = createSignal<ReadonlySet<ComposerUploadToken>>(new Set())
  let disposed = false
  const isCurrent = (token: ComposerUploadToken): boolean =>
    tokens().has(token) && token.operation.isCurrent() && isApiAuthorityCurrent(token.authority)
  return {
    count: () => [...tokens()].filter(isCurrent).length,
    register(operation: ComposerProjectOperation, authority = captureApiAuthority()): ComposerUploadToken {
      if (disposed) throw new Error("Composer upload lifetime is disposed")
      const { promise: settled, resolve: release } = Promise.withResolvers<void>()
      const token = { operation, authority, settled, release }
      setTokens((current) => new Set([...current, token]))
      return token
    },
    isCurrent,
    has: (token: ComposerUploadToken): boolean => tokens().has(token),
    async waitForEarlierUploads(token: ComposerUploadToken): Promise<void> {
      if (!isCurrent(token)) return
      // Capture and transport run concurrently. Only publication follows input order.
      for (const earlier of tokens()) {
        if (earlier === token) break
        if (isCurrent(earlier)) await earlier.settled
      }
    },
    finish(token: ComposerUploadToken): void {
      token.release()
      setTokens((current) => {
        const next = new Set(current)
        next.delete(token)
        return next
      })
    },
    dispose(): void {
      disposed = true
      for (const token of tokens()) token.release()
      setTokens(new Set<ComposerUploadToken>())
    },
  }
}
