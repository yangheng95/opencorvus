import { captureApiAuthority } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { appStore } from "../store/app"
import { openConfigDialog } from "../services/config-dialog-control"
import {
  activateDiscoveredProvider,
  authenticateDiscoveredProvider,
  clearDiscoveryError,
  currentActivationReceipts,
  currentDiscoveryError,
  currentDiscoveryReport,
  dismissDiscoveryFingerprints,
  isDiscoveryProviderBusy,
  selectBannerDiscoveryItems,
  useDiscoveredModel,
  type BannerDiscoveryEntry,
  type ProviderDiscoveryItem,
} from "../services/provider-discovery"
import {
  clearExternalMcpError,
  currentExternalMcpDiscoveryReport,
  currentExternalMcpError,
  dismissExternalMcpFingerprints,
  importDiscoveredExternalMcp,
  isExternalMcpTargetBusy,
  selectBannerExternalMcpSummary,
} from "../services/external-mcp-discovery"
import { t, tc } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon, type IconName } from "./ui/Icon"
import { Popover } from "./ui/Popover"

function itemLeadIcon(entry: BannerDiscoveryEntry): IconName {
  if (entry.entryKind === "just_activated") return "status-completed"
  const { item } = entry
  if (item.status === "ready") return "status-completed"
  if (item.sourceKind === "local_runtime") return "model-metadata"
  if (item.status === "auth_required") return "interaction-permission"
  return "terminal"
}

function describeDiscoveredSource(item: ProviderDiscoveryItem): string {
  if (item.status === "ready") {
    const count = item.action.kind === "use_model" ? item.action.modelCount : 0
    const countLabel = tc("provider.models.count", count)
    if (item.sourceKind === "process_env" && item.envVarName) {
      return t("discovery.banner.ready_from_env", { env: item.envVarName, count: countLabel })
    }
    return t("discovery.banner.ready_models", { count: countLabel })
  }

  if (item.status === "activatable") {
    if (item.sourceKind === "local_runtime") {
      const count = item.action.kind === "activate" ? (item.action.modelCount ?? 0) : 0
      const samples =
        item.action.kind === "activate" && item.action.sampleModels?.length
          ? item.action.sampleModels.slice(0, 2).join(", ")
          : ""
      return samples
        ? t("discovery.banner.local_runtime_ready_with_samples", {
            count: tc("provider.models.count", count),
            models: samples,
          })
        : t("discovery.banner.local_runtime_ready", {
            count: tc("provider.models.count", count),
          })
    }
    if (item.sourceKind === "process_env") {
      return t("discovery.banner.process_env_activatable", {
        env: item.envVarName ?? item.sourceName,
      })
    }
    if (item.sourceKind === "shell_env" || item.sourceKind === "windows_registry_env") {
      return t("discovery.banner.env_file_detected", {
        env: item.envVarName ?? "API_KEY",
        source: item.sourceName,
      })
    }
    if (item.action.kind === "activate" && item.action.hasCustomBaseURL && item.detail) {
      return t("discovery.banner.cli_credential_with_endpoint", {
        source: item.sourceName,
        endpoint: item.detail,
      })
    }
    const extraDetail =
      item.envVarName && item.envVarName !== item.sourceName
        ? item.envVarName
        : item.detail && item.detail !== item.sourceName
          ? item.detail
          : ""
    return extraDetail
      ? t("discovery.banner.cli_credential_detected", {
          source: item.sourceName,
          detail: extraDetail,
        })
      : t("discovery.banner.cli_credential_simple", {
          source: item.sourceName,
        })
  }

  const methodLabel = item.action.kind === "provider_auth" ? item.action.methodLabel : ""
  return t("discovery.banner.cli_auth_available", {
    source: item.sourceName,
    method: methodLabel,
  })
}

