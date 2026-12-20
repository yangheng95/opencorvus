import * as pdfjs from "pdfjs-dist"
import { For, Show } from "solid-js"
import { t } from "../utils/i18n"
import { externalUrl } from "../utils/external-url"
import { Button } from "./ui/Button"

export type PdfOutlineNode = Awaited<ReturnType<pdfjs.PDFDocumentProxy["getOutline"]>>[number]

export function PdfOutlineItems(props: {
  items: readonly PdfOutlineNode[]
  onNavigate: (destination: string | unknown[]) => void
}) {
  return (
    <ol class="msg-artifact-file__outline-items">
      <For each={props.items}>
        {(item) => {
          const label = () => (item.title.trim() ? item.title : t("artifact.file.outline_untitled"))
          const destination = () => (typeof item.dest === "string" || Array.isArray(item.dest) ? item.dest : undefined)
          const href = () => {
            try {
              return item.url ? externalUrl(item.url).href : undefined
            } catch {
              return undefined
            }
          }
          return (
            <li
              classList={{
                "msg-artifact-file__outline-bold": item.bold,
                "msg-artifact-file__outline-italic": item.italic,
              }}
            >
              <Show
                when={href()}
                fallback={
                  <Show when={destination()} keyed fallback={<span>{label()}</span>}>
                    {(target) => (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        class="msg-artifact-file__outline-link"
                        onClick={() => props.onNavigate(target)}
                      >
                        {label()}
                      </Button>
                    )}
                  </Show>
                }
              >
                {(url) => (
                  <a class="msg-artifact-file__outline-link" href={url()}>
                    {label()}
                  </a>
                )}
              </Show>
              <Show when={item.items.length}>
                <PdfOutlineItems items={item.items} onNavigate={props.onNavigate} />
              </Show>
            </li>
          )
        }}
      </For>
    </ol>
  )
}
