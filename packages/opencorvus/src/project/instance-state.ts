import { State } from "./state"
import { currentProjectDirectory } from "./instance-context"
import { InstanceLifecycleContext } from "./instance-lifecycle-context"

export function createInstanceState<S>(
  init: () => S,
  dispose: ((state: Awaited<S>) => Promise<void>) | undefined,
  label: string,
): State.Accessor<S> {
  return State.create(
    currentProjectDirectory,
    () => {
      const lifecycle = InstanceLifecycleContext.tryUse()
      return lifecycle ? lifecycle.runStateInitializer(init) : init()
    },
    dispose,
    label,
  )
}
