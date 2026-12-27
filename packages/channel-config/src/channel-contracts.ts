import z from "zod"

export const ChannelFieldType = z.enum(["boolean", "text", "secret"])
export const ChannelId = z.enum([
  "slack",
  "telegram",
  "discord",
  "feishu",
  "whatsapp",
  "googlechat",
  "msteams",
  "line",
  "matrix",
  "mattermost",
  "signal",
  "wecom",
  "dingtalk",
  "clickclack",
  "imessage",
  "irc",
  "nextcloud-talk",
  "nostr",
  "qqbot",
  "raft",
  "reef",
  "sms",
  "synology-chat",
  "tlon",
  "twitch",
  "zalo",
  "zalouser",
])
export const ChannelSurface = z.enum(["panel", "gateway", ...ChannelId.options])

export type ChannelName = z.infer<typeof ChannelId>

export const feishuVerificationError = "Feishu requires FEISHU_VERIFICATION_TOKEN for webhook verification."

const webhookHost = "0.0.0.0"
export const webhookDefaults = Object.freeze({
  feishu: Object.freeze({ host: webhookHost, port: 16666, path: "/feishu" }),
  whatsapp: Object.freeze({ host: webhookHost, port: 16667, path: "/whatsapp" }),
  googlechat: Object.freeze({ host: webhookHost, port: 16668, path: "/googlechat" }),
  msteams: Object.freeze({ host: webhookHost, port: 16669, path: "/msteams" }),
  line: Object.freeze({ host: webhookHost, port: 16670, path: "/line" }),
  mattermost: Object.freeze({ host: webhookHost, port: 16671, path: "/mattermost" }),
  wecom: Object.freeze({ host: webhookHost, port: 16672, path: "/wecom" }),
  dingtalk: Object.freeze({ host: webhookHost, port: 16673, path: "/dingtalk" }),
} as const satisfies Partial<Record<ChannelName, { host: string; port: number; path: string }>>)

export const ChannelFieldPlaceholder = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("example"), value: z.string() }),
  z.object({ kind: z.literal("hint"), key: z.string() }),
])

export type ChannelField = {
  readonly key: string
  readonly labelKey: string
  readonly type: z.infer<typeof ChannelFieldType>
  readonly description: string
  readonly placeholder?: Readonly<z.infer<typeof ChannelFieldPlaceholder>>
  readonly env?: string
  readonly required?: boolean
}

export type ChannelImplementation =
  | { readonly kind: "native" }
  | { readonly kind: "planned"; readonly reason: string }

type Spec = {
  readonly id: ChannelName
  readonly name: string
  readonly schemaName: string
  readonly docsUrl: string
  readonly implementation: ChannelImplementation
  readonly fields: readonly ChannelField[]
}

export function channelDocsUrl(id: ChannelName, locale: string) {
  const prefix = locale.toLowerCase() === "zh-cn" ? "/zh-cn" : ""
  return `https://opencorvus.com${prefix}/channels/${id}/`
}

function freezeField(field: ChannelField): ChannelField {
  return Object.freeze({
    ...field,
    ...(field.placeholder ? { placeholder: Object.freeze({ ...field.placeholder }) } : {}),
  })
}

export function define(
  input: Omit<Spec, "schemaName" | "docsUrl" | "implementation"> &
    Partial<Pick<Spec, "schemaName" | "docsUrl" | "implementation">>,
): Spec {
  const implementation: ChannelImplementation = input.implementation
    ? Object.freeze({ ...input.implementation })
    : Object.freeze({ kind: "native" as const })
  return Object.freeze({
    ...input,
    schemaName: input.schemaName ?? input.name.replace(/[^A-Za-z0-9]/g, ""),
    docsUrl:
      input.docsUrl ??
      (implementation.kind === "planned"
        ? `https://docs.openclaw.ai/channels/${input.id}`
        : channelDocsUrl(input.id, "en")),
    implementation,
    fields: Object.freeze(input.fields.map(freezeField)),
  })
}
