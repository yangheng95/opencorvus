import { createEffect, createMemo, createSignal, createUniqueId, For, type JSX, on, onCleanup, Show, untrack } from "solid-js"
import stripAnsi from "strip-ansi"
import { decodeNativeToolReceipt } from "@opencorvus-ai/transport-protocol"
import { conversationUiStore, setToolPayloadDisplayState, toolPayloadDisplayState } from "../store/conversation-ui"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { jsonStringWindow } from "../utils/json-string-window"
import { captureTextReadingAnchor, resolveTextReadingTop } from "../utils/conversation-reading-anchor"
import { t, tc } from "../utils/i18n"
import {
  formatScalarToken,
  isInlineEmptyCollection,
  isInlineScalarArray,
  isPlainObject,
  payloadInitialLimit,
  shouldAutoExpandPayloadNode,
  summarizePayloadNode,
  type ToolPayloadScalar,
} from "../utils/tool-payload-format"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Feedback } from "./ui/Feedback"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { STREAMING_ACTIVE_TEXT_LIMIT } from "./text-part-model"

function scalarDataType(value: unknown): string {
  if (value === null) return "null"
  if (value === "") return "empty"
  return typeof value
}

function readableScalar(value: unknown): unknown {
  return typeof value === "string" ? stripAnsi(value) : value
}

function PayloadScalar(props: { value: unknown }) {
  const value = () => readableScalar(props.value)
  const multiline = () => typeof value() === "string" && /[\r\n]/.test(String(value()))
  return (
    <Show
      when={multiline()}
      fallback={
        <span class="msg-tool-value" data-type={scalarDataType(value())}>
          {props.value === null || typeof props.value === "string" || typeof props.value === "number" || typeof props.value === "boolean"
            ? formatScalarToken(value() as ToolPayloadScalar)
            : String(value())}
        </span>
      }
    >
      <pre class="msg-tool-value">{String(value())}</pre>
    </Show>
  )
}

function PayloadEntries(props: {
  value: unknown
  items: [string, unknown][]
  depth: number
  stateKey: string
  path: string[]
  limit: number
  onShowMore: () => void
}) {
  const isArray = () => Array.isArray(props.value)
  const visibleItems = () => props.items.slice(0, props.limit)
  return (
    <>
      <Show
        when={isArray()}
        fallback={
          <dl class="msg-tool-fields">
            <For each={visibleItems()}>
              {([fieldKey, fieldValue]) => (
                <div class="msg-tool-field">
                  <dt>{fieldKey}</dt>
                  <dd>
                    <PayloadValue
                      value={fieldValue}
                      depth={props.depth + 1}
                      stateKey={props.stateKey}
                      path={[...props.path, fieldKey]}
                    />
                  </dd>
                </div>
              )}
            </For>
          </dl>
        }
      >
        <ol class="msg-tool-array">
          <For each={visibleItems()}>
            {([indexKey, itemValue], index) => {
              const nestedObject = () => isPlainObject(itemValue) && isInlineEmptyCollection(itemValue) === null
              return (
                <li
                  class="msg-tool-array__item"
                  data-item-kind={nestedObject() ? "object" : "value"}
                >
                  <span class="msg-tool-array__index" aria-label={`[${indexKey}]`}>
                    {indexKey}
                  </span>
                  <div class="msg-tool-array__body">
                    <PayloadValue
                      value={itemValue}
                      depth={props.depth + 1}
                      stateKey={props.stateKey}
                      path={[...props.path, indexKey]}
                      inArray
                      indexInParent={index()}
                    />
                  </div>
                </li>
              )
            }}
          </For>
        </ol>
      </Show>
      <Show when={props.items.length > props.limit}>
        <Button type="button" variant="outline" tone="neutral" size="mini" class="msg-tool-more" onClick={props.onShowMore}>
          {t("tool.more_items", { count: props.items.length - props.limit })}
        </Button>
      </Show>
    </>
  )
}

