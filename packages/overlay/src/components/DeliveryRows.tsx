import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"

const PAGE_SIZE = 32

export function createRowPages<T>(rows: () => readonly T[], revealIndex?: () => number) {
  const [requested, setRequested] = createSignal(0)
  if (revealIndex) createEffect(on(revealIndex, value => {
    if (value >= 0) setRequested(Math.floor(value / PAGE_SIZE))
  }))
  const pages = () => Math.ceil(rows().length / PAGE_SIZE)
  const index = () => Math.max(0, Math.min(requested(), pages() - 1))
  const visible = createMemo(() => rows().slice(index() * PAGE_SIZE, (index() + 1) * PAGE_SIZE))
  const Controls = () => (
    <Show when={pages() > 1}>
      <div class="conversation-delivery-pages">
        <Button
          variant="ghost"
          tone="neutral"
          size="mini"
          disabled={!index()}
          onClick={() => setRequested(index() - 1)}
        >
          {t("artifact.file.previous")}
        </Button>
        <span>
          {(index() + 1).toLocaleString(localeTag())} / {pages().toLocaleString(localeTag())}
        </span>
        <Button
          variant="ghost"
          tone="neutral"
          size="mini"
          disabled={index() + 1 >= pages()}
          onClick={() => setRequested(index() + 1)}
        >
          {t("artifact.file.next")}
        </Button>
      </div>
    </Show>
  )
  return { visible, Controls, pages }
}

/** Keep previews, downloads and clipboard controls scoped to one visible page. */
export function DeliveryRows<T>(props: { each: readonly T[]; children: (item: T) => JSX.Element; fallback?: JSX.Element }) {
  const pages = createRowPages(() => props.each)
  return (
    <>
      <pages.Controls />
      <For each={pages.visible()} fallback={props.fallback}>{props.children}</For>
    </>
  )
}
