import * as prompts from "@clack/prompts"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { runErrorObject } from "../run-error"
import { runRequest } from "../cmd/run-client"
import { configure, type Policy } from "../execution/actions"
import type { Target } from "../execution/target"
import { sanitize } from "../terminal/markdown"
import { local, localized, t } from "./i18n"
import { UI } from "../ui"

export async function models(sdk: OpenCorvusClient, signal?: AbortSignal) {
  const catalog = await runRequest("provider.list", sdk.provider.list({}, { signal }))
  return catalog.all
    .filter((p) => catalog.connected.includes(p.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .flatMap((p) =>
      Object.entries(p.models).map(([id, m]) => ({
        value: p.id + "/" + id,
        label: p.name + " · " + id,
        variants: Object.keys(m.variants ?? {}),
      })),
    )
}

export async function ensureProviderModel(target: Target, options: { model?: string }, signal: AbortSignal) {
  // The project read is available before a session exists. Unlike the
  // effective session read it does not first validate model references.
  const config = await runRequest("config.get", target.sdk.config.get({}, { signal }))
  if (config.model && options.model && config.model !== options.model) {
    // A valid override cannot bypass validation of a broken project base.
    await onboard(target, config.model, signal)
  }
  return onboard(target, options.model ?? config.model, signal)
}

export async function sessionSettings(
  target: Target,
  sessionID: string,
  options: Policy & { model?: string },
  signal: AbortSignal,
) {
  const { sdk } = target
  const load = () => runRequest("session.config.get", sdk.session.config.get({ sessionID }, { signal }))
  let current = await load().catch(async (error) => {
    const { name } = runErrorObject(error)
    if (name !== "ProviderModelNotFoundError" && name !== "ProviderInvalidModelReferenceError") throw error
    await ensureProviderModel(target, {}, signal)
    return load()
  })
  const requested = options.model ?? current.config.model
  const selected = await onboard(
    target,
    requested,
    signal,
    !options.model && current.origin?.model === "session" ? sessionID : undefined,
  )
  if (selected !== requested) current = await load()
  const effective = (await configure(sdk, sessionID, options, signal)) ?? current
  if (!options.model && effective.config.model !== selected) throw new Error(t("missing", { id: selected }))
  return { ...effective, modelOverride: options.model ? selected : undefined }
}

async function onboard(target: Target, requested: string | undefined, signal: AbortSignal, sessionID?: string) {
  const { sdk } = target
  let choices = await models(sdk, signal)
  if (requested && choices.some((m) => m.value === requested)) return requested
  if (!choices.length) {
    await connectProvider(target, signal)
    choices = await models(sdk, signal)
    if (!choices.length) throw new Error(t("missing", { id: requested ?? "—" }))
  }
  if (requested && !choices.some((m) => m.value === requested))
    prompts.log.warn(t("missing", { id: sanitize(requested) }))
  const model = await prompts.autocomplete({
    message: t(sessionID ? "saveSessionModel" : "saveModel"),
    options: choices.map(({ value, label }) => ({ value, label: sanitize(label) })),
    maxItems: 8,
  })
  if (prompts.isCancel(model)) throw new UI.CancelledError()
  if (sessionID) {
    await runRequest("session.config.update", sdk.session.config.update({ sessionID, model }, { signal }))
    return model
  }
  await runRequest("config.update", sdk.config.update({ body: { model } }, { signal }))
  const effective = await runRequest("config.get", sdk.config.get({}, { signal }))
  if (effective.model !== model || !(await models(sdk, signal)).some((m) => m.value === model))
    throw new Error(t("missing", { id: model }))
  return model
}

export async function connectProvider(target: Target, signal: AbortSignal) {
  const { sdk } = target
  const report = await runRequest(
    "provider.discovery.scan",
    sdk.provider.discovery.scan({ refresh: "true" }, { signal }),
  )
  const options = report.items.filter((item) => !item.dismissed && item.action.kind === "activate")
  const id = await prompts.select({
    message: t("onboarding"),
    options: [
      ...options.map((item) => ({
        value: item.id,
        label: t("connect", { name: sanitize(item.providerName + " · " + item.sourceName) }),
      })),
      { value: "login", label: t("login") },
      { value: "cancel", label: t("cancel") },
    ],
  })
  if (prompts.isCancel(id) || id === "cancel") throw new UI.CancelledError()
  const selected = options.find((item) => item.id === id)
  if (selected?.action.kind === "activate") {
    const ok = await prompts.confirm({
      message: t("activate", {
        name: sanitize(selected.providerName),
        host: sanitize(target.host ?? t("localHost")),
      }),
      initialValue: false,
    })
    if (ok !== true) throw new UI.CancelledError()
    const result = await runRequest(
      "provider.discovery.activate",
      sdk.provider.discovery.activate({ targetID: selected.action.targetID }, { signal }),
    )
    if (!result.connected || !result.modelCount) throw new Error(t("missing", { id: selected.providerID }))
  } else {
    const { providerID, receipt } = await authenticate(target, signal)
    // Auth writes already invalidate the host catalog. Read its new projection
    // without replacing the host's durable registry declaration.
    if (receipt.issues?.length) {
      const { ProviderError } = await import("../../provider/error")
      for (const issue of receipt.issues)
        prompts.log.warn(sanitize(ProviderError.redactSensitiveProviderText(issue.message)))
    }
    const available = await models(sdk, signal)
    if (!available.some((m) => m.value.startsWith(providerID + "/"))) throw new Error(t("missing", { id: providerID }))
  }
  prompts.log.success(t("loginSuccess"))
}

function confirmed<T>(value: T | symbol): T {
  if (prompts.isCancel(value)) throw new UI.CancelledError()
  return value as T
}

async function authenticate(target: Target, signal: AbortSignal) {
  const { sdk } = target
  const [catalog, methods] = await Promise.all([
    runRequest("provider.list", sdk.provider.list({}, { signal })),
    runRequest("provider.auth", sdk.provider.auth({}, { signal })),
  ])
  const providerID = confirmed(
    await prompts.autocomplete({
      message: local("Choose a provider", "选择服务商"),
      options: [...new Set([...catalog.all.map((p) => p.id), ...Object.keys(methods)])].map((value) => ({
        value,
        label: sanitize(catalog.all.find((p) => p.id === value)?.name ?? value),
      })),
    }),
  )
  const ok = await prompts.confirm({
    message: t("activate", { name: sanitize(providerID), host: sanitize(target.host ?? t("localHost")) }),
    initialValue: false,
  })
  if (ok !== true) throw new UI.CancelledError()
  const choices = methods[providerID] ?? []
  const secret = async (message: string) => confirmed(await prompts.password({ message })).trim()
  if (!choices.length) {
    const key = await secret(t("apiKey"))
    if (!key) throw new UI.CancelledError()
    const receipt = await runRequest("auth.set", sdk.auth.set({ providerID, auth: { type: "api", key } }, { signal }))
    return { providerID, receipt }
  }
  const method =
    choices.length === 1
      ? 0
      : confirmed(
          await prompts.select({
            message: t("loginMethod"),
            options: choices.map((item, value) => ({ value, label: sanitize(localized(item.label)) })),
          }),
        )
  const inputs: Record<string, string> = {}
  const req = { providerID, method, inputs }
  for (;;) {
    const fields = await runRequest("provider.auth.prompts", sdk.provider.auth2.prompts(req, { signal }))
    const field = fields.find((f) => !Object.hasOwn(inputs, f.key))
    if (!field) break
    const message = sanitize(localized(field.message))
    inputs[field.key] =
      field.type === "select"
        ? confirmed(
            await prompts.select({
              message,
              initialValue: field.selectValue,
              options: field.options.map((o) => ({ ...o, label: sanitize(o.label), hint: o.hint && sanitize(o.hint) })),
            }),
          )
        : await secret(message)
  }
  const kind = choices[method]!.type
  if (kind !== "oauth") {
    if (kind === "api" && !Object.keys(inputs).length) inputs.key = await secret(t("apiKey"))
    const receipt = await runRequest("provider.auth.execute", sdk.provider.auth2.execute(req, { signal }))
    return { providerID, receipt }
  }
  const flow = await runRequest("provider.oauth.authorize", sdk.provider.oauth.authorize(req, { signal }))
  const identity = { providerID, method, flowID: flow.flowID }
  try {
    prompts.log.info(sanitize([flow.notice, flow.instructions, flow.url].filter(Boolean).join("\n")))
    const code = flow.method === "code" ? await secret(t("authCode")) : undefined
    const result = await runRequest(
      "provider.oauth.callback",
      sdk.provider.oauth.callback({ ...identity, code }, { signal }),
    )
    return { providerID, receipt: result }
  } catch (error) {
    await sdk.provider.oauth.cancel(identity, { signal: AbortSignal.timeout(5000) })
    throw error
  }
}
