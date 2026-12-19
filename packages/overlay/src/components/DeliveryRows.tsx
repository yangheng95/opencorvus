import { For, Show, createMemo, createSignal, type JSX } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"

const PAGE_SIZE = 32

/** Keep previews, downloads and clipboard controls scoped to one visible page. */
export function DeliveryRows<T>(props: { each: readonly T[]; children: (item: T) => JSX.Element }) {
  const [requested, setRequested] = createSignal(0)
  const pages = () => Math.ceil(props.each.length / PAGE_SIZE)
  const index = () => Math.max(0, Math.min(requested(), pages() - 1))
  const visible = createMemo(() => props.each.slice(index() * PAGE_SIZE, (index() + 1) * PAGE_SIZE))
  return (
    <>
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
      <For each={visible()}>{props.children}</For>
    </>
  )
}
