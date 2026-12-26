import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { RichClipboardError } from "../services/clipboard"
import { outputDocument, OutputImageError, type DocumentOutputSource, type OutputAction } from "../services/document-output"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { topLayerPortalMount } from "../utils/top-layer"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"
import "./DocumentTools.css"

export function DocumentOutputActions(props: {
  source: DocumentOutputSource
  disabled: boolean
  busy?: boolean
  run: (action: (controller: AbortController) => Promise<void>) => void
}) {
  let trigger: HTMLButtonElement | undefined
  let current: AbortController | undefined
  const owner = createMemo(() => ({
    source: props.source, locale: localeTag(), localeSeq: appStore.localeSeq,
    selection: boardStore.selectEpoch, authority: captureApiAuthority(),
  }))
  const [feedback, setFeedback] = createSignal<{ key: string; retry?: OutputAction; images?: OutputImageError["resources"] }>()
  const [pending, setPending] = createSignal(false)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const isBusy = () => Boolean(props.busy) || pending()
  createEffect(() => {
    owner()
    setFeedback(undefined)
    setPending(false)
    setMenuOpen(false)
    onCleanup(() => { current?.abort(); current = undefined })
  })
  createEffect(() => {
    if ((props.disabled || isBusy()) && menuOpen()) setMenuOpen(false)
  })
  function start(action: OutputAction, altOnly = false) {
    if (props.disabled || isBusy()) return
    const snapshot = owner()
    props.run(async controller => {
      current?.abort()
      current = controller
      setFeedback(undefined)
      setPending(true)
      const owns = () => current === controller && !controller.signal.aborted &&
        snapshot === owner() && isApiAuthorityCurrent(snapshot.authority)
      try {
        const key = await outputDocument(snapshot.source, action, altOnly, snapshot.locale, snapshot.localeSeq, controller.signal)
        if (owns()) setFeedback({ key })
      } catch (error) {
        if (!owns()) return
        controller.abort()
        setFeedback({
          key: error instanceof RichClipboardError ? "output." + error.reason :
            error instanceof OutputImageError ? "output.images" : "output.failed",
          images: error instanceof OutputImageError ? error.resources : undefined, retry: action,
        })
      } finally {
        if (controller === current) setPending(false)
      }
    })
  }
  return <>
    <DropdownMenu.Root
      open={!props.disabled && !isBusy() && menuOpen()}
      onOpenChange={(next) => {
        if (props.disabled || isBusy()) setMenuOpen(false)
        else setMenuOpen(next)
      }}
      placement="bottom-end"
      gutter={4}
      fitViewport
    >
      <DropdownMenu.Trigger
        as={Button}
        type="button"
        ref={trigger}
        variant="ghost"
        size="sm"
        tone="neutral"
        disabled={props.disabled}
        aria-disabled={isBusy() || props.disabled || undefined}
        aria-busy={isBusy() || undefined}
        data-ui="document-output-toggle"
      >
        {t(pending() ? "common.loading" : "output.title")}
        <Icon name="chevron-down" size="compact" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal mount={topLayerPortalMount(trigger)}>
        <DropdownMenu.Content data-ui="document-output-menu">
          <DropdownMenu.Item data-ui="document-output-copy-rich" onSelect={() => start("copy-rich")}>
            {t("output.rich")}
          </DropdownMenu.Item>
          <DropdownMenu.Item data-ui="document-output-export-html" onSelect={() => start("export-html")}>
            {t("output.html")}
          </DropdownMenu.Item>
          <DropdownMenu.Item data-ui="document-output-print" onSelect={() => start("print")}>
            {t("output.print")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    <Show when={feedback()} keyed>{message =>
      <div class="document-tools document-output-feedback" role={message.retry ? "alert" : "status"}>
        <span>{t(message.key)} {message.images?.map(({ name, number }) =>
          t("output.resource", { number: number.toLocaleString(localeTag()), name })).join(" · ")}</span>
        <Show when={message.retry}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            tone="neutral"
            data-ui="document-output-retry"
            disabled={props.disabled}
            aria-disabled={isBusy() || undefined}
            aria-busy={pending() || undefined}
            onClick={() => start(message.retry!)}
          >
            {t("common.retry")}
          </Button>
          <Show when={message.images}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              tone="accent"
              data-ui="document-output-alt-only"
              disabled={props.disabled}
              aria-disabled={isBusy() || undefined}
              aria-busy={pending() || undefined}
              onClick={() => start(message.retry!, true)}
            >
              {t("output.alt")}
            </Button>
          </Show>
        </Show>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          tone="neutral"
          onClick={() => {
            setFeedback(undefined)
            if (trigger?.isConnected) trigger.focus()
          }}
        >
          {t("common.close")}
        </Button>
      </div>
    }</Show>
  </>
}
