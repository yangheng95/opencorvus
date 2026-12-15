import { Context } from "../util/context"

export interface InstanceLifecycleCapabilities {
  reenter<R>(input: { directory: string; admission?: "identity" | "runtime"; fn: () => R }): Promise<Awaited<R> | undefined>
  registerHealthCheck(label: string, check: () => void): void
  runAsActivity<R>(fn: () => Promise<R>): Promise<R>
  runOutside<R>(fn: () => R): R
  runStateInitializer<S>(init: () => S): S
}

const storage = Context.create<InstanceLifecycleCapabilities>("instance-lifecycle")

export const InstanceLifecycleContext = {
  use(): InstanceLifecycleCapabilities {
    return storage.use()
  },
  tryUse(): InstanceLifecycleCapabilities | undefined {
    return storage.tryUse()
  },
}

export function provideInstanceLifecycleContext<R>(capabilities: InstanceLifecycleCapabilities, fn: () => R): R {
  return storage.provide(capabilities, fn)
}

export function withoutInstanceLifecycleContext<R>(fn: () => R): R {
  return storage.without(fn)
}
