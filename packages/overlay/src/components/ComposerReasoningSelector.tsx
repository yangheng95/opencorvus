import { createEffect, createMemo, For, Show } from "solid-js"
import { composerVariantState, selectComposerVariant } from "../services/composer-model"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { reasoningEffortHint, reasoningEffortLabel } from "../services/reasoning-effort"
import type { Disclosure } from "../solid/disclosure"
import { formatErrorSummary } from "../utils/error-details"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"

export function ComposerReasoningSelector(props: { disclosure: Disclosure; disabled?: boolean }) {
  const state = createMemo(composerVariantState)
  const selected = () => state().explicit ? state().effectiveVariant : ""
  const level = () => reasoningEffortLabel(state().effectiveVariant)
  const hint = (value: string) => !value && state().inheritedDefault
    ? t("reasoning.hint.default_inherited", { level: reasoningEffortLabel(state().inheritedDefault) })
    : reasoningEffortHint(value)
  createEffect(() => {
    if ((props.disabled || !state().availableVariants.length) && props.disclosure.open()) props.disclosure.close()
  })

  function pick(value: string) {
    if (props.disabled || value === selected()) return
    void selectComposerVariant(value).catch(error => reportError({
      id: "composer-reasoning:selection",
      title: t("reasoning.label"),
      message: formatErrorSummary(error),
      details: formatErrorDetails(error),
    }))
  }

  return (
    <Show when={state().availableVariants.length > 0}>
      <div class="composer-reasoning-selector" data-ui="composer-reasoning-selector">
        <DropdownMenu.Root
          modal={false}
          open={!props.disabled && props.disclosure.open()}
          onOpenChange={(next) => {
            if (props.disabled) props.disclosure.close()
            else props.disclosure.set(next)
          }}
          placement="top-end"
          gutter={6}
          fitViewport
        >
          <DropdownMenu.Trigger
            as={Button}
            variant="outline"
            size="sm"
            tone="neutral"
            type="button"
            class="composer-reasoning-trigger"
            data-ui="composer-reasoning-selector-trigger"
            data-active={state().explicit ? "true" : "false"}
            data-reasoning-variant={state().effectiveVariant || "default"}
            disabled={props.disabled}
            title={t("reasoning.title", { level: level() })}
            aria-label={t("reasoning.aria_label", { level: level() })}
          >
            <Icon name="gauge" size="compact" aria-hidden="true" />
            <span class="composer-reasoning-label">{level()}</span>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="composer-attachment-menu composer-launch-mode-menu">
              <DropdownMenu.RadioGroup value={selected()} onChange={pick} aria-label={t("reasoning.label")}>
                <For each={["", ...state().availableVariants]}>
                  {value => (
                    <DropdownMenu.RadioItem
                      as="button"
                      type="button"
                      class="composer-attachment-menu-item composer-runtime-menu-item composer-permission-menu-item composer-launch-mode-menu-item"
                      data-ui={`composer-reasoning-option-${value || "default"}`}
                      value={value}
                      textValue={reasoningEffortLabel(value)}
                    >
                      <Icon class="composer-runtime-menu-icon" name="gauge" size="medium" aria-hidden="true" />
                      <span class="composer-launch-mode-menu-copy">
                        <span class="composer-launch-mode-menu-title">{reasoningEffortLabel(value)}</span>
                        <span class="composer-launch-mode-menu-desc">{hint(value)}</span>
                      </span>
                      <Show when={selected() === value}>
                        <Icon class="composer-permission-check" name="check" size="compact" aria-hidden="true" />
                      </Show>
                    </DropdownMenu.RadioItem>
                  )}
                </For>
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </Show>
  )
}
