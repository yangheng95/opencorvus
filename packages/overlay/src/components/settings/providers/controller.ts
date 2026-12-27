import { directoryScopedPath } from "../../../services/task-path"
import type { ProviderRemovalReceipt } from "@opencorvus-ai/sdk"
import { createMemo } from "solid-js"
import { appStore } from "../../../store/app"
import { apiJson, isApiAuthorityCurrent } from "../../../services/api"
import { settleProviderSaveFollowups, type ProviderSaveFollowup } from "../../../services/provider-save"
import { providerMutationScope, publishProviderMutation } from "../../../services/provider-mutation"
import { activeDirectory } from "../../../services/workspace"
import { formatErrorDetails } from "../../../utils/error-details"
import { currentDiscoveryReport, type ProviderDiscoveryItem } from "../../../services/provider-discovery"
import {
  feedback, describeProviderIssue, type AuthMutationResult, type ProvidersController, providerConfigs,
  catalogProviders, customProviderEntries, catalogProviderEntries,
} from "./model"
import { removeProjectApiKeyOverride } from "./config-edits"
import { createProviderConnections } from "./provider-connections"

export function createProvidersController(): ProvidersController {
  const {
    connectionState, setSavingKey, setDeletingProviders, providerEdits, setFormError, providerLoadOptions,
    updateActiveProviderConfig, refreshProviderDetails, providerMutationBusy, fields, providerMatchesSearch,
    clearApiKeyInput,
  } = createProviderConnections()
  const { providerSearch, providerInfoIssues, apiKeyInput } = connectionState

  async function handleSaveApiKey(providerId: string) {
    const value = apiKeyInput(providerId).trim()
    if (!value || providerMutationBusy(providerId)) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const submittedEdit = providerEdits.capture(providerId)
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setSavingKey((prev) => new Set(prev).add(providerId))
    try {
      let authResult: AuthMutationResult | undefined
      const followups: ProviderSaveFollowup[] = [
        {
          phase: "auth.save",
          run: async () => {
            authResult = (await apiJson(`auth/${providerId}`, {
              authority: options.authority,
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ type: "api", key: value }),
            })) as AuthMutationResult
            publishProviderMutation({
              authority: options.authority,
              scope: { kind: "global" },
              providerIDs: [providerId],
            })
            if (owns() && submittedEdit()) {
              clearApiKeyInput(providerId)
            }
            return authResult.issues
          },
        },
        {
          phase: "config.credential-cleanup",
          run: async () => {
            if (!authResult) return
            await updateActiveProviderConfig(
              providerId,
              directory,
              (cfg) => {
                removeProjectApiKeyOverride(cfg, providerId)
              },
              options,
            )
          },
        },
        {
          phase: "provider.reload",
          run: () => refreshProviderDetails(options),
        },
      ]
      const issues = await settleProviderSaveFollowups(followups, () => isApiAuthorityCurrent(options.authority))
      if (!owns()) return
      if (issues.length > 0) {
        setFormError(
          feedback(
            authResult ? "provider.api_key.saved_with_issues" : "provider.api_key.save_failed",
            issues.map(describeProviderIssue).join("\n"),
          ),
        )
      }
    } catch (e) {
      if (!owns()) return
      setFormError(feedback("provider.api_key.save_failed", formatErrorDetails(e)))
    } finally {
      if (!owns()) return
      setSavingKey((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
      requestAnimationFrame(() => {
        if (!owns()) return
        const active = document.activeElement
        if (active && active !== document.body && active !== opener) return
        const row =
          document.querySelector<HTMLElement>(`[data-testid="provider-custom-row-${CSS.escape(providerId)}"]`) ??
          document.querySelector<HTMLElement>(`[data-testid="provider-catalog-row-${CSS.escape(providerId)}"]`)
        const keyInput = row?.querySelector<HTMLInputElement>('input[type="password"]:not(:disabled)')
        if (keyInput?.isConnected) {
          keyInput.focus({ preventScroll: true })
          return
        }
        if (opener?.isConnected && !opener.matches(':disabled, [aria-disabled="true"]')) {
          opener.focus({ preventScroll: true })
        }
      })
    }
  }

  async function handleDelete(id: string) {
    if (providerMutationBusy(id)) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const deletedIndex = [...providerEntries().keys()].indexOf(id)
    const submittedEdit = providerEdits.capture(id)
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    let deletedSuccessfully = false
    setFormError(null)
    setDeletingProviders((prev) => new Set(prev).add(id))
    try {
      const path = directory
        ? directoryScopedPath(`provider/${encodeURIComponent(id)}`, directory)
        : `global/providers/${encodeURIComponent(id)}`
      const receipt = (await apiJson(path, {
        method: "DELETE",
        authority: options.authority,
      })) as ProviderRemovalReceipt
      deletedSuccessfully = true
      publishProviderMutation({
        authority: options.authority,
        scope:
          receipt.scope === "global" || receipt.credential === "removed" || receipt.credential === "absent"
            ? { kind: "global" }
            : providerMutationScope(directory),
        providerIDs: [receipt.providerID],
      })
      if (!owns()) return
      const residueNotice =
        receipt.status === "committed_with_residue"
          ? feedback(
              "provider.form.error.delete_residue",
              receipt.residue.map((item) => `${item.owner}: ${item.message}`).join("\n"),
              { id },
            )
          : null
      if (residueNotice) setFormError(residueNotice)
      if (submittedEdit() && (receipt.credential === "removed" || receipt.credential === "absent")) clearApiKeyInput(id)
      try {
        await refreshProviderDetails(options)
      } catch (error) {
        if (!owns()) return
        const refreshNotice = feedback("provider.form.error.delete_refresh_failed", formatErrorDetails(error), { id })
        setFormError([...(residueNotice ?? []), ...refreshNotice])
      }
    } catch (e) {
      if (!owns()) return
      console.error("[providers] delete failed", e)
      setFormError(feedback("provider.form.error.delete_failed", formatErrorDetails(e), { id }))
    } finally {
      if (!owns()) return
      setDeletingProviders((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      if (deletedSuccessfully) {
        window.requestAnimationFrame(() => {
          if (!owns()) return
          const active = document.activeElement
          if (active && active !== document.body && active !== trigger && active.isConnected) return
          const remainingCustom = [...providerEntries().keys()]
          if (remainingCustom.length > 0) {
            const nextID = remainingCustom[Math.min(Math.max(0, deletedIndex), remainingCustom.length - 1)]!
            const nextAction = document.querySelector<HTMLElement>(
              `[data-testid="provider-custom-row-${CSS.escape(nextID)}"] [data-provider-search-action]:not(:disabled)`,
            )
            if (nextAction?.isConnected) {
              nextAction.focus({ preventScroll: true })
              return
            }
          }
          const firstCatalogAction = document.querySelector<HTMLElement>(
            '[data-testid^="provider-catalog-row-"] [data-provider-search-action]:not(:disabled)',
          )
          if (firstCatalogAction?.isConnected) {
            firstCatalogAction.focus({ preventScroll: true })
            return
          }
          const searchInput = connectionState.refs.providerSearchInput
          if (searchInput?.isConnected && !searchInput.disabled) {
            searchInput.focus({ preventScroll: true })
          }
        })
      }
    }
  }

  const configuredProviderIDs = createMemo(() => {
    const configured = new Set(Object.keys(providerConfigs()))
    const connected = appStore.providerCatalog?.connected
    if (Array.isArray(connected)) {
      for (const providerId of connected) {
        if (typeof providerId === "string" && providerId.trim()) configured.add(providerId)
      }
    }
    return configured
  })

  const unfilteredProviderEntries = createMemo(() => customProviderEntries(configuredProviderIDs()))
  const providerEntries = createMemo(() => {
    const visible = unfilteredProviderEntries().filter((row) =>
      providerMatchesSearch([
        row.id,
        row.name,
        row.provider.api,
        row.provider.protocol,
        row.protocolLabel,
        row.envText,
        row.modelCountText,
        row.modelSummaryText,
        ...row.modelIds,
        row.modelOverflowText,
        row.statusText,
        row.configurationText,
      ]),
    )
    return new Map(visible.map((row) => [row.id, row]))
  })
  const unfilteredCatalogEntries = createMemo(() => catalogProviderEntries(configuredProviderIDs()))
  const catalogEntries = createMemo(() => {
    const visible = unfilteredCatalogEntries().filter((row) =>
      providerMatchesSearch([row.id, row.name, row.modelCountText, row.statusText, row.configurationText]),
    )
    return new Map(visible.map((row) => [row.id, row]))
  })
  const filteredDiscoveryItems = createMemo<ProviderDiscoveryItem[]>(() => {
    const items = currentDiscoveryReport()?.items ?? []
    return items.filter((item) =>
      providerMatchesSearch([
        item.providerID,
        item.providerName,
        item.sourceName,
        item.envVarName,
        item.detail,
        item.status,
      ]),
    )
  })
  const totalDiscoveryCount = createMemo(() => currentDiscoveryReport()?.items.length ?? 0)
  const totalProviderCount = createMemo(() => unfilteredProviderEntries().length + unfilteredCatalogEntries().length)
  const visibleProviderCount = createMemo(() => providerEntries().size + catalogEntries().size)
  const hasProviderSearch = createMemo(() => providerSearch().trim().length > 0)
  const configuredProviderCount = createMemo(() => configuredProviderIDs().size)
  const catalogProviderCount = createMemo(() => catalogProviders().length)
  const catalogAvailable = () =>
    Boolean(appStore.providerCatalog) && !appStore.providerLoadIssues.some((issue) => issue.resource === "catalog")
  const configuredUnavailable = () =>
    providerInfoIssues().some((issue) => ["catalog", "auth", "config"].includes(issue.resource))

  return {
    ...connectionState, ...fields, handleSaveApiKey, handleDelete, providerEntries, catalogEntries,
    filteredDiscoveryItems, totalDiscoveryCount, totalProviderCount, visibleProviderCount, hasProviderSearch,
    configuredProviderCount, catalogProviderCount, catalogAvailable, configuredUnavailable,
  }
}