function PayloadValue(props: {
  value: unknown
  sectionLabel?: string
  depth: number
  stateKey: string
  path: string[]
  inArray?: boolean
  indexInParent?: number
}) {
  const emptyLiteral = createMemo(() => isInlineEmptyCollection(props.value))
  const inlineArray = createMemo(() => (isInlineScalarArray(props.value) ? props.value : null))
  const entries = createMemo(() =>
    props.value !== null && typeof props.value === "object" ? Object.entries(props.value) : null,
  )
  const key = () => JSON.stringify([props.stateKey, props.path])
  const defaultOpen = createMemo(() =>
    !props.sectionLabel && shouldAutoExpandPayloadNode({
      value: props.value,
      depth: props.depth,
      inArray: props.inArray,
      indexInParent: props.indexInParent,
    }),
  )
  const open = () => toolPayloadDisplayState(key())?.expanded ?? defaultOpen()
  const limit = () => toolPayloadDisplayState(key())?.limit ?? payloadInitialLimit(props.depth, Array.isArray(props.value))
  const preview = createMemo(() => (open() || props.sectionLabel ? "" : summarizePayloadNode(props.value)))
  const showMore = () => setToolPayloadDisplayState(key(), { limit: limit() + 100 })

  return (
    <Show
      when={emptyLiteral() === null}
      fallback={
        <span class="msg-tool-value" data-type="empty">
          {emptyLiteral()}
        </span>
      }
    >
      <Show
        when={!inlineArray()}
        fallback={
          <div class="msg-tool-scalar-list" role="list">
            <For each={inlineArray()!}>
              {(item) => (
                <span class="msg-tool-scalar-chip" role="listitem" data-type={scalarDataType(readableScalar(item))}>
                  {formatScalarToken(readableScalar(item) as ToolPayloadScalar)}
                </span>
              )}
            </For>
          </div>
        }
      >
        <Show when={entries()} fallback={<PayloadScalar value={props.value} />}>
          {(items) => (
            <Show
              when={props.depth > 0}
              fallback={
                <div class="msg-tool-root">
                  <PayloadEntries
                    value={props.value}
                    items={items()}
                    depth={props.depth}
                    stateKey={props.stateKey}
                    path={props.path}
                    limit={limit()}
                    onShowMore={showMore}
                  />
                </div>
              }
            >
              <details
                class="msg-tool-object"
                open={open()}
                onToggle={(event) => {
                  if (open() !== event.currentTarget.open) {
                    setToolPayloadDisplayState(key(), { expanded: event.currentTarget.open })
                  }
                }}
              >
                <summary class="msg-tool-object__summary">
                  <Show when={props.sectionLabel}><span>{props.sectionLabel}</span></Show>
                  <span class="msg-tool-object__count">
                    {tc(Array.isArray(props.value) ? "tool.items" : "tool.fields", items().length)}
                  </span>
                  <Show when={preview()}>
                    {(summaryText) => <span class="msg-tool-object__preview">{summaryText()}</span>}
                  </Show>
                </summary>
                <Show when={open()}>
                  <PayloadEntries
                    value={props.value}
                    items={items()}
                    depth={props.depth}
                    stateKey={props.stateKey}
                    path={props.path}
                    limit={limit()}
                    onShowMore={showMore}
                  />
                </Show>
              </details>
            </Show>
          )}
        </Show>
      </Show>
    </Show>
  )
}

/** Lossless output disclosure: JSON values preserve multiline strings; raw
 * bytes remain available for copying and inspection. Nested bodies mount on demand. */
