import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { type ParseError, parse as parseJsonc } from "jsonc-parser"
import type { Hooks, PluginServiceRegistration } from "@opencorvus-ai/plugin"
import type { PhysicalProviderHooks } from "../physical-provider-hooks"
import { Log } from "../../util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export type RuntimeHooks = Hooks & PhysicalProviderHooks
export type HookEntry = {
  owner: "internal" | "project"
  specifier: string
  serviceID?: string
  revision: string
  hook: RuntimeHooks
}
export const log = Log.create({ service: "plugin" })

export const PluginServiceNotFoundError = NamedError.create(
  "PluginServiceNotFoundError",
  z.object({
    message: z.string(),
    serviceID: z.string(),
  }),
)

export const PluginServiceRegistrationError = NamedError.create(
  "PluginServiceRegistrationError",
  z.object({
    message: z.string(),
    serviceID: z.string().optional(),
    specifier: z.string().optional(),
  }),
)

// ID = identifier. Duplicate plugin service identifiers would make route
// ownership ambiguous, so startup keeps this as a hard registration error.
export const PluginServiceDuplicateIDError = NamedError.create(
  "PluginServiceDuplicateIDError",
  z.object({
    message: z.string(),
    serviceID: z.string(),
    firstSpecifier: z.string(),
    secondSpecifier: z.string(),
  }),
)

export type PluginServiceInfo = PluginServiceRegistration & {
  specifier: string
}

export const PluginServiceRegistrationSchema = z.object({
  id: z.string().min(1),
  app: z.custom<PluginServiceRegistration["app"]>(
    (value) =>
      typeof value === "object" && value !== null && typeof (value as { fetch?: unknown }).fetch === "function",
    "Plugin service app.fetch must be callable",
  ),
})

export const PluginManifest = z.object({
  packageSpecifier: z.string().min(1),
  serviceID: z.string().min(1),
  backendExport: z.string().min(1),
  overlayExport: z.string().min(1).optional(),
  resources: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.enum(["worker", "asset", "runtime"]),
      path: z.string().min(1).optional(),
      paths: z
        .object({
          win32: z.string().min(1).optional(),
          linux: z.string().min(1).optional(),
          darwin: z.string().min(1).optional(),
        })
        .optional(),
    }),
  ),
})

export function pluginFileKind(specifier: string) {
  const file = specifier.startsWith("file://") ? fileURLToPath(specifier) : specifier
  const suffix = file.slice(file.lastIndexOf(".")).toLowerCase()
  if (suffix === ".jsonc") return "jsonc"
  if (suffix === ".json") return "json"
  return "module"
}

export function readPluginManifest(plugin: string) {
  const manifestPath = plugin.startsWith("file://") ? fileURLToPath(plugin) : plugin
  const raw = readFileSync(manifestPath, "utf8")
  const errors: ParseError[] = []
  const parsed: unknown = pluginFileKind(manifestPath) === "jsonc"
    ? parseJsonc(raw, errors, { allowTrailingComma: true })
    : JSON.parse(raw)
  if (errors.length) throw new Error(`Invalid plugin manifest ${plugin} at offset ${errors[0]!.offset}`)
  return { manifestPath, raw, manifest: PluginManifest.parse(parsed) }
}
