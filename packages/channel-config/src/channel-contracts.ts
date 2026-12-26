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
export const webhookDefaults = {
  feishu: { host: webhookHost, port: 16666, path: "/feishu" },
  whatsapp: { host: webhookHost, port: 16667, path: "/whatsapp" },
  googlechat: { host: webhookHost, port: 16668, path: "/googlechat" },
  msteams: { host: webhookHost, port: 16669, path: "/msteams" },
  line: { host: webhookHost, port: 16670, path: "/line" },
  mattermost: { host: webhookHost, port: 16671, path: "/mattermost" },
  wecom: { host: webhookHost, port: 16672, path: "/wecom" },
  dingtalk: { host: webhookHost, port: 16673, path: "/dingtalk" },
} as const satisfies Partial<Record<ChannelName, { host: string; port: number; path: string }>>

export const ChannelFieldPlaceholder = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("example"), value: z.string() }),
  z.object({ kind: z.literal("hint"), key: z.string() }),
])

export type ChannelField = {
  key: string
  labelKey: string
  type: z.infer<typeof ChannelFieldType>
  description: string
  placeholder?: z.infer<typeof ChannelFieldPlaceholder>
  env?: string
  required?: boolean
}

export type ChannelImplementation = { kind: "native" } | { kind: "planned"; reason: string }

type Spec = {
  id: ChannelName
  name: string
  schemaName: string
  docsUrl: string
  implementation: ChannelImplementation
  fields: readonly ChannelField[]
}

export function channelDocsUrl(id: ChannelName, locale: string) {
  const prefix = locale.toLowerCase() === "zh-cn" ? "/zh-cn" : ""
  return `https://opencorvus.com${prefix}/channels/${id}/`
}

export function define(
  input: Omit<Spec, "schemaName" | "docsUrl" | "implementation"> &
    Partial<Pick<Spec, "schemaName" | "docsUrl" | "implementation">>,
): Spec {
  return {
    ...input,
    schemaName: input.schemaName ?? input.name.replace(/[^A-Za-z0-9]/g, ""),
    docsUrl:
      input.docsUrl ??
      (input.implementation?.kind === "planned"
        ? `https://docs.openclaw.ai/channels/${input.id}`
        : channelDocsUrl(input.id, "en")),
    implementation: input.implementation ?? { kind: "native" },
  }
}
