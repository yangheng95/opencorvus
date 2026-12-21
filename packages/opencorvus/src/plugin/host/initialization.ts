import { createInstanceState } from "../../project/instance-state"
import { state } from "./state-and-services"
import { pluginFailure } from "./resources"
import { Bus } from "../../bus"

const initialization = createInstanceState(
  async () => {
    const current = await state()
    if (!current.host.hasExtension("builtin:plugin-bus-bridge")) {
      await current.host.register({
        id: "builtin:plugin-bus-bridge",
        kind: "subsystem",
        register(ctx) {
          const lifetime = new AbortController()
          const unsub = Bus.subscribeAll(async (input: Bus.Envelope) => {
            const generation = current.current
            await generation.run(async () => {
              const failures: unknown[] = []
              for (const entry of generation.hooks) {
                const hook = entry.hook.event
                if (!hook) continue
                input.signal?.throwIfAborted()
                lifetime.signal.throwIfAborted()
                try {
                  await Bus.deliverPluginEvent(
                    input,
                    async (event) => hook({ signal: event.signal, event: event as Parameters<typeof hook>[0]["event"] }),
                    lifetime.signal,
                  )
                } catch (cause) {
                  failures.push(pluginFailure("event hook", entry.specifier, cause))
                }
              }
              if (failures.length === 1) throw failures[0]
              if (failures.length) throw new AggregateError(failures, "Plugin event delivery failed")
            })
          })
          ctx.onDispose(() => lifetime.abort())
          ctx.onDispose(unsub)
        },
      })
    }
  },
  undefined,
  "plugin-initialization",
)

export async function init() {
  await initialization()
}
