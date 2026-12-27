import {
  ChannelCatalog,
  type ChannelName,
  type ChannelWebhookListener,
  channelRequiredFields,
  findChannelWebhookListenerConflict,
  resolveChannel,
  resolveChannelWebhookListener,
} from "@opencorvus-ai/channel-config"
import type { ChannelAdapter } from "./adapter"
import type { ChannelRuntimeStartReceipt } from "./contracts"

type Env = Record<string, string | undefined>
type Values = Record<string, string | undefined>

const projectors = {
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
    verificationToken: values.verificationToken!,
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
} satisfies Partial<Record<ChannelName, (values: Values, port?: number) => unknown>>

type NativeID = keyof typeof projectors
type AdapterOptions = { [I in NativeID]: ReturnType<(typeof projectors)[I]> }
type AdapterFactory = { [I in NativeID]?: (options: AdapterOptions[I], id: I) => ChannelAdapter }

const nativeOptions: { [I in NativeID]: (values: Values, port?: number) => AdapterOptions[I] } = projectors

function isNative(id: ChannelName): id is NativeID {
  return Object.hasOwn(projectors, id)
}

function buildNative<I extends NativeID>(id: I, create: AdapterFactory, values: Values, port?: number) {
  const factory = create[id]
  if (!factory) throw new Error("Native channel " + id + " is missing its adapter factory.")
  return factory(nativeOptions[id](values, port), id)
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

export function registerAdapters(
  runtime: {
    register(adapter: ChannelAdapter): unknown
    setBootstrapFailures?: (failures: ChannelRuntimeStartReceipt["failedChannels"]) => void
  },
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
  const claimedListeners: ChannelWebhookListener[] = []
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
    const listener = resolveChannelWebhookListener(item.id, state.values, state.port)
    if (listener) {
      const collision = findChannelWebhookListenerConflict(claimedListeners, listener)
      if (collision) {
        const message = `Channel ${item.id} webhook listener ${listener.host}:${listener.port} conflicts with enabled channel "${collision.channelID}" (${collision.host}:${collision.port}). Configure distinct webhookPort values.`
        diagnostics.push({ channel: item.id, code: "invalid_webhook_port", message })
        warns.push(message)
        continue
      }
    }
    let adapter: ChannelAdapter
    try {
      if (!isNative(item.id)) throw new Error("Native channel " + item.id + " is missing its projector.")
      adapter = buildNative(item.id, create, state.values, state.port)
    } catch {
      const message = `Invalid ${item.id} adapter configuration.`
      diagnostics.push({ channel: item.id, code: "invalid_configuration", message })
      warns.push(message)
      continue
    }
    runtime.register(adapter)
    if (listener) claimedListeners.push(listener)
    names.push(item.id)
  }

  runtime.setBootstrapFailures?.(diagnostics.map(({ channel, code, message }) => ({ channel, code, detail: message })))
  return { names, warns, diagnostics }
}
