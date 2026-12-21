import type { RuntimeProfile } from "@/runtime/extension-host"
import { createInstanceState } from "../../project/instance-state"
import { Instance } from "../../project/instance"
import { loadState, prepareGeneration } from "./mount"
import { Config } from "../../config/config"
import { Lock } from "@/util/lock"

export const activeProfilesByDirectory = new Map<string, RuntimeProfile>()

const mounted = createInstanceState(
  async () => {
    const directory = Instance.directory
    const loaded = await loadState(await Config.get())
    activeProfilesByDirectory.set(directory, loaded.host.profile)
    return loaded
  },
  async loaded => {
    loaded.unregisterLifecycle()
    activeProfilesByDirectory.delete(loaded.directory)
    try {
      await loaded.host.dispose()
    } finally {
      await loaded.current.retire()
    }
  },
  "plugin",
)

export function sameSpecifiers(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((specifier, index) => specifier === right[index])
}

export async function reconcilePlugins(config: Config.Info) {
  const existing = mounted.peek(Instance.directory)
  if (!existing) return
  const loaded = await existing
  if (sameSpecifiers(loaded.current.specifiers, config.plugin ?? [])) return
  await using lock = await Lock.write("plugin-generation:" + Instance.directory)
  if (sameSpecifiers(loaded.current.specifiers, config.plugin ?? [])) return
  const next = await prepareGeneration(config)
  try {
    for (const id of next.services.keys()) {
      if (!loaded.current.services.has(id) && loaded.host.listServices().has(id))
        throw new Error("Plugin service shadows a mounted extension: " + id)
    }
  } catch (error) {
    await next.retire()
    throw error
  }
  await loaded.replace(next)
}

export function state() {
  // A mounted host is already the committed execution surface. Re-reading
  // configuration inside a running hook can deadlock the writer draining it.
  return mounted.peek(Instance.directory) ?? Config.withConfigGenerationRead(() => mounted())
}
