import path from "node:path"
import z from "zod"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withSharedJsonFactLock } from "@/util/process-lock"
import { ExpertSquadIDSchema } from "./id"
import { ExpertSquadNamespaceSchema } from "./id"
import { ExpertSquadPackageLocations } from "./locations"
import type { ExpertSquadConfiguration } from "./protocol-schema"

const ConfigurationFieldTypeSchema = z.enum(["boolean", "text", "secret"])
const ConfigurationValueSchema = z.union([z.string().min(1), z.boolean()])
const TypedConfigurationEntrySchema = z
  .object({
    type: ConfigurationFieldTypeSchema,
    value: ConfigurationValueSchema,
  })
  .strict()
const StoredConfigurationEntrySchema = z.union([TypedConfigurationEntrySchema, ConfigurationValueSchema])
const StoredConfigurationSchema = z.record(
  z.string().min(1),
  z.record(z.string().regex(/^[a-z][a-z0-9_]*$/), StoredConfigurationEntrySchema),
)

const ExpertSquadConfigurationIdentitySchema = z
  .object({
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    projectID: z.string().min(1).nullable(),
    namespace: ExpertSquadNamespaceSchema,
    id: ExpertSquadIDSchema,
  })
  .strict()
  .superRefine((identity, context) => {
    if (identity.installationScope === "project" && identity.projectID === null) {
      context.addIssue({ code: "custom", path: ["projectID"], message: "project configuration requires projectID" })
    }
    if (identity.installationScope === "global" && identity.projectID !== null) {
      context.addIssue({ code: "custom", path: ["projectID"], message: "global configuration cannot use projectID" })
    }
  })
type ExpertSquadConfigurationIdentity = z.output<typeof ExpertSquadConfigurationIdentitySchema>

export const ExpertSquadConfigurationUpdateSchema = z
  .object({
    id: ExpertSquadIDSchema,
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    updates: z.record(z.string(), z.union([z.string(), z.boolean(), z.null()])),
  })
  .strict()

const ExpertSquadConfigurationFieldStateSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    description: z.string().optional(),
    type: z.enum(["boolean", "text", "secret"]),
    required: z.boolean(),
    placeholder: z.string().optional(),
    configured: z.boolean(),
    value: z.union([z.string(), z.boolean()]).optional(),
  })
  .strict()

export const ExpertSquadConfigurationResponseSchema = z
  .object({
    id: ExpertSquadIDSchema,
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    namespace: ExpertSquadNamespaceSchema,
    fields: z.array(ExpertSquadConfigurationFieldStateSchema),
  })
  .strict()

type StoredConfiguration = z.output<typeof StoredConfigurationSchema>
type StoredConfigurationEntry = z.output<typeof StoredConfigurationEntrySchema>
type ConfigurationValue = z.output<typeof ConfigurationValueSchema>
type NormalizedStoredEntry = {
  type: "boolean" | "text" | "secret" | "legacy_string"
  value: ConfigurationValue
}

function normalizeStoredEntry(entry: StoredConfigurationEntry): NormalizedStoredEntry {
  if (typeof entry === "object" && entry !== null) {
    return { type: entry.type, value: entry.value }
  }
  return {
    type: typeof entry === "boolean" ? "boolean" : "legacy_string",
    value: entry,
  }
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String((error as { code?: unknown }).code) === "ENOENT"
  )
}

export namespace ExpertSquadConfigurationStore {
  const filename = "expert-squad-configuration.json"
  const writeLocks = new Map<string, Promise<unknown>>()

  function filepath(): string {
    return path.join(Global.Path.data, filename)
  }

