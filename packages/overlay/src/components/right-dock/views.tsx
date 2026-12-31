import { Show, type JSX } from "solid-js"
import { useHotkey } from "../../solid/hotkey"
import { hasBlockingModalLayer } from "../../utils/top-layer"
import { dispatchVisibleDockFindShortcut } from "../../utils/conversation-find-scope"
import { localeTag, t } from "../../utils/i18n"
import { Icon } from "../ui/Icon"
import { rightDockCompactSingle } from "../../app/layout"
import { Button } from "../ui/Button"
import { Tabs } from "../ui/Tabs"
import type { RightDockProps } from "./model"
import { createRightDockController } from "./controller"
import { renderDockStrip } from "./views.strip"
import { renderDockContext } from "./views.context"
import { renderDockOverflow } from "./views.overflow"
import { renderDockAdd } from "./views.add"
import { renderDockBody } from "./views.body"

export function RightDock(props: RightDockProps): JSX.Element {
  const controller = createRightDockController(props)
  const { splitTab, saving, progress, saveAll, tabsValue, handleTabsValueChange } = controller
  useHotkey({
    key: "f",
    cmdOrCtrl: true,
    alt: false,
    shift: false,
    target: "window",
    when: () => props.tabs().length > 0 && !hasBlockingModalLayer(),
    run: (event) => {
      if (event.defaultPrevented) return
      const dock = document.getElementById("rightDock")
      if (!dock || dock.getAttribute("data-open") !== "true" || dock.getClientRects().length === 0) return
      const conversationEl = document.getElementById("conversationWorkspace")
      if (conversationEl && conversationEl.getClientRects().length > 0) return
      const active = document.activeElement
      if (active instanceof Element && active.closest(".right-dock")) return
      if (event.target instanceof Element && event.target.closest(".right-dock")) return
      if (dispatchVisibleDockFindShortcut(event, document)) {
        event.preventDefault()
      }
    },
  })
  const dirtyCount = () => (props.dirtyFileCount?.() ?? 0).toLocaleString(localeTag())
  const saveAllLabel = () => t("file_editor.save_all", { count: dirtyCount() })
  return (
    <Tabs
      class="right-dock-tabs-root"
      value={tabsValue()}
      onValueChange={handleTabsValueChange}
      onKeyDown={props.onKeyDown}
    >
      <div class="right-dock-tabs">
        {renderDockStrip(controller, props)}

        {renderDockContext(controller, props)}

        <div class="right-dock-header-actions">
          {renderDockOverflow(controller, props)}

          {renderDockAdd(controller, props)}

          <Show when={(saving() || (props.dirtyFileCount?.() ?? 0) > 1) && props.onSaveAllDirty}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="accent"
              class="right-dock-save-all"
              data-ui="right-dock-save-all"
              title={t("file_editor.save_all_hint", { count: dirtyCount() })}
              aria-label={saveAllLabel()}
              aria-disabled={saving() || undefined}
              aria-busy={saving() || undefined}
              onClick={(event) => {
                if (!saving()) void saveAll(event.currentTarget)
              }}
            >
              <Icon name="check" size="compact" />
              <span class="right-dock-save-label">{saveAllLabel()}</span>
              <span class="right-dock-save-count" aria-hidden="true">({dirtyCount()})</span>
            </Button>
          </Show>

          <span class="right-dock-header-sep" aria-hidden="true" />

          <Show when={props.onToggleSplit && props.tabs().length > 0}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-chrome="icon-action"
              data-ui="right-dock-split-toggle"
              class="right-dock-split-toggle"
              aria-pressed={Boolean(splitTab())}
              title={t(splitTab() ? "right_dock.split.close" : "right_dock.split.toggle")}
              aria-label={t(splitTab() ? "right_dock.split.close" : "right_dock.split.toggle")}
              onClick={() => props.onToggleSplit?.()}
            >
              <Icon name="panel-right" size="medium" />
            </Button>
          </Show>

          <Show when={!rightDockCompactSingle()}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-chrome="icon-action"
              data-ui="right-dock-expand"
              class="right-dock-expand"
              aria-pressed={props.expanded()}
              title={t(props.expanded() ? "right_dock.restore" : "right_dock.expand")}
              aria-label={t(props.expanded() ? "right_dock.restore" : "right_dock.expand")}
              onClick={() => props.onToggleExpanded()}
            >
              <Icon name={props.expanded() ? "restore" : "maximize"} size="medium" />
            </Button>
          </Show>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            class="right-dock-close"
            title={t("right_dock.close")}
            aria-label={t("right_dock.close")}
            onClick={() => {
              props.onAddMenuOpenChange(false)
              props.onOverflowMenuOpenChange(false)
              props.onCloseDock()
            }}
          >
            <Icon name="close" size="medium" />
          </Button>
        </div>
      </div>

      <Show when={progress()}>
        {(value) => (
          <div role="status" class="right-dock-save-status" data-ui="right-dock-save-status">
            {t(saving() ? "file_editor.batch_progress" : "file_editor.batch_result", {
              done: (value().saved + value().failed).toLocaleString(localeTag()),
              total: value().total.toLocaleString(localeTag()),
              saved: value().saved.toLocaleString(localeTag()),
              failed: value().failed.toLocaleString(localeTag()),
            })}
          </div>
        )}
      </Show>

      {renderDockBody(controller, props)}
    </Tabs>
  )
}
