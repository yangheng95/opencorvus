import { allowsMotion } from "../utils/motion"
import { createEffect, createSignal, For, on, Show, type JSX } from "solid-js"
import { VList } from "virtua/solid"
import { localeTag, t, tc } from "../utils/i18n"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import {
  LONG_DIFF_RUN,
  diffLineTarget,
  type DiffLineTarget,
  resolveUnifiedDiffLineCells,
  type InlineDiffSegment,
  type RichDiffLine,
  type SplitDiffRow,
} from "../utils/inline-diff"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Disclosure } from "./ui/Disclosure"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export interface DiffLineCommentPayload {
  line: number
  side: "before" | "after"
  lineText: string
  comment: string
}

export interface ActiveLineCommentTarget {
  key: string
  line: number
  side: "before" | "after"
  lineText: string
  trigger?: HTMLButtonElement
}

function commentLabel(side: ActiveLineCommentTarget["side"], number: number, header = false) {
  const version = t(side === "before" ? "diff.recorded_before" : "diff.recorded_after")
  const line = number.toLocaleString(localeTag())
  return `${version} · ${t(header ? "diff.comment_line_label" : "diff.comment_on_line", { line })}`
}

function InlineCommentComposer(props: {
  target: ActiveLineCommentTarget
  onSubmit: (comment: string) => boolean
  onCancel: () => void
}) {
  const [draft, setDraft] = createSignal("")
  const [unavailable, setUnavailable] = createSignal(false)
  let boxRef: HTMLDivElement | undefined
  let inputRef: HTMLTextAreaElement | undefined
  createEffect(() => {
    queueMicrotask(() => {
      boxRef?.scrollIntoView({ block: "nearest", behavior: allowsMotion() ? "smooth" : "instant" })
      inputRef?.focus({ preventScroll: true })
    })
  })
  const submit = () => {
    const text = draft().trim()
    if (!text) return
    setUnavailable(!props.onSubmit(text))
  }
  return (
    <div
      ref={(el) => {
        boxRef = el
      }}
      class="diff-inline-comment"
      data-ui="diff-inline-comment-box"
    >
      <Show when={unavailable()}><span role="alert">{t("browser_preview.live.chat_unavailable")}</span></Show>
      <div class="diff-inline-comment__header">
        <span class="diff-inline-comment__label">
          {commentLabel(props.target.side, props.target.line, true)}
        </span>
      </div>
      <AutoGrowTextarea
        ref={(el) => {
          inputRef = el
        }}
        class="diff-inline-comment__input"
        data-ui="diff-inline-comment-input"
        rows={2}
        maxLines={6}
        value={draft()}
        placeholder={t("diff.comment_placeholder")}
        aria-label={t("diff.comment_placeholder")}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (isPlainEscapeKey(event)) {
            event.preventDefault()
            event.stopPropagation()
            props.onCancel()
          } else if (isFormSubmitShortcut(event, true)) {
            event.preventDefault()
            event.stopPropagation()
            submit()
          }
        }}
      />
      <div class="diff-inline-comment__actions">
        <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={props.onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          variant="solid"
          size="sm"
          tone="accent"
          data-ui="diff-inline-comment-submit"
          disabled={!draft().trim()}
          onClick={submit}
        >
          <Icon name="quotation" size="compact" />
          <span>{t("diff.send_comment_to_chat")}</span>
        </Button>
      </div>
    </div>
  )
}

function DiffCodeSegments(props: { line: RichDiffLine }) {
  return (
    <Show when={props.line.segments && props.line.segments.length > 0} fallback={props.line.text || " "}>
      <For each={props.line.segments}>
        {(segment: InlineDiffSegment) =>
          segment.changed ? (
            <mark class="diff-inline-mark" data-kind={props.line.kind}>
              {segment.text}
            </mark>
          ) : (
            segment.text
          )
        }
      </For>
    </Show>
  )
}

