import { Button } from "../../ui/Button"
import { Feedback } from "../../ui/Feedback"
import type { ResourceNotice } from "./model"
import { createEffect, onCleanup, Show } from "solid-js"
import { t } from "../../../utils/i18n"
import { type ResourceScope } from "./scope"

export function PanelFeedback(input: { model: ResourceScope; location?: ResourceNotice["origin"] }) {
  const { mode, loading, panelActive, noticeLocation, notice, setNotice, sourceMatchesDirectory } = input.model
  function renderNotice(location: ResourceNotice["origin"]) {
    return (
      <Show when={noticeLocation() === location ? notice() : undefined}>
        {(current) => {
          let element: HTMLDivElement | undefined
          createEffect(() => {
            const value = current()
            const directory = value.directory
            if (location === "panel" || !panelActive() || directory === undefined) return
            if (location === "mcp-add" && value.tone !== "error") return
            let cancelled = false
            onCleanup(() => {
              cancelled = true
            })
            queueMicrotask(() => {
              if (
                !cancelled &&
                element?.isConnected &&
                notice() === value &&
                noticeLocation() === location &&
                panelActive() &&
                sourceMatchesDirectory(directory)
              ) {
                element.scrollIntoView({ block: "nearest" })
              }
            })
          })
          const resolvedDetails = () => {
            const raw = current().details
            return typeof raw === "function" ? raw() : raw
          }
          return (
            <>
              <Feedback
                ref={(value) => (element = value)}
                tone={current().tone}
                details={resolvedDetails()}
                data-ui={`${mode}-capability-notice`}
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    title={t("common.dismiss")}
                    aria-label={t("common.dismiss")}
                    onClick={() => setNotice(undefined)}
                  >
                    {t("common.dismiss")}
                  </Button>
                }
              >
                {t(current().key, current().vars?.())}
              </Feedback>
              <Show when={current().refreshIssues?.length}>
                <Feedback tone="warning" details={current().refreshIssues?.join("\n")}>
                  {t("mcp.discovery.refresh_failed")}
                </Feedback>
              </Show>
            </>
          )
        }}
      </Show>
    )
  }

  return (
    <>
      <Show when={!input.location && loading() && mode !== "mcp"}>
        <div class="loading-hint">{t("common.loading")}</div>
      </Show>

      {renderNotice(input.location ?? "panel")}
    </>
  )
}
