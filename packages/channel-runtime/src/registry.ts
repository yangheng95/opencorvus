import { ChannelCatalog, type ChannelName, channelRequiredFields, resolveChannel } from "@opencorvus-ai/channel-config"
import type { ChannelAdapter } from "./adapter"

type Env = Record<string, string | undefined>
type Values = Record<string, string | undefined>

type AdapterFactory = Partial<Record<ChannelName, (options: any, id: ChannelName) => ChannelAdapter>>

const nativeOptions: Partial<Record<ChannelName, (values: Values, port?: number) => unknown>> = {
  slack: (values) => ({
    token: values.botToken!,
    appToken: values.appToken!,
    signingSecret: values.signingSecret,
  }),
  telegram: (values) => ({ token: values.token! }),
  discord: (values) => ({ token: values.token! }),
  feishu: (values, port) => ({
    appId: values.appId!,
    appSecret: values.appSecret!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
    verificationToken: values.verificationToken,
  }),
  whatsapp: (values, port) => ({
    token: values.token!,
    numberId: values.numberId!,
    appSecret: values.appSecret!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
    verifyToken: values.verifyToken!,
  }),
  googlechat: (values, port) => ({
    serviceAccount: values.serviceAccount!,
    authAudience: values.authAudience!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
  }),
  msteams: (values, port) => ({
    appId: values.appId!,
    appSecret: values.appSecret!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
  }),
  line: (values, port) => ({
    token: values.token!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
    secret: values.secret!,
  }),
  matrix: (values) => ({ homeserver: values.homeserver!, token: values.token!, since: values.since }),
  mattermost: (values, port) => ({
    url: values.url!,
    token: values.token!,
    webhookToken: values.webhookToken!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
  }),
  signal: (values) => ({ service: values.service!, account: values.account! }),
  wecom: (values, port) => ({
    corpId: values.corpId!,
    secret: values.secret!,
    agentId: values.agentId!,
    token: values.token!,
    encodingAesKey: values.encodingAesKey!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
  }),
  dingtalk: (values, port) => ({
    appKey: values.appKey!,
    callbackToken: values.callbackToken!,
    encodingAesKey: values.encodingAesKey!,
    host: values.webhookHost,
    port,
    path: values.webhookPath,
    defaultWebhook: values.defaultWebhook,
  }),
}

export const ADAPTER_HINT = `Set one chat channel token set: ${ChannelCatalog.flatMap((item) =>
  item.implementation.kind === "planned"
    ? []
    : [
        channelRequiredFields(item.id)
          .map((field) => field.env)
          .filter((field): field is string => Boolean(field))
          .join(" + "),
      ],
)
  .filter((item) => item.length > 0)
  .join(", ")}.`

export const READY_CHANNELS = ChannelCatalog.flatMap((item) =>
  item.implementation.kind === "planned" ? [] : [item.id],
)
export const PLANNED_CHANNELS = ChannelCatalog.flatMap((item) =>
  item.implementation.kind === "planned" ? [item.id] : [],
)

function need(id: ChannelName) {
  return channelRequiredFields(id)
    .map((field) => field.env)
    .filter((field): field is string => Boolean(field))
    .join(", ")
}

function build(id: ChannelName, create: AdapterFactory, values: Values, port?: number): ChannelAdapter {
  const info = ChannelCatalog.find((entry) => entry.id === id)
  if (!info) throw new Error(`Unknown channel adapter: ${id}`)

  const explicitFactory = create[id]
  if (explicitFactory) {
    const projector = nativeOptions[id]
    return explicitFactory(projector ? projector(values, port) : values, id)
  }
  if (info.implementation.kind === "planned") {
    throw new Error(`Channel ${id} is planned: ${info.implementation.reason}`)
  }
  throw new Error(`Native channel ${id} is missing its adapter factory.`)
}

export function registerAdapters(
  runtime: { register(adapter: ChannelAdapter): unknown },
  env: Env,
  create: AdapterFactory,
) {
  const names: string[] = []
  const warns: string[] = []
  const diagnostics: Array<{
    channel: ChannelName
    code: "invalid_webhook_port" | "invalid_configuration"
    message: string
  }> = []
  for (const item of ChannelCatalog) {
    if (item.implementation.kind === "planned") continue
    const state = resolveChannel(item.id, undefined, env)
    if (state.diagnostic) {
      diagnostics.push(state.diagnostic)
      warns.push(state.diagnostic.message)
      continue
    }
    if (state.status !== "configured") {
      if (state.status === "partial")
        warns.push(`Skip ${item.id} channel: missing required env. Need: ${need(item.id)}.`)
      continue
    }
    let adapter: ChannelAdapter
    try {
      adapter = build(item.id, create, state.values, state.port)
    } catch {
      const message = `Invalid ${item.id} adapter configuration.`
      diagnostics.push({ channel: item.id, code: "invalid_configuration", message })
      warns.push(message)
      continue
    }
    runtime.register(adapter)
    names.push(item.id)
  }

  return { names, warns, diagnostics }
}
