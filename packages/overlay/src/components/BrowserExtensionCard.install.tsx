import { Show } from "solid-js"
import { type BrowserExtensionBrowserId } from "../utils/browser-extension"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { SegmentedControl } from "./ui/SegmentedControl"
import { StatusIndicator } from "./ui/StatusIndicator"
import type { createBrowserExtensionCard } from "./BrowserExtensionCard.controller"

type ExtensionController = ReturnType<typeof createBrowserExtensionCard>

export function ExtensionInstallWizard(props: {
  controller: ExtensionController
  info: () => NonNullable<ReturnType<ExtensionController["status"]>>
}) {
  const { info } = props
  const {
    state, busy, staticDisabled, disabled, setSelectedBrowserId, step1CopiedUrl, setStep1CopiedUrl,
    step3PathCopied, step3OpenedFolder, path, shortcutPlatform, browserTargets, selectedBrowser, activeMethod,
    openOrCopy, handleStep3CopyPath, handleStep3RevealFolder, step3DescKey,
  } = props.controller
  return (
    <Show when={activeMethod() === "extension" && state() === "synced"}>
      <div class="browser-extension__wizard" data-ui="browser-extension-wizard">
        <div class="browser-extension__picker" data-ui="browser-extension-browser-picker">
          <span class="browser-extension__picker-label">{t("browser_extension.picker_label")}</span>
          <SegmentedControl<BrowserExtensionBrowserId>
            size="sm"
            value={selectedBrowser().id}
            readOnly={busy()}
            ariaBusy={busy()}
            ariaLabel={t("browser_extension.picker_label")}
            options={browserTargets().map((item) => ({
              value: item.id,
              label: item.name,
              disabled: staticDisabled(),
            }))}
            onChange={(next) => {
              if (disabled()) return
              setSelectedBrowserId(next)
              setStep1CopiedUrl("")
            }}
          />
        </div>

        <ol class="browser-extension__steps">
          <li
            class="browser-extension__step"
            data-ui="browser-extension-step-1"
            data-done={step1CopiedUrl() === selectedBrowser().extensionsUrl ? "true" : undefined}
          >
            <span class="browser-extension__step-num" aria-hidden="true">
              <Show when={step1CopiedUrl() === selectedBrowser().extensionsUrl} fallback="1">
                <Icon name="check" size="compact" />
              </Show>
            </span>
            <div class="browser-extension__step-body">
              <strong class="browser-extension__step-title">
                {t("browser_extension.step1_title", { browser: selectedBrowser().name })}
              </strong>
              <span class="browser-extension__step-desc">
                {t(shortcutPlatform === "mac" ? "browser_extension.step1_desc_mac" : "browser_extension.step1_desc", {
                  browser: selectedBrowser().name,
                })}
              </span>
              <div class="browser-extension__step-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  disabled={staticDisabled()}
                  aria-disabled={busy() || undefined}
                  aria-busy={busy() || undefined}
                  data-ui="browser-extension-step-open-btn"
                  aria-label={t("browser_extension.copy_page", { url: selectedBrowser().extensionsUrl })}
                  onClick={() => void openOrCopy("extensionsUrl")}
                >
                  <Icon name={selectedBrowser().detected ? "open-external" : "copy"} size="compact" />
                  {selectedBrowser().detected
                    ? t("browser_extension.open_and_copy", { browser: selectedBrowser().name })
                    : t("browser_extension.copy_page", { url: selectedBrowser().extensionsUrl })}
                </Button>
                <Show when={step1CopiedUrl() === selectedBrowser().extensionsUrl}>
                  <span class="browser-extension__step-feedback" role="status">
                    <Icon name="check" size="compact" />
                    {t("browser_extension.page_copied", { url: selectedBrowser().extensionsUrl })}
                  </span>
                </Show>
              </div>
            </div>
          </li>

          <li class="browser-extension__step" data-ui="browser-extension-step-2">
            <span class="browser-extension__step-num" aria-hidden="true">2</span>
            <div class="browser-extension__step-body">
              <strong class="browser-extension__step-title">{t("browser_extension.step2_title")}</strong>
              <span class="browser-extension__step-desc">
                {t(
                  selectedBrowser().toggleLocation === "sidebar"
                    ? "browser_extension.step2_desc_sidebar"
                    : "browser_extension.step2_desc_top_right",
                )}
              </span>
              <span class="browser-extension__toggle-cue" aria-hidden="true">
                <span>
                  {t(
                    selectedBrowser().id === "edge"
                      ? "browser_extension.step2_toggle_label_edge"
                      : "browser_extension.step2_toggle_label",
                  )}
                </span>
                <span class="browser-extension__toggle-track">
                  <span class="browser-extension__toggle-thumb" />
                </span>
              </span>
            </div>
          </li>

          <li
            class="browser-extension__step"
            data-ui="browser-extension-step-3"
            data-done={step3PathCopied() || step3OpenedFolder() ? "true" : undefined}
          >
            <span class="browser-extension__step-num" aria-hidden="true">
              <Show when={step3PathCopied() || step3OpenedFolder()} fallback="3">
                <Icon name="check" size="compact" />
              </Show>
            </span>
            <div class="browser-extension__step-body">
              <strong class="browser-extension__step-title">{t("browser_extension.step3_title")}</strong>
              <span class="browser-extension__step-desc">{t(step3DescKey())}</span>
              <div class="browser-extension__step-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="solid"
                  tone="accent"
                  disabled={staticDisabled()}
                  aria-disabled={busy() || undefined}
                  data-ui="browser-extension-copy-path-btn"
                  onClick={() => void handleStep3CopyPath()}
                >
                  <Icon name={step3PathCopied() ? "check" : "copy"} size="compact" />
                  {t("browser_extension.copy_path")}
                </Button>
                <Show when={info().installed}>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    tone="neutral"
                    disabled={staticDisabled()}
                    aria-disabled={busy() || undefined}
                    aria-busy={busy() || undefined}
                    data-ui="browser-extension-reveal-btn"
                    onClick={() => void handleStep3RevealFolder()}
                  >
                    <Icon name="folder-open" size="compact" />{t("browser_extension.reveal")}
                  </Button>
                </Show>
                <Show when={step3PathCopied()}>
                  <span class="browser-extension__step-feedback" role="status">
                    <Icon name="check" size="compact" />
                    {t("browser_extension.path_copied")}
                  </span>
                </Show>
              </div>
              <div class="browser-extension__value" data-ui="browser-extension-path">
                <code dir="ltr">{path()}</code>
              </div>
            </div>
          </li>
        </ol>

        <div class="browser-extension__waiting-bar" role="status">
          <StatusIndicator status="running" appearance="dot" label={t("browser_extension.waiting")} aria-hidden="true" />
          <span>{t("browser_extension.waiting")}</span>
        </div>
      </div>
    </Show>
  )
}
