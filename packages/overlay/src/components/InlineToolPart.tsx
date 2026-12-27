import { ViewportContent } from "./ViewportContent"
import { createMemo, createSignal, For, Show } from "solid-js"
import stripAnsi from "strip-ansi"
import { toolInputProgress, toolPayloadText } from "../utils/tool"
import { boardStore, selectedConversationDirectory } from "../store/board"
import { TodoListPart } from "./TodoListPart"
import { FilePart } from "./FilePart"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { fileEditorReserved, openSourceFileEditor } from "../services/file-workbench"
import { formatErrorDetails } from "../services/diagnostics"
import { Badge } from "./ui/Badge"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { localeTag, t, tc } from "../utils/i18n"
import { ComputerControlSurface } from "./ComputerControlSurface"
import { BrowserLiveViewSurface } from "./BrowserLiveViewSurface"
import { ToolPayload } from "./ToolPayload"
import { hasToolPayloadValue, ToolDiffList, type InlineToolProps } from "./InlineToolPart.content"
import { createInlineToolModel } from "./InlineToolPart.model"

export function InlineToolPart(props: InlineToolProps) {
  return <ViewportContent estimate={64}><ToolContents {...props} /></ViewportContent>
}

function ToolContents(props: InlineToolProps) {
  const {
    mode, persistedPart, refetch, part, state, metadataForPart, toolName, display, collapseOutput,
    stateTitle, status, savedOutputPath, icon, detail, raw, originalOutput, failure, failureClipboard,
    error, key, progressOutput, imageRead, readView, readSummary, codeResult, todoItems, toolDiffs,
    evidence, otherAttachments, showStructuredOutput, browserLiveView, computerControl, showPlainOutput,
    readableOutputText, visibleShellCommand, specifiedShellWorkdir, hasResultBody, bodyReady, inputPayload,
    payloadStateKey, showChip, showBody, failureTitle,
  } = createInlineToolModel(props)

  const ResultMedia = () => (
    <>
      <Show when={evidence()}>
        {(result) => (
          <section class="msg-tool-evidence" data-capture={result().image ? "true" : "false"}>
            <Show when={result().image}>
              {(image) => <FilePart part={image()} presentation="thumbnail" />}
            </Show>
            <div class="msg-tool-evidence__meta">
              <Show when={result().image}>
                <div class="msg-tool-evidence__kind">{result().label}</div>
                <div class="msg-tool-evidence__name">{result().image?.filename}</div>
              </Show>
              <Show when={result().title}>
                <div class="msg-tool-evidence__name">{result().title}</div>
              </Show>
              <Show when={result().location}>
                <div class="msg-tool-evidence__location">{result().location}</div>
              </Show>
              <Show when={result().facts}>
                <div class="msg-tool-evidence__facts">{result().facts}</div>
              </Show>
            </div>
          </section>
        )}
      </Show>
      <Show when={browserLiveView()}>{(live) => <BrowserLiveViewSurface {...live()} />}</Show>
      <Show when={computerControl()}>{(identity) => <ComputerControlSurface {...identity()} />}</Show>
      <Show when={otherAttachments().items.length > 0}>
        <section class="msg-tool-attachments" data-gallery={otherAttachments().gallery ? "true" : undefined}>
          <For each={otherAttachments().items}>
            {(attachment) => (
              <Show when={otherAttachments().gallery} fallback={<FilePart part={attachment} imageGroup={otherAttachments().items} />}>
                <figure class="msg-tool-attachment">
                  <FilePart part={attachment} imageGroup={otherAttachments().items} presentation="thumbnail" displayLabel={attachment.displayLabel} />
                  <figcaption>{attachment.displayLabel}</figcaption>
                </figure>
              </Show>
            )}
          </For>
        </section>
      </Show>
    </>
  )

  return (
    <>
      <Show when={showChip()}>
        <div class="msg-tool" data-status={display().status || "pending"} data-tool={toolName()}>
          <span class="tool-icon" aria-hidden="true">
            <Icon name={icon()} />
          </span>
          <span class="tool-name">{display().label}</span>
          <Show when={detail()}>
            <span class="tool-detail" title={key() === "mergeback" ? detail() : undefined}>
              {detail()}
            </span>
          </Show>
        </div>
      </Show>
      <Show when={showBody()}>
        <Show when={persistedPart.loading}>
          <div class="loading-hint" role="status">
            {t("common.loading")}
          </div>
        </Show>
        <Show when={persistedPart.error}>
          <Feedback
            tone="error"
            title={t("tool.result_load_failed")}
            details={formatErrorDetails(persistedPart.error)}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-disabled={persistedPart.loading || undefined}
                aria-busy={persistedPart.loading || undefined}
                onClick={() => {
                  if (!persistedPart.loading) void refetch()
                }}
              >
                {t(persistedPart.loading ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {t("tool.result_load_retry")}
          </Feedback>
        </Show>
        <Show when={bodyReady()}>
          <Show when={props.part?.contextPruning}>
            {(pruning) => {
              const numbers = createMemo(() => new Intl.NumberFormat(localeTag()))
              return (
                <div class="msg-tool-state" role="status">
                  {t("tool.context_pruned", {
                    before: numbers().format(pruning().charsBefore),
                    after: numbers().format(pruning().charsAfter),
                  })}
                </div>
              )
            }}
          </Show>
          <Show when={savedOutputPath()}>
            {(outputPath) => {
              const [opening, setOpening] = createSignal(false)
              const [failure, setFailure] = createSignal<{ path: string; epoch: number; cause: unknown }>()
              const currentFailure = () => {
                const value = failure()
                return value?.path === outputPath() && value.epoch === boardStore.selectEpoch ? value : undefined
              }
              async function open() {
                const directory = selectedConversationDirectory()
                if (!directory || opening() || fileEditorReserved()) return
                const authority = captureApiAuthority()
                const epoch = boardStore.selectEpoch
                const path = outputPath()
                setFailure(undefined)
                setOpening(true)
                try {
                  await openSourceFileEditor(path, { directory, authority })
                } catch (cause) {
                  if (isApiAuthorityCurrent(authority) && boardStore.selectEpoch === epoch && outputPath() === path) {
                    setFailure({ path, epoch, cause })
                  }
                } finally {
                  setOpening(false)
                }
              }
              return (
                <>
                  <div class="msg-tool-state">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      disabled={fileEditorReserved()}
                      aria-disabled={opening() || undefined}
                      aria-busy={opening() || undefined}
                      onClick={() => void open()}
                    >
                      {t("tool.open_complete_output")}
                    </Button>
                  </div>
                  <Show when={currentFailure()}>
                    {(error) => (
                      <Feedback tone="error" details={formatErrorDetails(error().cause)}>
                        {t("explorer.open_failed")}
                      </Feedback>
                    )}
                  </Show>
                </>
              )
            }}
          </Show>
          <Show
            when={hasToolPayloadValue(state()?.input) || raw()}
            fallback={<div class="msg-tool-state">{t("tool.no_arguments")}</div>}
          >
            <ToolPayload
              stateKey={payloadStateKey("input")}
              messageID={part().messageID}
              label={t("tool.input_for", { name: toolName() })}
              value={inputPayload()}
              live={status() === "pending" ? "input" : undefined}
              collapsed
            />
          </Show>
          <Show
            when={
              key() === "webfetch" && status() === "completed" && stateTitle()
            }
          >
            {(title) => <div class="msg-tool-state">{title()}</div>}
          </Show>
          <Show when={status() === "pending" || status() === "running"}>
            <div class="msg-tool-state" role="status" aria-live={status() === "pending" ? "off" : "polite"}>
              {status() === "pending"
                ? toolInputProgress(t("tool.receiving_input"), display().pendingInputChars)
                : progressOutput().trim()
                  ? display().statusLabel
                  : t("tool.awaiting_result")}
            </div>
          </Show>
          <Show when={display().command}>
            <div class="msg-tool-state" data-command-exit={display().command?.nonzeroProgramExit ? "nonzero" : undefined}>
              {display().statusLabel}
            </div>
          </Show>
          <Show when={status() === "completed" && !hasResultBody()}>
            <div class="msg-tool-state">{t("tool.empty_result")}</div>
            <Show when={hasToolPayloadValue(metadataForPart())}>
              <ToolPayload
                stateKey={payloadStateKey("metadata")}
                messageID={part().messageID}
                label={t("tool.metadata")}
                value={toolPayloadText(metadataForPart())}
                collapsed
              />
            </Show>
          </Show>
          <Show
            when={todoItems() && todoItems()!.length > 0}
            fallback={
              <>
                <Show when={visibleShellCommand()}>
                  {(command) => (
                    <>
                      <Show when={specifiedShellWorkdir()}>
                        {(workdir) => (
                          <dl class="msg-tool-workdir">
                            <dt>{t("tool.command_workdir")}</dt>
                            <dd>{workdir()}</dd>
                          </dl>
                        )}
                      </Show>
                      <div class="msg-tool-command">
                        <span class="msg-tool-command__prompt" aria-hidden="true">
                          $
                        </span>
                        <code>{command()}</code>
                      </div>
                    </>
                  )}
                </Show>
                <Show when={codeResult() && !showStructuredOutput()}>
                  <div class="msg-tool-code md-content" innerHTML={codeResult()!.html} />
                </Show>
                <Show when={readView()}>
                  <section class="msg-tool-payload" aria-label={t("tool.output")}>
                    <div class="msg-tool-payload__label">{t("tool.output")}</div>
                    <For each={readView()?.sections}>
                      {(section) => (
                        <div class="msg-read-section">
                          <Show when={metadataForPart().batchCount}>
                            <div class="msg-read-section__name">
                              {section.displayLabel}
                              <Show when={section.kind === "missing"}>
                                {" "}<Badge size="sm" tone="warn">{t("tool.read_missing_item")}</Badge>
                              </Show>
                            </div>
                          </Show>
                          <Show when={section.code}>
                            {(code) => <div class="msg-tool-code md-content" innerHTML={code().html} />}
                          </Show>
                          <Show when={section.attachment}>
                            {(file) => (
                              <div class="msg-tool-attachments">
                                <FilePart part={file()} imageGroup={readView()?.files} presentation="thumbnail" displayLabel={section.displayLabel} />
                              </div>
                            )}
                          </Show>
                          <Show when={section.kind === "binary" && !section.attachment}>
                            <div class="msg-read-meta">{section.body}</div>
                          </Show>
                          <Show when={metadataForPart().batchCount && (section.kind === "directory" || section.kind === "file") && !section.body}>
                            <div class="msg-read-meta">{tc(section.kind === "directory" ? "tool.read_entries_count" : "tool.read_lines_count", 0)}</div>
                          </Show>
                        </div>
                      )}
                    </For>
                    <Show when={readSummary()}>
                      {(summary) => <div class="msg-read-meta">{t("tool.read_result_summary", { summary: summary() })}</div>}
                    </Show>
                    <ToolPayload
                      stateKey={payloadStateKey("read-note")}
                      messageID={part().messageID}
                      label={metadataForPart().batchCount ? t("tool.read_original_batch") : t("tool.read_original_note")}
                      value={metadataForPart().batchCount ? originalOutput() : readView()?.sections[0]?.note ?? ""}
                      collapsed
                    />
                    <Show when={readView()?.reminder}>
                      {(reminder) => (
                        <ToolPayload
                          stateKey={payloadStateKey("read-reminder")}
                          messageID={part().messageID}
                          label={t("tool.loaded_instructions")}
                          value={reminder()}
                          collapsed
                        />
                      )}
                    </Show>
                  </section>
                </Show>
                <Show when={showPlainOutput()} fallback={<ResultMedia />}>
                  <ToolPayload
                    stateKey={payloadStateKey("output")}
                    messageID={part().messageID}
                    label={t("tool.output")}
                    value={originalOutput()}
                    readableText={readableOutputText()}
                    nativeReceipt={["browser_observe", "browser_act", "computer_observe", "computer_act"].includes(toolName())}
                    collapsed={imageRead() || collapseOutput()}
                  >
                    <ResultMedia />
                  </ToolPayload>
                </Show>
                <Show when={progressOutput().trim()}>
                  <ToolPayload
                    stateKey={payloadStateKey("output")}
                    messageID={part().messageID}
                    label={t(status() === "running" ? "tool.live_output" : "tool.recorded_output")}
                    value={progressOutput()}
                    live={status() === "running" ? "output" : undefined}
                  />
                </Show>
              </>
            }
          >
            <TodoListPart todos={todoItems()!} variant={mode() === "body" ? "card" : "inline"} />
          </Show>
          <Show when={status() === "error" && error()}>
            <Feedback
              tone={display().status === "cancelled" || display().status === "skipped" ? "neutral" : "error"}
              class="msg-tool-failure"
              title={failureTitle()}
              actions={(
                <Show when={failure().diagnostic}>
                  <Button
                    type="button"
                    variant="outline"
                    tone="neutral"
                    size="icon"
                    aria-label={failureClipboard.label()}
                    aria-disabled={failureClipboard.pending() || undefined}
                    aria-busy={failureClipboard.pending() || undefined}
                    onClick={() => {
                      if (!failureClipboard.pending()) void failureClipboard.copy()
                    }}
                  >
                    <Icon name={failureClipboard.copied() ? "check" : "copy"} size="compact" />
                  </Button>
                </Show>
              )}
              details={failure().diagnostic ? (
                <div
                  class="msg-tool-failure-diagnostic"
                  role="region"
                  aria-label={t("tool.failure_diagnostic")}
                  tabIndex={0}
                >
                  {stripAnsi(failure().diagnostic!)}
                </div>
              ) : undefined}
            >
              <div class="msg-tool-failure-message">{error()}</div>
            </Feedback>
            <Show when={failureClipboard.failure()}>
              {(copyFailure) => (
                <Feedback tone="error" title={t("clipboard.copy_failed")} details={copyFailure().details}>
                  {copyFailure().message}
                </Feedback>
              )}
            </Show>
          </Show>
          <Show when={showStructuredOutput()}>
            <ToolDiffList items={toolDiffs()!} status={display().status} />
          </Show>
        </Show>
      </Show>
    </>
  )
}
