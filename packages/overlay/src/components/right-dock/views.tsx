import { Show, type JSX } from "solid-js"
import { localeTag, t } from "../../utils/i18n"
import { Icon } from "../ui/Icon"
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

          <Show when={(props.dirtyFileCount?.() ?? 0) > 1 && props.onSaveAllDirty}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="accent"
              class="right-dock-save-all"
              data-ui="right-dock-save-all"
              title={t("file_editor.save_all_hint", {
                count: (props.dirtyFileCount?.() ?? 0).toLocaleString(localeTag()),
              })}
              aria-disabled={saving() || undefined}
              aria-busy={saving() || undefined}
              onClick={() => {
                if (!saving()) void saveAll()
              }}
            >
              <Icon name="check" size="compact" />
              <span>
                {t("file_editor.save_all", { count: (props.dirtyFileCount?.() ?? 0).toLocaleString(localeTag()) })}
              </span>
            </Button>
          </Show>

          <Show when={progress()}>
            {(value) => (
              <span role="status" class="right-dock-save-all">
                {t(saving() ? "file_editor.batch_progress" : "file_editor.batch_result", {
                  done: (value().saved + value().failed).toLocaleString(localeTag()),
                  total: value().total.toLocaleString(localeTag()),
                  saved: value().saved.toLocaleString(localeTag()),
                  failed: value().failed.toLocaleString(localeTag()),
                })}
              </span>
            )}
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

      {renderDockBody(controller, props)}
    </Tabs>
  )
}
