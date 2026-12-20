import type { RuntimeProfile } from "@/runtime/extension-host"
import { createInstanceState } from "../../project/instance-state"
import { Instance } from "../../project/instance"
import { loadState } from "./mount"
import { Config } from "../../config/config"
import type { PluginServiceRegistration } from "@opencorvus-ai/plugin"
import {
  PluginServiceRegistrationSchema,
  type PluginServiceInfo,
  PluginServiceRegistrationError,
  PluginServiceDuplicateIDError,
} from "./contracts"

export const activeProfilesByDirectory = new Map<string, RuntimeProfile>()

export const state = createInstanceState(
  async () => {
    const directory = Instance.directory
    const loaded = await loadState((await Config.get()).plugin ?? [])
    activeProfilesByDirectory.set(directory, loaded.host.profile)
    return { ...loaded, directory }
  },
  async (loaded) => {
    loaded.unregisterLifecycle()
    activeProfilesByDirectory.delete(loaded.directory)
    await loaded.host.dispose()
  },
  "plugin",
)

function registrationList(result: PluginServiceRegistration | PluginServiceRegistration[] | void) {
  if (!result) return []
  return (Array.isArray(result) ? result : [result]).map((registration) =>
    PluginServiceRegistrationSchema.parse(registration),
  )
}

function manifestServiceOwner(entry: { specifier: string; serviceID?: string }) {
  return entry.serviceID ? `${entry.specifier}\u0000${entry.serviceID}` : undefined
}

export const registeredServices = createInstanceState(
  async () => {
    const current = await state()
    const services = new Map<string, PluginServiceInfo>()
    const manifestOwners = new Map<string, { specifier: string; serviceID: string }>()
    const fulfilledManifestOwners = new Set<string>()
    for (const entry of current.hooks) {
      const owner = manifestServiceOwner(entry)
      if (owner && entry.serviceID) {
        manifestOwners.set(owner, { specifier: entry.specifier, serviceID: entry.serviceID })
      }
    }
    for (const entry of current.hooks) {
      if (!entry.hook.service) continue
      let registrations: PluginServiceRegistration[]
      try {
        registrations = registrationList(await entry.hook.service())
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        throw new PluginServiceRegistrationError(
          { message, serviceID: entry.serviceID, specifier: entry.specifier },
          { cause },
        )
      }
      if (entry.serviceID) {
        const mismatch = registrations.find((registration) => registration.id !== entry.serviceID)
        if (mismatch) {
          throw new PluginServiceRegistrationError({
            message: `Manifest plugin declared service ${entry.serviceID} but registered ${mismatch.id}`,
            serviceID: entry.serviceID,
            specifier: entry.specifier,
          })
        }
        const owner = manifestServiceOwner(entry)
        if (registrations.length > 0 && owner) fulfilledManifestOwners.add(owner)
      }
      for (const registration of registrations) {
        const existing = services.get(registration.id)
        if (existing) {
          const error = new PluginServiceDuplicateIDError({
            message: `Plugin service ${registration.id} is registered by both ${existing.specifier} and ${entry.specifier}`,
            serviceID: registration.id,
            firstSpecifier: existing.specifier,
            secondSpecifier: entry.specifier,
          })
          throw error
        }
        services.set(registration.id, { ...registration, specifier: entry.specifier })
      }
    }
    for (const [owner, manifest] of manifestOwners) {
      if (fulfilledManifestOwners.has(owner)) continue
      throw new PluginServiceRegistrationError({
        message: `Manifest plugin did not register declared service ${manifest.serviceID}`,
        serviceID: manifest.serviceID,
        specifier: manifest.specifier,
      })
    }
    if (services.size > 0 && !current.host.hasExtension("builtin:plugin-services")) {
      await current.host.register({
        id: "builtin:plugin-services",
        kind: "subsystem",
        register(ctx) {
          for (const [serviceID, serviceInfo] of services) {
            ctx.registerService(serviceID, serviceInfo)
          }
        },
      })
    }
    return services
  },
  undefined,
  "plugin-services",
)