export function ProviderDiscoveryBanner() {
  const [open, setOpen] = createSignal(false)
  createEffect(() => {
    captureApiAuthority()
    activeProjectDirectory()
    setOpen(false)
  })

  const bannerView = createMemo(() => {
    const report = currentDiscoveryReport()
    const receipts = currentActivationReceipts()
    if (!appStore.connected || (!report && receipts.size === 0)) {
      return { visible: [], allFingerprints: [], totalCount: 0, overflowCount: 0 }
    }
    return selectBannerDiscoveryItems({
      items: report?.items ?? [],
      receipts,
      currentComposerModel: appStore.composerModel,
      maxVisible: Number.POSITIVE_INFINITY,
    })
  })

  const mcpSummary = createMemo(() => {
    if (!appStore.connected) return null
    return selectBannerExternalMcpSummary(currentExternalMcpDiscoveryReport())
  })

  const totalBannerCount = () => bannerView().totalCount + (mcpSummary() ? 1 : 0)
  const hasEntries = () => bannerView().visible.length > 0 || Boolean(mcpSummary())
  const combinedError = () => currentDiscoveryError() || currentExternalMcpError()
  const showTrigger = () => hasEntries() || Boolean(combinedError())

  const justActivatedEntry = createMemo(() =>
    bannerView().visible.find((entry): entry is Extract<BannerDiscoveryEntry, { entryKind: "just_activated" }> =>
      entry.entryKind === "just_activated",
    ),
  )

  const triggerTone = createMemo<"error" | "ready" | "activatable" | "auth">(() => {
    if (combinedError()) return "error"
    if (justActivatedEntry()) return "ready"
    const entries = bannerView().visible
    if (entries.some((entry) => entry.entryKind === "discovered" && entry.item.status === "ready")) return "ready"
    if (
      mcpSummary() ||
      entries.some((entry) => entry.entryKind === "discovered" && entry.item.status === "activatable")
    ) {
      return "activatable"
    }
    return "auth"
  })

  const triggerLabel = createMemo(() => {
    const activated = justActivatedEntry()
    if (activated) {
      return t("discovery.trigger.ready_aria_label", {
        provider: activated.providerName,
        model: activated.defaultModelName,
      })
    }
    if (combinedError() && !hasEntries()) {
      return t("discovery.error.action_failed")
    }
    return t("discovery.trigger.aria_label", { count: String(totalBannerCount()) })
  })

  const bubbleText = createMemo(() => {
    const activated = justActivatedEntry()
    if (activated) {
      return t("discovery.bubble.ready_label", { provider: activated.providerName })
    }
    if (combinedError() && !hasEntries()) {
      return t("discovery.bubble.error_label")
    }
    return t("discovery.bubble.label")
  })

  createEffect(() => {
    if (!showTrigger() && open()) {
      setOpen(false)
    }
  })

  function handleDismissAll(): void {
    const view = bannerView()
    const receiptProviders = Array.from(currentActivationReceipts().keys())
    if (view.allFingerprints.length > 0 || receiptProviders.length > 0) {
      void dismissDiscoveryFingerprints(view.allFingerprints, {
        clearReceiptProviders: receiptProviders,
      })
    }
    const mcp = mcpSummary()
    if (mcp && mcp.fingerprints.length > 0) {
      void dismissExternalMcpFingerprints(mcp.fingerprints)
    }
    handleClearCombinedError()
    setOpen(false)
  }

  function handleClearCombinedError(): void {
    clearDiscoveryError()
    clearExternalMcpError()
  }

  return (
    <Show when={showTrigger()}>
      <div
        class="discovery-bubble-host"
        data-ui="provider-discovery-bubble-host"
        role="region"
        aria-label={t("discovery.banner.aria_label")}
      >
        <Popover.Root
          open={open()}
          onOpenChange={setOpen}
          placement="top-start"
          gutter={8}
          fitViewport
        >
          <div
            class="discovery-bubble-pill"
            data-tone={triggerTone()}
            data-open={open() ? "true" : "false"}
          >
            <Popover.Trigger
              as="button"
              type="button"
              class="discovery-bubble-trigger"
              data-ui="provider-discovery-trigger"
              data-tone={triggerTone()}
              title={triggerLabel()}
              aria-label={triggerLabel()}
            >
              <span class="discovery-bubble-trigger__icon" aria-hidden="true">
                <Icon name="inspect" size="compact" />
              </span>
              <span class="discovery-bubble-trigger__dot" aria-hidden="true" />
              <span class="discovery-bubble-trigger__text">{bubbleText()}</span>
              <Show when={totalBannerCount() > 0 && !justActivatedEntry()}>
                <span class="discovery-bubble-trigger__count">{totalBannerCount()}</span>
              </Show>
            </Popover.Trigger>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              class="discovery-bubble-dismiss"
              data-chrome="icon-action"
              data-ui="provider-discovery-bubble-dismiss"
              aria-label={t("discovery.banner.dismiss_all")}
              title={t("discovery.banner.dismiss_all")}
              onClick={handleDismissAll}
            >
              <Icon name="close" size="compact" />
            </Button>
          </div>

          <Popover.Portal>
            <Popover.Content
              class="discovery-popover"
              data-ui="provider-discovery-banner"
              aria-label={t("discovery.banner.aria_label")}
            >
              <div class="discovery-banner__header">
                <div class="discovery-banner__heading">
                  <Icon name="inspect" size="standard" />
                  <strong class="discovery-banner__title">{t("discovery.banner.title")}</strong>
                  <Show when={totalBannerCount() > 0}>
                    <Badge tone="neutral">{totalBannerCount()}</Badge>
                  </Show>
                </div>
                <div class="discovery-banner__header-actions">
                  <Show when={bannerView().totalCount > 0}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      data-ui="provider-discovery-view-all"
                      onClick={() => {
                        setOpen(false)
                        openConfigDialog("providers")
                      }}
                    >
                      {t("discovery.banner.view_all", { count: String(bannerView().totalCount) })}
                    </Button>
                  </Show>
                  <Show when={hasEntries()}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      data-ui="provider-discovery-dismiss-all"
                      onClick={handleDismissAll}
                    >
                      {t("discovery.banner.dismiss_all")}
                    </Button>
                  </Show>
                </div>
              </div>

              <Show when={hasEntries()}>
                <div class="discovery-banner__list" role="list">
                  <For each={bannerView().visible}>
                    {(entry) => {
                      const providerID = () =>
                        entry.entryKind === "just_activated" ? entry.providerID : entry.item.providerID
                      const busy = () => isDiscoveryProviderBusy(providerID())

                      return (
                        <div
                          class="discovery-banner__row"
                          role="listitem"
                          data-ui="provider-discovery-row"
                          data-provider-id={providerID()}
                          data-entry-kind={
                            entry.entryKind === "just_activated" ? "just_activated" : entry.item.status
                          }
                        >
                          <div class="discovery-banner__row-main">
                            <span
                              class="discovery-banner__row-icon"
                              data-tone={
                                entry.entryKind === "just_activated" ||
                                (entry.entryKind === "discovered" && entry.item.status === "ready")
                                  ? "ready"
                                  : entry.entryKind === "discovered" && entry.item.status === "activatable"
                                    ? "activatable"
                                    : "auth"
                              }
                            >
                              <Icon name={itemLeadIcon(entry)} size="standard" />
                            </span>
                            <div class="discovery-banner__row-copy">
                              <div class="discovery-banner__row-title-line">
                                <strong class="discovery-banner__provider-name">
                                  {entry.entryKind === "just_activated"
                                    ? entry.providerName
                                    : entry.item.providerName}
                                </strong>
                                <Badge
                                  tone={
                                    entry.entryKind === "just_activated" ||
                                    (entry.entryKind === "discovered" && entry.item.status === "ready")
                                      ? "ok"
                                      : entry.entryKind === "discovered" && entry.item.status === "activatable"
                                        ? "accent"
                                        : "warn"
                                  }
                                >
                                  {entry.entryKind === "just_activated"
                                    ? t("discovery.status.just_activated")
                                    : entry.item.status === "ready"
                                      ? t("discovery.status.ready")
                                      : entry.item.status === "activatable"
                                        ? t("discovery.status.activatable")
                                        : t("discovery.status.auth_required")}
                                </Badge>
                              </div>
                              <span class="discovery-banner__row-detail">
                                {entry.entryKind === "just_activated"
                                  ? t("discovery.banner.just_activated_detail", {
                                      count: tc("provider.models.count", entry.modelCount),
                                      model: entry.defaultModelName,
                                    })
                                  : describeDiscoveredSource(entry.item)}
                              </span>
                            </div>
                          </div>

                          <div class="discovery-banner__row-actions">
                            {entry.entryKind === "just_activated" ? (
                              <Button
                                type="button"
                                variant="solid"
                                size="sm"
                                tone="accent"
                                disabled={busy()}
                                data-ui="provider-discovery-use-model"
                                onClick={() =>
                                  void useDiscoveredModel({
                                    providerID: entry.providerID,
                                    modelID: entry.defaultModelID,
                                    fingerprint: entry.fingerprint,
                                  })
                                }
                              >
                                <Icon name={busy() ? "loading" : "check"} size="compact" />
                                {t("discovery.action.use_model", { model: entry.defaultModelName })}
                              </Button>
                            ) : entry.item.action.kind === "use_model" ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                tone="neutral"
                                disabled={busy()}
                                data-ui="provider-discovery-use-model"
                                onClick={() => {
                                  if (entry.item.action.kind !== "use_model") return
                                  void useDiscoveredModel({
                                    providerID: entry.item.providerID,
                                    modelID: entry.item.action.defaultModelID,
                                    fingerprint: entry.item.fingerprint,
                                  })
                                }}
                              >
                                <Icon name={busy() ? "loading" : "check"} size="compact" />
                                {t("discovery.action.use_model", {
                                  model: entry.item.action.defaultModelName,
                                })}
                              </Button>
                            ) : entry.item.action.kind === "activate" ? (
                              <Button
                                type="button"
                                variant="solid"
                                size="sm"
                                tone="accent"
                                disabled={busy()}
                                data-ui="provider-discovery-activate"
                                onClick={() => void activateDiscoveredProvider(entry.item)}
                              >
                                <Icon name={busy() ? "loading" : "plus"} size="compact" />
                                {busy()
                                  ? t("discovery.action.activating")
                                  : entry.item.sourceKind === "local_runtime"
                                    ? t("discovery.action.connect_local")
                                    : t("discovery.action.activate")}
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                tone="neutral"
                                disabled={busy()}
                                data-ui="provider-discovery-auth"
                                onClick={() => {
                                  setOpen(false)
                                  void authenticateDiscoveredProvider(entry.item)
                                }}
                              >
                                <Icon name={busy() ? "loading" : "interaction-permission"} size="compact" />
                                {busy() ? t("discovery.action.authenticating") : t("discovery.action.authenticate")}
                              </Button>
                            )}

                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              tone="neutral"
                              data-chrome="icon-action"
                              data-ui="provider-discovery-dismiss-item"
                              aria-label={t("discovery.action.dismiss_item", {
                                provider:
                                  entry.entryKind === "just_activated"
                                    ? entry.providerName
                                    : entry.item.providerName,
                              })}
                              title={t("discovery.action.dismiss")}
                              onClick={() => {
                                if (entry.entryKind === "just_activated") {
                                  void dismissDiscoveryFingerprints(
                                    entry.fingerprint ? [entry.fingerprint] : [],
                                    { clearReceiptProviders: [entry.providerID] },
                                  )
                                } else {
                                  void dismissDiscoveryFingerprints([entry.item.fingerprint])
                                }
                              }}
                            >
                              <Icon name="close" size="compact" />
                            </Button>
                          </div>
                        </div>
                      )
                    }}
                  </For>

                  <Show when={mcpSummary()}>
                    {(mcp) => {
                      const busy = () => isExternalMcpTargetBusy()
                      return (
                        <div
                          class="discovery-banner__row"
                          role="listitem"
                          data-ui="external-mcp-discovery-row"
                          data-entry-kind="external_mcp"
                        >
                          <div class="discovery-banner__row-main">
                            <span class="discovery-banner__row-icon" data-tone="activatable">
                              <Icon name="config-mcp" size="standard" />
                            </span>
                            <div class="discovery-banner__row-copy">
                              <div class="discovery-banner__row-title-line">
                                <strong class="discovery-banner__provider-name">
                                  {t("discovery.mcp.banner_title", { ecosystems: mcp().ecosystemsLabel })}
                                </strong>
                                <Badge tone="accent">
                                  {t("discovery.mcp.banner_badge", { count: String(mcp().items.length) })}
                                </Badge>
                              </div>
                              <span class="discovery-banner__row-detail">
                                {t("discovery.mcp.banner_detail", { samples: mcp().sampleNames })}
                              </span>
                            </div>
                          </div>

                          <div class="discovery-banner__row-actions">
                            <Button
                              type="button"
                              variant="solid"
                              size="sm"
                              tone="accent"
                              disabled={busy()}
                              data-ui="external-mcp-discovery-import-all"
                              onClick={() =>
                                void importDiscoveredExternalMcp({
                                  items: mcp().items.map((item) => ({
                                    targetID: item.id,
                                    ...(item.status === "name_conflict"
                                      ? { targetName: item.suggestedTargetName }
                                      : {}),
                                  })),
                                })
                              }
                            >
                              <Icon name={busy() ? "loading" : "plus"} size="compact" />
                              {busy()
                                ? t("discovery.mcp.action_importing")
                                : t("discovery.mcp.action_import_all", { count: String(mcp().items.length) })}
                            </Button>

                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              tone="neutral"
                              disabled={busy()}
                              data-ui="external-mcp-discovery-manage"
                              onClick={() => {
                                setOpen(false)
                                void openConfigDialog("mcp")
                              }}
                            >
                              {t("discovery.mcp.action_manage")}
                            </Button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              tone="neutral"
                              data-chrome="icon-action"
                              data-ui="external-mcp-discovery-dismiss"
                              aria-label={t("discovery.mcp.action_dismiss")}
                              title={t("discovery.action.dismiss")}
                              onClick={() => void dismissExternalMcpFingerprints(mcp().fingerprints)}
                            >
                              <Icon name="close" size="compact" />
                            </Button>
                          </div>
                        </div>
                      )
                    }}
                  </Show>
                </div>
              </Show>

              <Show when={combinedError()}>
                {(err) => (
                  <Feedback
                    tone="error"
                    class="discovery-banner__error"
                    details={err()}
                    actions={
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        onClick={handleClearCombinedError}
                      >
                        {t("discovery.action.dismiss")}
                      </Button>
                    }
                  >
                    {t("discovery.error.action_failed")}
                  </Feedback>
                )}
              </Show>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </Show>
  )
}
