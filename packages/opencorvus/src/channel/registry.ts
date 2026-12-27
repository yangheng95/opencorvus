import z from "zod"
import { Config } from "@/config/config"
import { ChannelSupervisor } from "./supervisor"
import { ChannelCatalog, ChannelFieldPlaceholder, ChannelFieldType, channelState } from "./catalog"

export namespace ChannelRegistry {
  const Field = z.object({
    key: z.string(),
    labelKey: z.string(),
    type: ChannelFieldType,
    placeholder: ChannelFieldPlaceholder.optional(),
  })

  export const RuntimeReason = z.enum([
    "planned",
    "config_error",
    "disabled_by_profile",
    "not_configured",
    "disabled",
    "unavailable_install",
    "starting",
    "running",
    "stopped",
    "error",
  ])

  export const Info = z.object({
    id: z.string(),
    name: z.string(),
    docs_url: z.string().url(),
    status: z.enum(["disabled", "configured", "partial", "missing"]),
    runtime_status: z.enum(["disabled", "unavailable", "starting", "running", "stopped", "error"]),
    runtime_reason: RuntimeReason,
    runtime_detail: z.string(),
    fields: Field.array(),
  })

  export async function list() {
    const config = await Config.get()
    const managed = await ChannelSupervisor.initialize(config)
    const profileDisabled = Boolean(ChannelSupervisor.disabledByProfile())
    return Info.array().parse(
      await Promise.all(
        ChannelCatalog.map(async (item) => {
          const state = channelState(item.id, config.channel?.[item.id] as Record<string, unknown> | undefined, {})
          const runtime =
            item.implementation.kind === "planned"
              ? {
                  runtime_status: "unavailable" as const,
                  runtime_reason: "planned" as const,
                  runtime_detail: item.implementation.reason,
                }
              : state.diagnostic
                ? {
                    runtime_status: "error" as const,
                    runtime_reason: "config_error" as const,
                    runtime_detail: state.diagnostic.message,
                  }
                : managed.status === "disabled"
                  ? {
                      runtime_status: managed.status,
                      runtime_reason: profileDisabled ? ("disabled_by_profile" as const) : ("not_configured" as const),
                      runtime_detail: managed.detail,
                    }
                  : await ChannelSupervisor.channelStatus(item.id)
          return {
            id: item.id,
            name: item.name,
            docs_url: item.docsUrl,
            status: state.status,
            ...runtime,
            fields: item.fields.map((field) => ({
              key: field.key,
              labelKey: field.labelKey,
              type: field.type,
              ...(field.placeholder ? { placeholder: field.placeholder } : {}),
            })),
          }
        }),
      ),
    )
  }
}