export function DiffLineRow(props: {
  line: RichDiffLine
  activeHunk?: boolean
  onOpenLine?: (line: number, target: DiffLineTarget) => void
  canComment?: boolean
  activeCommentKey?: string
  onStartComment?: (target: ActiveLineCommentTarget) => void
  onSubmitComment?: (comment: string) => boolean
  onCancelComment?: () => void
}) {
  const numericLine = () => {
    const raw = props.line.kind === "del" ? props.line.left : props.line.right || props.line.left
    const parsed = Number.parseInt(String(raw ?? ""), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  const commentSide = (): "before" | "after" => (props.line.kind === "del" ? "before" : "after")
  const commentKey = () => {
    const num = numericLine()
    return num ? `u:${commentSide()}:${num}` : ""
  }
  const lineCells = () => resolveUnifiedDiffLineCells(props.line)
  const isCommenting = () => Boolean(commentKey() && props.activeCommentKey === commentKey())

  return (
    <>
      <div
        class="diff-row"
        data-kind={props.line.kind}
        data-hunk={props.line.hunkIndex}
        data-active-hunk={props.activeHunk ? "true" : undefined}
        data-commenting={isCommenting() ? "true" : undefined}
      >
        <div class="diff-gutter">
          <Show
            when={props.canComment && numericLine()}
            fallback={props.line.kind === "add" ? "+" : props.line.kind === "del" ? "-" : " "}
          >
            {(lineNum) => (
              <>
                <span class="diff-gutter__sign">
                  {props.line.kind === "add" ? "+" : props.line.kind === "del" ? "-" : " "}
                </span>
                <button
                  type="button"
                  class="diff-gutter__comment-btn"
                  data-ui="diff-line-comment-trigger"
                  data-comment-key={commentKey()}
                  title={commentLabel(commentSide(), lineNum())}
                  aria-label={commentLabel(commentSide(), lineNum())}
                  onClick={(event) =>
                    props.onStartComment?.({
                      key: commentKey(),
                      line: lineNum(),
                      side: commentSide(),
                      lineText: props.line.text,
                      trigger: event.currentTarget,
                    })
                  }
                >
                  +
                </button>
              </>
            )}
          </Show>
        </div>
        <div class="diff-num">
          <Show when={props.onOpenLine && lineCells().leftOpenLine} fallback={lineCells().leftLabel}>
            {(lineNum) => (
              <button
                type="button"
                class="diff-num-btn"
                data-ui="diff-open-line"
                title={t("diff.before_line_hint")}
                onClick={(event) => props.onOpenLine?.(lineNum(), diffLineTarget("before", lineNum(), event.altKey))}
              >
                {lineCells().leftLabel}
              </button>
            )}
          </Show>
        </div>
        <div class="diff-num">
          <Show when={props.onOpenLine && lineCells().rightOpenLine} fallback={lineCells().rightLabel}>
            {(lineNum) => (
              <button
                type="button"
                class="diff-num-btn"
                data-ui="diff-open-line"
                title={t("diff.open_line_in_editor", { line: lineNum().toLocaleString(localeTag()) })}
                onClick={(event) => props.onOpenLine?.(lineNum(), diffLineTarget("after", lineNum(), event.altKey))}
              >
                {lineCells().rightLabel}
              </button>
            )}
          </Show>
        </div>
        <div class="diff-code">
          <DiffCodeSegments line={props.line} />
        </div>
      </div>
      <Show when={isCommenting() && numericLine()}>
        {(lineNum) => (
          <InlineCommentComposer
            target={{
              key: commentKey(),
              line: lineNum(),
              side: commentSide(),
              lineText: props.line.text,
            }}
            onSubmit={(comment) => props.onSubmitComment?.(comment) === true}
            onCancel={() => props.onCancelComment?.()}
          />
        )}
      </Show>
    </>
  )
}

export function SplitDiffRowView(props: {
  row: SplitDiffRow
  activeHunk?: boolean
  onOpenLine?: (line: number, target: DiffLineTarget) => void
  canComment?: boolean
  activeCommentKey?: string
  onStartComment?: (target: ActiveLineCommentTarget) => void
  onSubmitComment?: (comment: string) => boolean
  onCancelComment?: () => void
}) {
  const left = () => props.row.left
  const right = () => props.row.right
  const parseNum = (raw: string | number | undefined) => {
    const parsed = Number.parseInt(String(raw ?? ""), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  const leftNum = () => parseNum(left()?.left)
  const rightNum = () => parseNum(right()?.right)
  const leftKey = () => (leftNum() ? `s:before:${leftNum()}` : "")
  const rightKey = () => (rightNum() ? `s:after:${rightNum()}` : "")
  const activeTarget = (): ActiveLineCommentTarget | undefined => {
    if (rightKey() && props.activeCommentKey === rightKey() && rightNum()) {
      return { key: rightKey(), line: rightNum()!, side: "after", lineText: right()?.text ?? "" }
    }
    if (leftKey() && props.activeCommentKey === leftKey() && leftNum()) {
      return { key: leftKey(), line: leftNum()!, side: "before", lineText: left()?.text ?? "" }
    }
    return undefined
  }
  return (
    <>
      <div
        class="diff-split-row"
        data-kind={props.row.kind}
        data-hunk={props.row.hunkIndex}
        data-active-hunk={props.activeHunk ? "true" : undefined}
      >
        <div
          class="diff-split-cell"
          data-side="left"
          data-kind={left()?.kind ?? "empty"}
          data-commenting={leftKey() && props.activeCommentKey === leftKey() ? "true" : undefined}
        >
          <div class="diff-num">
            <Show when={props.onOpenLine && leftNum()} fallback={left()?.left ?? ""}>
              {(num) => (
                <button
                  type="button"
                  class="diff-num-btn"
                  data-ui="diff-open-line"
                  title={t("diff.before_line_hint")}
                  onClick={(event) => props.onOpenLine?.(num(), diffLineTarget("before", num(), event.altKey))}
                >
                  {left()?.left}
                </button>
              )}
            </Show>
          </div>
          <div class="diff-gutter">
            <Show when={props.canComment && leftNum()} fallback={left()?.kind === "del" ? "-" : " "}>
              {(num) => (
                <>
                  <span class="diff-gutter__sign">{left()?.kind === "del" ? "-" : " "}</span>
                  <button
                    type="button"
                    class="diff-gutter__comment-btn"
                    data-ui="diff-line-comment-trigger"
                    data-comment-key={leftKey()}
                    title={commentLabel("before", num())}
                    aria-label={commentLabel("before", num())}
                    onClick={(event) =>
                      props.onStartComment?.({
                        key: leftKey(),
                        line: num(),
                        side: "before",
                        lineText: left()?.text ?? "",
                        trigger: event.currentTarget,
                      })
                    }
                  >
                    +
                  </button>
                </>
              )}
            </Show>
          </div>
          <div class="diff-code">
            <Show when={left()}>{(line) => <DiffCodeSegments line={line()} />}</Show>
          </div>
        </div>
        <div
          class="diff-split-cell"
          data-side="right"
          data-kind={right()?.kind ?? "empty"}
          data-commenting={rightKey() && props.activeCommentKey === rightKey() ? "true" : undefined}
        >
          <div class="diff-num">
            <Show when={props.onOpenLine && rightNum()} fallback={right()?.right ?? ""}>
              {(num) => (
                <button
                  type="button"
                  class="diff-num-btn"
                  data-ui="diff-open-line"
                  title={t("diff.open_line_in_editor", { line: num().toLocaleString(localeTag()) })}
                  onClick={(event) => props.onOpenLine?.(num(), diffLineTarget("after", num(), event.altKey))}
                >
                  {right()?.right}
                </button>
              )}
            </Show>
          </div>
          <div class="diff-gutter">
            <Show when={props.canComment && rightNum()} fallback={right()?.kind === "add" ? "+" : " "}>
              {(num) => (
                <>
                  <span class="diff-gutter__sign">{right()?.kind === "add" ? "+" : " "}</span>
                  <button
                    type="button"
                    class="diff-gutter__comment-btn"
                    data-ui="diff-line-comment-trigger"
                    data-comment-key={rightKey()}
                    title={commentLabel("after", num())}
                    aria-label={commentLabel("after", num())}
                    onClick={(event) =>
                      props.onStartComment?.({
                        key: rightKey(),
                        line: num(),
                        side: "after",
                        lineText: right()?.text ?? "",
                        trigger: event.currentTarget,
                      })
                    }
                  >
                    +
                  </button>
                </>
              )}
            </Show>
          </div>
          <div class="diff-code">
            <Show when={right()}>{(line) => <DiffCodeSegments line={line()} />}</Show>
          </div>
        </div>
      </div>
      <Show when={activeTarget()}>
        {(target) => (
          <InlineCommentComposer
            target={target()}
            onSubmit={(comment) => props.onSubmitComment?.(comment) === true}
            onCancel={() => props.onCancelComment?.()}
          />
        )}
      </Show>
    </>
  )
}

export function DiffContext<T extends RichDiffLine | SplitDiffRow>(props: {
  rows: T[]
  expandAll: boolean
  render: (row: T) => JSX.Element
}) {
  const [expanded, setExpanded] = createSignal(props.expandAll)
  createEffect(on(() => props.expandAll, setExpanded))
  const label = () => {
    const kind = props.rows[0].kind
    const key = kind === "add" ? (expanded() ? "diff.hide_added" : "diff.show_added")
      : kind === "del" ? (expanded() ? "diff.hide_deleted" : "diff.show_deleted")
      : kind === "change" ? (expanded() ? "diff.hide_changed" : "diff.show_changed")
      : (expanded() ? "diff.hide_unchanged" : "diff.show_unchanged")
    return tc(key, props.rows.length, { count: props.rows.length.toLocaleString(localeTag()) })
  }
  return (
    <Disclosure.Root class="diff-context" open={expanded()} onOpenChange={setExpanded}>
      <Disclosure.Trigger class="diff-context__trigger"><span>{label()}</span></Disclosure.Trigger>
      <Disclosure.Content class="diff-context__lines">
        <Show when={expanded()}>
          <Show when={props.rows.length > LONG_DIFF_RUN}
            fallback={<For each={props.rows}>{props.render}</For>}>
            <div class="diff-context__viewport">
              <VList data={props.rows} role="region" aria-label={label()} tabIndex={0}>
                {props.render}
              </VList>
            </div>
          </Show>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}
