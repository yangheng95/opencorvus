import * as prompts from "@clack/prompts"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"
import type { Target } from "../execution/target"
import { sanitize } from "../terminal/markdown"
import { t } from "./i18n"
import { UI } from "../ui"

export async function models(sdk: OpenCorvusClient) {
  const catalog = await runRequest("provider.list", sdk.provider.list())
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

export async function onboard(target: Target, requested?: string) {
  const { sdk } = target
  let choices = await models(sdk)
  if (requested && choices.some((m) => m.value === requested)) return requested
  if (!choices.length) {
    const report = await runRequest("provider.discovery.scan", sdk.provider.discovery.scan({ refresh: "true" }))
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
        message: t("activate", { name: sanitize(selected.providerName) }),
        initialValue: false,
      })
      if (ok !== true) throw new UI.CancelledError()
      const result = await runRequest(
        "provider.discovery.activate",
        sdk.provider.discovery.activate({ targetID: selected.action.targetID }),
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
    choices = await models(sdk)
    if (!choices.length) throw new Error(t("missing", { id: requested ?? selected?.providerID ?? "—" }))
  }
  if (requested && !choices.some((m) => m.value === requested))
    prompts.log.warn(t("missing", { id: sanitize(requested) }))
  const model = await prompts.autocomplete({
    message: t("saveModel"),
    options: choices.map(({ value, label }) => ({ value, label: sanitize(label) })),
    maxItems: 8,
  })
  if (prompts.isCancel(model)) throw new UI.CancelledError()
  await runRequest("config.update", sdk.config.update({ body: { model } }))
  const effective = await runRequest("config.get", sdk.config.get())
  if (effective.model !== model || !(await models(sdk)).some((m) => m.value === model))
    throw new Error(t("missing", { id: model }))
  return model
}