  async function read(): Promise<StoredConfiguration> {
    try {
      return StoredConfigurationSchema.parse(await Filesystem.readJson(filepath()))
    } catch (error) {
      if (isEnoent(error)) return {}
      throw new Error(
        `Failed to read expert squad configuration ${filepath()}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
  }

  async function write(value: StoredConfiguration): Promise<void> {
    await Filesystem.writeAtomic(
      filepath(),
      `${JSON.stringify(StoredConfigurationSchema.parse(value), null, 2)}\n`,
      0o600,
    )
  }

  /**
   * Read, change and replace the Expert Squad configuration under one
   * cross-process lock. A module-level promise chain only ordered writers
   * inside one process, so a second backend on the same data root could drop
   * an assignment it never read.
   */
  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    return withSharedJsonFactLock({
      locks: writeLocks,
      filepath: filepath(),
      empty: "{}\n",
      mode: 0o600,
      run: operation,
    })
  }

  function fieldMap(configuration: ExpertSquadConfiguration) {
    return new Map(configuration.fields.map((field) => [field.key, field]))
  }

  function storageKey(identity: ExpertSquadConfigurationIdentity): string {
    const parsed = ExpertSquadConfigurationIdentitySchema.parse(identity)
    return [parsed.installationScope, parsed.projectID ?? "global", parsed.namespace, parsed.id].join("/")
  }

  function validateUpdate(field: ExpertSquadConfiguration["fields"][number], value: unknown): StoredConfigurationEntry {
    if (field.type === "boolean") {
      if (typeof value !== "boolean") throw new Error(`Expert squad configuration ${field.key} requires a boolean`)
      return { type: "boolean", value }
    }
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`Expert squad configuration ${field.key} requires a non-empty string`)
    }
    return { type: field.type, value }
  }

  function storedCompatibilityError(
    field: ExpertSquadConfiguration["fields"][number],
    raw: StoredConfigurationEntry,
  ): string | undefined {
    const entry = normalizeStoredEntry(raw)
    if (field.type === "boolean") {
      if (typeof entry.value !== "boolean" || entry.type !== "boolean") {
        return `${field.key} (expected boolean, stored ${entry.type})`
      }
      return undefined
    }
    if (typeof entry.value !== "string" || entry.value.trim().length === 0) {
      return `${field.key} (expected non-empty string, stored ${typeof entry.value})`
    }
    if (field.type === "text" && entry.type === "secret") {
      return `${field.key} (expected text, stored secret)`
    }
    return undefined
  }

  function compatibleValueForField(
    field: ExpertSquadConfiguration["fields"][number],
    raw: StoredConfigurationEntry | undefined,
  ): ConfigurationValue | undefined {
    if (raw === undefined) return undefined
    if (storedCompatibilityError(field, raw) !== undefined) return undefined
    return normalizeStoredEntry(raw).value
  }

  export async function assertStoredCompatible(input: {
    identity: ExpertSquadConfigurationIdentity
    configuration?: ExpertSquadConfiguration
  }): Promise<void> {
    if (!input.configuration) return
    const identity = ExpertSquadConfigurationIdentitySchema.parse(input.identity)
    const stored = (await read())[storageKey(identity)]
    if (!stored) return
    const mismatches: string[] = []
    for (const field of input.configuration.fields) {
      const raw = stored[field.key]
      if (raw === undefined) continue
      const mismatch = storedCompatibilityError(field, raw)
      if (mismatch) mismatches.push(mismatch)
    }
    if (mismatches.length > 0) {
      throw new Error(
        `Expert squad ${identity.id} cannot replace this package because stored configuration is incompatible with the new schema: ${mismatches.join(", ")}. Clear or update the conflicting configuration field(s) before replacing the package.`,
      )
    }
  }

  export async function inspect(input: {
    identity: ExpertSquadConfigurationIdentity
    configuration: ExpertSquadConfiguration
  }) {
    const identity = ExpertSquadConfigurationIdentitySchema.parse(input.identity)
    const values = (await read())[storageKey(identity)] ?? {}
    return ExpertSquadConfigurationResponseSchema.parse({
      id: identity.id,
      installationScope: identity.installationScope,
      namespace: identity.namespace,
      fields: input.configuration.fields.map((field) => {
        const value = compatibleValueForField(field, values[field.key])
        return {
          ...field,
          configured: value !== undefined,
          ...(field.type !== "secret" && value !== undefined ? { value } : {}),
        }
      }),
    })
  }

  export async function update(input: {
    identity: ExpertSquadConfigurationIdentity
    configuration: ExpertSquadConfiguration
    updates: Record<string, string | boolean | null>
  }) {
    const identity = ExpertSquadConfigurationIdentitySchema.parse(input.identity)
    const id = identity.id
    const key = storageKey(identity)
    const fields = fieldMap(input.configuration)
    return serialized(async () => {
      const stored = await read()
      const current = { ...(stored[key] ?? {}) }
      for (const [fieldKey, next] of Object.entries(input.updates)) {
        if (!fields.has(fieldKey) && !(next === null && Object.prototype.hasOwnProperty.call(current, fieldKey))) {
          throw new Error(`Expert squad ${id} does not declare configuration field ${fieldKey}`)
        }
      }
      for (const [fieldKey, next] of Object.entries(input.updates)) {
        if (next === null) delete current[fieldKey]
        else current[fieldKey] = validateUpdate(fields.get(fieldKey)!, next)
      }
      const next = { ...stored }
      if (Object.keys(current).length === 0) delete next[key]
      else next[key] = current
      await write(next)
      return inspect({ identity, configuration: input.configuration })
    })
  }

  export async function remove(identity: ExpertSquadConfigurationIdentity): Promise<boolean> {
    const key = storageKey(identity)
    return serialized(async () => {
      const stored = await read()
      if (!Object.hasOwn(stored, key)) return false
      const next = { ...stored }
      delete next[key]
      await write(next)
      return true
    })
  }

  export async function values(input: {
    identity: ExpertSquadConfigurationIdentity
    configuration?: ExpertSquadConfiguration
  }) {
    if (!input.configuration) return {}
    const identity = ExpertSquadConfigurationIdentitySchema.parse(input.identity)
    const stored = (await read())[storageKey(identity)] ?? {}
    const values: Record<string, ConfigurationValue> = {}
    for (const field of input.configuration.fields) {
      const value = compatibleValueForField(field, stored[field.key])
      if (value === undefined) continue
      values[field.key] = value
    }
    return Object.freeze(values)
  }
}
