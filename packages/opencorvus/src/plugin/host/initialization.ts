import { createInstanceState } from "../../project/instance-state"
import { state } from "./state-and-services"
import { Config } from "../../config/config"
import { pluginFailure } from "./resources"
import { services } from "./operations"
import { Bus } from "../../bus"

const initialization = createInstanceState(
  async () => {
    const current = await state()
    const hooks = current.hooks
    const config = await Config.get()
    for (const entry of hooks) {
      if (!entry.hook.config) continue
      try {
        await entry.hook.config(config)
      } catch (cause) {
        throw pluginFailure("config hook", entry.specifier, cause)
      }
    }
    await services()
    if (!current.host.hasExtension("builtin:plugin-bus-bridge")) {
      await current.host.register({
        id: "builtin:plugin-bus-bridge",
        kind: "subsystem",
        register(ctx) {
          const lifetime = new AbortController()
          const unsub = Bus.subscribeAll(async (input: Bus.Envelope) => {
            const failures: unknown[] = []
            for (const entry of hooks) {
              const hook = entry.hook.event
              if (!hook) continue
              input.signal?.throwIfAborted()
              lifetime.signal.throwIfAborted()
              try {
                await Bus.deliverPluginEvent(
                  input,
                  async (event) => hook({ event: event as Parameters<typeof hook>[0]["event"] }),
                  lifetime.signal,
                )
              } catch (cause) {
                failures.push(pluginFailure("event hook", entry.specifier, cause))
              }
            }
            if (failures.length === 1) throw failures[0]
            if (failures.length) throw new AggregateError(failures, "Plugin event delivery failed")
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
