import { createEffect, createSignal, For, Show } from "solid-js"
import { Bold, Italic, Code, CodeXml, Link, ImagePlus, List, ListOrdered, ListChecks, Table, Quote } from "lucide-solid"
import { t } from "../utils/i18n"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { markdownLink, type MarkdownCommand } from "../utils/markdown-edits"
import { topLayerPortalMount } from "../utils/top-layer"
import { Button } from "./ui/Button"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon } from "./ui/Icon"
import { TextField } from "./ui/TextField"

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const

const WRITING_GROUPS = [
  [
    ["bold", Bold],
    ["italic", Italic],
    ["code", Code],
    ["fence", CodeXml],
    ["link", Link],
  ],
  [
    ["bullet", List],
    ["number", ListOrdered],
    ["task", ListChecks],
  ],
  [
    ["table", Table],
    ["quote", Quote],
    ["image", ImagePlus],
  ],
] as const

export function MarkdownWritingToolbar(props: {
  apply: (command: MarkdownCommand) => void
  insertImages: (files: File[]) => void
  uploading: boolean
  disabled: boolean
}) {
  let picker!: HTMLInputElement
  let headingTrigger: HTMLButtonElement | undefined
  let pendingHeading: (typeof HEADING_LEVELS)[number] | undefined
  const [headingOpen, setHeadingOpen] = createSignal(false)
  const [link, setLink] = createSignal<string>()
  const [invalid, setInvalid] = createSignal(false)
  let linkTrigger: HTMLButtonElement | undefined
  createEffect(() => {
    if (props.disabled) setHeadingOpen(false)
  })
  const cancelLink = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    setLink(undefined)
    if (linkTrigger?.isConnected) linkTrigger.focus({ preventScroll: true })
  }
  const insertLink = () => {
    if (props.disabled) return
    try {
      const href = markdownLink(link() ?? "")
      setLink(undefined)
      props.apply({ kind: "link", href })
    } catch {
      setInvalid(true)
    }
  }
  return <>
    <div class="document-tools markdown-writing" role="group" aria-label={t("markdown.writing")} data-ui="markdown-writing-toolbar">
      <DropdownMenu.Root
        open={headingOpen()}
        onOpenChange={(next) => {
          if (next) pendingHeading = undefined
          setHeadingOpen(props.disabled ? false : next)
        }}
        placement="bottom-start"
        gutter={4}
        fitViewport
      >
        <DropdownMenu.Trigger
          as={Button}
          ref={headingTrigger}
          type="button"
          size="sm"
          variant="ghost"
          tone="neutral"
          class="markdown-writing__heading"
          data-ui="markdown-heading-trigger"
          disabled={props.disabled}
          title={t("markdown.heading")}
          aria-label={t("markdown.heading")}
        >
          <span>H</span>
          <Icon name="chevron-down" size="compact" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal mount={topLayerPortalMount(headingTrigger)}>
          <DropdownMenu.Content
            class="markdown-writing__heading-menu"
            data-ui="markdown-heading-menu"
            onCloseAutoFocus={(event) => {
              const level = pendingHeading
              if (level === undefined) return
              pendingHeading = undefined
              event.preventDefault()
              queueMicrotask(() => {
                if (!props.disabled) props.apply({ kind: "heading", level })
              })
            }}
          >
            <For each={HEADING_LEVELS}>{(level) => (
              <DropdownMenu.Item
                class="markdown-writing__heading-item"
                data-level={level}
                onSelect={() => {
                  pendingHeading = level
                }}
              >
                <span>H{level}</span>
              </DropdownMenu.Item>
            )}</For>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <For each={WRITING_GROUPS}>{(group) => (
        <>
          <span class="markdown-writing__divider" aria-hidden="true" />
          <For each={group}>{([kind, Glyph]) => (
            <Button
              type="button"
              size="icon"
              tone="neutral"
              variant="ghost"
              class="markdown-writing__action"
              data-ui={`markdown-writing-${kind}`}
              aria-expanded={kind === "link" ? link() !== undefined : undefined}
              title={t("markdown." + kind)}
              aria-label={t("markdown." + kind)}
              disabled={props.disabled}
              aria-disabled={(kind === "image" && props.uploading) || undefined}
              aria-busy={kind === "image" && props.uploading ? true : undefined}
              onClick={(event) => {
                if (kind === "link") {
                  if (link() !== undefined) {
                    setLink(undefined)
                    setInvalid(false)
                    return
                  }
                  linkTrigger = event.currentTarget
                  setInvalid(false)
                  setLink("")
                } else if (kind === "image") {
                  if (!props.uploading) picker.click()
                } else props.apply({ kind })
              }}
            >
              <Glyph size="1em" aria-hidden="true" />
            </Button>
          )}</For>
        </>
      )}</For>
      <input type="file" hidden multiple accept="image/png,image/jpeg,image/webp" ref={picker}
        aria-label={t("markdown.image")} onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          if (files.length) props.insertImages(files)
        }} />
      <Show when={props.uploading}><span class="markdown-writing__status" role="status">{t("markdown.uploading")}</span></Show>
    </div>
    <Show when={link() !== undefined}>
      <div
        class="document-tools document-tools--inline"
        data-ui="markdown-link-bar"
        onKeyDown={(event) => {
          if (!event.defaultPrevented && isPlainEscapeKey(event)) {
            cancelLink(event)
          }
        }}
      >
        <TextField.Root size="sm" class="document-tools__field" invalid={invalid()}>
          <TextField.Input
            ref={el => queueMicrotask(() => { if (el.isConnected) el.focus() })}
            data-ui="markdown-link-input"
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            disabled={props.disabled}
            aria-label={t("markdown.link")}
            placeholder={t("markdown.destination")}
            value={link()}
            onInput={e => { setLink(e.currentTarget.value); setInvalid(false) }}
            onKeyDown={e => {
              if (isFormSubmitShortcut(e, false)) {
                e.preventDefault()
                insertLink()
              }
            }}
          />
        </TextField.Root>
        <Button type="button" variant="outline" size="sm" tone="accent" data-ui="markdown-link-submit" disabled={props.disabled} onClick={insertLink}>{t("markdown.link")}</Button>
        <Button type="button" variant="ghost" size="icon" tone="neutral" data-ui="markdown-link-cancel" aria-label={t("common.cancel")} title={t("common.cancel")} onClick={cancelLink}>
          <Icon name="close" size="compact" />
        </Button>
        <Show when={invalid()}><span class="document-tools__alert" data-ui="markdown-link-error" role="alert">{t("markdown.destination")}</span></Show>
      </div>
    </Show>
  </>
}
