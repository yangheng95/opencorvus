import * as prompts from "@clack/prompts"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { runErrorObject } from "../run-error"
import { runRequest } from "../cmd/run-client"
import { configure, type Policy } from "../execution/actions"
import type { Target } from "../execution/target"
import { sanitize } from "../terminal/markdown"
import { t } from "./i18n"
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
    const report = await runRequest(
      "provider.discovery.scan",
      sdk.provider.discovery.scan({ refresh: "true" }, { signal }),
    )
    const options = report.items.filter((item) => !item.dismissed && item.action.kind === "activate")
    if (target.remote && !options.length) throw new Error(t("loginRemote"))
    const id = await prompts.select({
      message: t("onboarding"),
      options: [
        ...options.map((item) => ({
          value: item.id,
          label: t("connect", { name: sanitize(item.providerName + " · " + item.sourceName) }),
        })),
        ...(!target.remote ? [{ value: "login", label: t("login") }] : []),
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
      const { AuthLoginCommand } = await import("../cmd/auth")
      const { Instance } = await import("../../project/instance")
      const { settleCanonicalProviderCatalogInvalidation } = await import("../../server/provider-refresh")
      await Instance.provide({
        directory: target.directory,
        fn: async () => {
          await AuthLoginCommand.handler({ _: ["auth", "login"], $0: "opencorvus", target: undefined })
        },
      })
      // The catalog was already read in this process before auth changed.
      const issues = await settleCanonicalProviderCatalogInvalidation()
      if (issues.length) throw new Error(issues.map((issue) => issue.message).join("\n"))
    }
    choices = await models(sdk, signal)
    if (!choices.length) throw new Error(t("missing", { id: requested ?? selected?.providerID ?? "—" }))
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
