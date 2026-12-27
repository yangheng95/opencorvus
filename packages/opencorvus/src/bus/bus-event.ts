import z from "zod"
import type { ZodType } from "zod"

export namespace BusEvent {
  export const NotifyDescriptorSchema = z.object({
    tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    badge: z.boolean().optional(),
  })
  export type NotifyDescriptor = z.infer<typeof NotifyDescriptorSchema>
  export type NotifyResolver<Properties extends ZodType> = (
    payload: z.infer<Properties>,
  ) => NotifyDescriptor | undefined

  export interface ScopedNotifyResolver {
    readonly resolve: (payload: Record<string, unknown>) => NotifyDescriptor | undefined
  }

  export type NotifyRule<Properties extends ZodType> =
    | NotifyDescriptor
    | NotifyResolver<Properties>
    | ScopedNotifyResolver

  export function notifyResolver<S extends ZodType>(
    schema: S,
    resolve: (payload: z.output<S>) => NotifyDescriptor | undefined,
  ): ScopedNotifyResolver {
    return {
      resolve: (payload) => resolve(schema.parse(payload)),
    }
  }

  export type Projection = {
    rebuildable: boolean
    peer?: { sessionID: string; lane: "assistant" | "tool" | "refresh"; messageID?: string }
  }

  export interface Definition<Type extends string = string, Properties extends ZodType = ZodType> {
    type: Type
    properties: Properties
    notify?: NotifyRule<Properties>
    projection?(properties: z.output<Properties>): Projection
  }

  const registry = new Map<string, Definition>()

  export function define<Type extends string, Properties extends ZodType>(
    type: Type,
    properties: Properties,
    notify?: NotifyRule<Properties>,
    projection?: (properties: z.output<Properties>) => Projection,
  ) {
    if (registry.has(type)) {
      throw new Error(`BusEvent duplicate event type registration: ${type}`)
    }
    const result = {
      type,
      properties,
      notify,
      projection,
    }
    registry.set(type, result)
    return result
  }

  export function resolveNotify(type: string, payload: Record<string, unknown>): NotifyDescriptor | undefined {
    const def = registry.get(type)
    if (!def?.notify) return undefined
    if (typeof def.notify === "function") {
      const descriptor = def.notify(def.properties.parse(payload))
      return descriptor ? NotifyDescriptorSchema.parse(descriptor) : undefined
    }
    if ("resolve" in def.notify) {
      const descriptor = def.notify.resolve(payload)
      return descriptor ? NotifyDescriptorSchema.parse(descriptor) : undefined
    }
    return NotifyDescriptorSchema.parse(def.notify)
  }

  function compareEventTypes(left: string, right: string): number {
    return left.localeCompare(right, "en-US")
  }

  export function notifyTypes(): string[] {
    return [...registry.values()]
      .filter((definition) => definition.notify !== undefined)
      .map((definition) => definition.type)
      .sort(compareEventTypes)
  }

  export function parseProperties<Properties extends ZodType>(
    def: Definition<string, Properties>,
    properties: unknown,
  ): z.output<Properties> {
    return def.properties.parse(properties)
  }

  export function payloads() {
    const payloadSchemas = [...registry.entries()]
      .sort(([left], [right]) => compareEventTypes(left, right))
      .map(([type, def]) => {
        return z
          .object({
            type: z.literal(type),
            properties: def.properties,
          })
          .meta({
            ref: "Event" + "." + def.type,
          })
      })
    return z
      .discriminatedUnion("type", payloadSchemas as [typeof payloadSchemas[number], ...typeof payloadSchemas])
      .meta({
        ref: "Event",
      })
  }
}