export function ToolPayload(props: {
  stateKey: string
  messageID: string
  label: string
  value: string
  readableText?: string
  nativeReceipt?: boolean
  live?: "input" | "output"
  collapsed?: boolean
  children?: JSX.Element
}) {
  const id = createUniqueId()
  const raw = createMemo(() => toolPayloadDisplayState(props.stateKey)?.raw ?? false)
  const expanded = createMemo(() => toolPayloadDisplayState(props.stateKey)?.expanded ?? false)
  const contentVisible = () => !props.collapsed || expanded()
  const liveInput = () => props.live === "input"
  const heldEnd = createMemo(() => liveInput() ? toolPayloadDisplayState(props.stateKey)?.heldInputEnd : undefined)
  const followInput = () => setToolPayloadDisplayState(props.stateKey, {
    heldInputEnd: undefined, readingPosition: undefined, rawReadingPosition: undefined,
  })
  const [content, setContent] = createSignal<HTMLDivElement>()
  createEffect(on([content, () => props.stateKey, raw, expanded, () => props.live], ([element, stateKey, raw, expanded, live]) => {
    if (!element || (expanded && !live)) return
    const owner = untrack(() => conversationUiStore.activeKey)
    const field = raw ? "rawReadingPosition" : "readingPosition"
    const position = () => untrack(() => toolPayloadDisplayState(stateKey)?.[field])
    const current = () => conversationUiStore.activeKey === owner && props.stateKey === stateKey
    const visible = () => element.isConnected && element.clientHeight > 0 && !element.closest("[hidden], [inert]")
    let restoring = true
    let width = element.clientWidth
    const following = () => live === "input" && heldEnd() === undefined
    const read = () => {
      if (restoring || following() || !current() || !visible() || element.clientWidth !== width) return
      setToolPayloadDisplayState(stateKey, { [field]: {
        top: element.scrollTop,
        anchor: captureTextReadingAnchor(element, element.getBoundingClientRect(), position()?.anchor),
      } })
    }
    const restore = createAnimationFrameScheduler(() => {
      if (!current() || !visible()) return
      const saved = position()
      element.scrollTop = following()
        ? element.scrollHeight
        : saved?.anchor ? resolveTextReadingTop(element, saved.anchor) ?? saved.top : saved?.top ?? 0
      width = element.clientWidth
      restoring = false
      read()
    })
    const observer = new ResizeObserver(() => {
      if (!current() || !visible()) return
      restoring = true
      restore.schedule()
    })
    const takeOver = (event: WheelEvent | PointerEvent | KeyboardEvent) => {
      const hold = following()
      if (hold) {
        if ("deltaY" in event && event.deltaY >= 0) return
        if ("key" in event && !["ArrowUp", "PageUp", "Home"].includes(event.key)) return
        if (!current() || !visible()) return
        setToolPayloadDisplayState(stateKey, { heldInputEnd: props.value.length })
      }
      restoring = false
      restore.cancel()
      width = element.clientWidth
      if (hold) read()
    }
    if (live === "input") {
      createEffect(on(() => following() ? props.value.length : undefined, (length) => {
        if (length !== undefined) restore.schedule()
      }))
    }
    observer.observe(element)
    element.addEventListener("scroll", read)
    element.addEventListener("wheel", takeOver, { passive: true })
    element.addEventListener("pointerdown", takeOver)
    element.addEventListener("keydown", takeOver)
    restore.schedule()
    onCleanup(() => {
      restore.cancel()
      observer.disconnect()
      element.removeEventListener("scroll", read)
      element.removeEventListener("wheel", takeOver)
      element.removeEventListener("pointerdown", takeOver)
      element.removeEventListener("keydown", takeOver)
    })
  }))
  const formatLabel = () => t(raw() ? "tool.readable_payload" : "tool.raw_payload", { label: props.label })
  const expansionLabel = () => t(expanded() ? "tool.collapse_payload" : "tool.expand_payload", { label: props.label })
  const hasReadableText = () => liveInput() || props.readableText !== undefined
  const clipboard = createClipboardCopy({
    text: () => props.value,
    label: () => t("tool.copy_payload", {
      label: hasReadableText() ? t("tool.raw_payload", { label: props.label }) : props.label,
    }),
    diagnosticID: "tool-payload",
  })
  const parsed = createMemo<{ value: unknown; body?: string } | undefined>(() => {
    if (props.live) return undefined
    const text = props.readableText ?? props.value
    if (props.nativeReceipt) {
      const receipt = decodeNativeToolReceipt(text)
      return receipt && { value: receipt.header, body: receipt.body }
    }
    try {
      return { value: JSON.parse(text) as unknown }
    } catch {
      return undefined
    }
  })
  const displayedText = () => {
    if (!liveInput()) return raw() ? props.value : props.readableText ?? props.value
    const text = jsonStringWindow(props.value, STREAMING_ACTIVE_TEXT_LIMIT, heldEnd())
    return raw() ? text.raw : stripAnsi(text.readable)
  }
  return (
    <section
      class="msg-tool-payload"
      role="group"
      aria-labelledby={`${id}-label`}
      data-live={props.live ? "true" : undefined}
      data-expanded={expanded() ? "true" : undefined}
    >
      <div class="msg-tool-payload__toolbar">
        <span id={`${id}-label`} class="msg-tool-payload__label">{props.label}</span>
        <Show when={contentVisible() && heldEnd() !== undefined}>
          <Button type="button" variant="outline" tone="neutral" size="mini" aria-controls={`${id}-content`} onClick={followInput}>
            {t("tool.follow_input")}
          </Button>
        </Show>
        <Show when={parsed() || hasReadableText()}>
          <Button
            type="button"
            variant="outline"
            tone="neutral"
            size="mini"
            aria-label={formatLabel()}
            aria-controls={contentVisible() ? `${id}-content` : undefined}
            onClick={() => {
              setToolPayloadDisplayState(props.stateKey, { raw: !raw(), ...(props.collapsed ? { expanded: true } : {}) })
            }}
          >
            {t(raw() ? "tool.readable" : "tool.raw")}
          </Button>
        </Show>
        <Button
          type="button"
          variant="outline"
          tone="neutral"
          size="mini"
          aria-label={expansionLabel()}
          aria-expanded={expanded()}
          aria-controls={contentVisible() ? `${id}-content` : undefined}
          onClick={() => setToolPayloadDisplayState(props.stateKey, { expanded: !expanded() })}
        >
          {t(expanded() ? "tool.collapse_output" : "tool.expand_output")}
        </Button>
        <Button
          type="button"
          variant="outline"
          tone="neutral"
          size="icon"
          aria-label={clipboard.label()}
          aria-disabled={clipboard.pending() || undefined}
          aria-busy={clipboard.pending() || undefined}
          onClick={() => {
            if (!clipboard.pending()) void clipboard.copy()
          }}
        >
          <Icon name={clipboard.copied() ? "check" : "copy"} size="compact" />
        </Button>
      </div>
      <Show when={clipboard.failure()}>
        {(failure) => <Feedback tone="error" title={t("clipboard.copy_failed")} details={failure().details}>{failure().message}</Feedback>}
      </Show>
      {props.children}
      <Show when={contentVisible()}>
        <Show when={liveInput() && (heldEnd() !== undefined || props.value.length > STREAMING_ACTIVE_TEXT_LIMIT)}>
          <div class="msg-tool-state">{t("tool.input_tail")}</div>
        </Show>
        <div
          ref={setContent}
          id={`${id}-content`}
          class="msg-tool-payload__content"
          data-tool-payload-identity={props.stateKey}
          data-tool-message-id={props.messageID}
        >
          <Show when={parsed() && !raw()} fallback={<pre>{displayedText()}</pre>}>
            <Show
              when={parsed()!.body}
              fallback={<PayloadValue value={parsed()!.value} depth={0} stateKey={props.stateKey} path={[]} />}
            >
              {(body) => (
                <div class="msg-tool-root">
                  <PayloadValue
                    value={parsed()!.value}
                    depth={1}
                    stateKey={props.stateKey}
                    path={["receipt"]}
                    sectionLabel={t("tool.receipt_details")}
                  />
                  <pre>{body()}</pre>
                </div>
              )}
            </Show>
          </Show>
        </div>
      </Show>
    </section>
  )
}
