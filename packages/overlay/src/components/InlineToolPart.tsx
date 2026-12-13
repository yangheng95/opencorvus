import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import stripAnsi from "strip-ansi"
import { shellCommandOutput } from "@opencorvus-ai/util/shell-result"
import { ChangeLineStats, DiffView, changeStatusLabel } from "./DiffView"
import { summarizeFileChanges } from "../services/diff"
import {
  describeToolCall,
  normalizeToolStatus,
  displayToolDetail,
  TODO_TOOLS,
  readToolResultSummary,
  toolNameKey,
  toolInputProgress,
  toolInputCommand,
  toolFailurePresentation,
  toolPayloadText,
} from "../utils/tool"
import { extToLang, renderCodeBlock } from "../utils/markdown"
import { boardStore, selectedConversationDirectory } from "../store/board"
import { TodoListPart, extractTodos } from "./TodoListPart"
import { FilePart } from "./FilePart"
import { toolFileChangesFromState, type ToolFileChange } from "../utils/tool-file-changes"
import { STREAMING_ACTIVE_TEXT_LIMIT, visibleStreamingText } from "./text-part-model"
import {
  captureApiAuthority,
  isApiAuthorityCurrent,
  fetchResourceAsObjectUrl,
  peekResourceObjectUrl,
  resolveResourceUrl,
} from "../services/api"
import { readToolPart } from "../services/tool-part"
import { fileEditorReserved, openSourceFileEditor } from "../services/file-workbench"
import { formatErrorDetails } from "../services/diagnostics"
import { PreviewableImage } from "./ImagePreview"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { localeTag, t, tc } from "../utils/i18n"
import { ComputerControlSurface } from "./ComputerControlSurface"
import { BrowserLiveViewSurface } from "./BrowserLiveViewSurface"
import { ToolPayload } from "./ToolPayload"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { shouldCollapseCompletedToolOutput, unwrapSkillToolOutput } from "../utils/tool-payload-format"
import { conversationDeferredToolState, conversationToolIdentity } from "@opencorvus-ai/transport-protocol"

// Same tool-kind sets used to drive code rendering below.
const FILE_WRITE_TOOLS = new Set(["write", "writefile"])
const FILE_EDIT_TOOLS = new Set(["edit", "editfile", "applypatch"])
const FILE_READ_TOOLS = new Set(["read", "readfile"])
const SHELL_TOOLS = new Set(["bash", "shellcommand", "runcommand"])
function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function hasToolPayloadValue(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value === "string") return Boolean(value.trim())
  if (Array.isArray(value)) return value.length > 0
  if (isRecord(value)) return Object.keys(value).length > 0
  return true
}

function BrowserEvidenceImage(props: { url: string; alt: string }) {
  const authed = () => props.url.startsWith("/")
  const [objectUrl] = createResource(
    () => (authed() ? { url: props.url, authority: captureApiAuthority() } : null),
    (source) => fetchResourceAsObjectUrl(source.url, { authority: source.authority }),
    { initialValue: authed() ? (peekResourceObjectUrl(props.url) ?? null) : null },
  )
  const resolved = () => (authed() ? !objectUrl.loading && objectUrl() : resolveResourceUrl(props.url))

  return (
    <Show when={!objectUrl.error}>
      <Show when={resolved()}>
        {(src) => (
          <PreviewableImage
            src={src()}
            resourceUrl={authed() ? props.url : undefined}
            imageClass="msg-browser-evidence__image"
            triggerClass="msg-browser-evidence__trigger"
            alt={props.alt}
          />
        )}
      </Show>
    </Show>
  )
}

function browserEvidenceAlt(evidence: { title: string; url: string; viewport: string }): string {
  const label = evidence.title || evidence.url || evidence.viewport
  return label ? t("tool.browser_observation_alt_with_label", { label }) : t("tool.browser_observation_alt")
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return ""
}

type ToolAttachment = {
  type: "file"
  url: string
  mime?: string
  mediaType?: string
  filename?: string
}

function browserEvidenceScreenshotUrlFromState(state: Record<string, any>): string {
  const metadata = isRecord(state.metadata) ? state.metadata : {}
  const browser = isRecord(metadata.browser) ? metadata.browser : {}
  const screenshot = isRecord(browser.screenshot) ? browser.screenshot : {}
  return firstString(screenshot.attachmentUrl)
}

function toolAttachments(part: any, state: Record<string, any>, browserScreenshotUrl = ""): ToolAttachment[] {
  const source = Array.isArray(state.attachments)
    ? state.attachments
    : Array.isArray(part?.attachments)
      ? part.attachments
      : []
  return source.flatMap((attachment: unknown): ToolAttachment[] => {
    if (!isRecord(attachment)) return []
    const url = firstString(attachment.url)
    if (!url) return []
    if (browserScreenshotUrl && url === browserScreenshotUrl) return []
    const mime = firstString(attachment.mime)
    const mediaType = firstString(attachment.mediaType)
    const filename = firstString(attachment.filename, attachment.name)
    return [
      {
        type: "file",
        url,
        ...(mime ? { mime } : {}),
        ...(mediaType ? { mediaType } : {}),
        ...(filename ? { filename } : {}),
      },
    ]
  })
}
const READ_NOTE_RE = /^\((?:Showing|End of file|Output capped at)/

interface ParsedReadOutput {
  kind: "file" | "directory"
  body: string
  note?: string
  reminder?: string
}

function isFileContentTool(key: string): boolean {
  return FILE_WRITE_TOOLS.has(key) || FILE_EDIT_TOOLS.has(key) || FILE_READ_TOOLS.has(key)
}

function extractFilePath(inp: any): string {
  return inp?.file_path ?? inp?.filePath ?? inp?.path ?? inp?.filename ?? ""
}

function extractCodeContent(key: string, inp: any, out: string): string {
  if (FILE_WRITE_TOOLS.has(key)) return inp?.content ?? inp?.text ?? ""
  if (FILE_EDIT_TOOLS.has(key)) {
    const oldStr = inp?.old_string ?? ""
    const newStr = inp?.new_string ?? ""
    if (oldStr && newStr) return `--- old\n${oldStr}\n--- new\n${newStr}`
    return newStr || (inp?.content ?? "")
  }
  if (FILE_READ_TOOLS.has(key)) return out
  return ""
}

function extractTaggedBlock(text: string, tag: string): string | null {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const start = text.indexOf(open)
  if (start < 0) return null
  const end = text.indexOf(close, start + open.length)
  if (end < 0) return null
  let inner = text.slice(start + open.length, end)
  if (inner.startsWith("\n")) inner = inner.slice(1)
  if (inner.endsWith("\n")) inner = inner.slice(0, -1)
  return inner
}

function splitReadBody(block: string): { body: string; note?: string } {
  const lines = block.split("\n")
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop()
  const last = lines[lines.length - 1]?.trim() ?? ""
  if (!READ_NOTE_RE.test(last)) {
    return { body: lines.join("\n") }
  }
  lines.pop()
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop()
  return { body: lines.join("\n"), note: last }
}

function parseReadOutput(output: string): ParsedReadOutput | null {
  const type = extractTaggedBlock(output, "type")
  if (type !== "file" && type !== "directory") return null
  const block = extractTaggedBlock(output, type === "file" ? "content" : "entries")
  if (block === null) return null
  const { body, note } = splitReadBody(block)
  const reminder = extractTaggedBlock(output, "system-reminder")?.trim() || undefined
  return {
    kind: type,
    body,
    note,
    reminder,
  }
}

function ToolDiffList(props: { items: ToolFileChange[]; partial: boolean }) {
  const totals = () => summarizeFileChanges(props.items)

  return (
    <section class="msg-tool-diffs">
      <Show when={props.partial}>
        <div class="msg-tool-payload__label">{t("tool.changes_before_failure")}</div>
      </Show>
      <div class="msg-tool-diffs__summary">
        <span class="msg-tool-diffs__count">{tc("files.changed", props.items.length)}</span>
        <span class="msg-tool-diffs__meta">
          <ChangeLineStats additions={totals().additions} deletions={totals().deletions} aggregate />
        </span>
      </div>
      <For each={props.items}>
        {(item) => (
          <section class="msg-tool-diff-card">
            <header class="msg-tool-diff-card__head">
              <div class="msg-tool-diff-card__copy">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="accent"
                  data-ui="tool-diff-open-file"
                  data-file-path={item.openPath}
                  title={item.openPath}
                >
                  {item.displayPath}
                </Button>
                <span class="change-status" data-status={item.status}>
                  {changeStatusLabel(item.status, item.previousPath)}
                </span>
              </div>
              <div class="msg-tool-diff-card__meta">
                <ChangeLineStats additions={item.additions} deletions={item.deletions} isText={item.isText} />
              </div>
            </header>
            <div class="msg-tool-diff-card__body">
              <DiffView item={item} />
            </div>
          </section>
        )}
      </For>
    </section>
  )
}

/**
 * Render a tool invocation. Three visual modes:
 *  - mode="inline" (default): single-line chip only.
 *  - mode="block":            chip + full output body.
 *  - mode="body":             output body only (used when the caller already
 *                             rendered its own header, e.g. inside a tool Card).
 */
export function InlineToolPart(props: { part: any; mode?: "inline" | "block" | "body" }) {
  const mode = () => props.mode ?? "inline"
  const deferredSource = () => {
    const deferred = conversationDeferredToolState(props.part?.state?.metadata)
    if (!deferred) return null
    const sessionID = String(props.part?.sessionID || "").trim()
    const messageID = String(props.part?.messageID || "").trim()
    const partID = String(props.part?.id || "").trim()
    const directory = selectedConversationDirectory()
    if (!sessionID || !messageID || !partID || !directory) {
      throw new Error(`Deferred Tool Part ${partID || "<missing>"} has incomplete persisted identity`)
    }
    return {
      authority: captureApiAuthority(),
      sessionID,
      messageID,
      partID,
      directory,
      integrity: deferred,
    }
  }
  const [persistedPart, { refetch }] = createResource(deferredSource, readToolPart)
  const part = () => (!persistedPart.loading && !persistedPart.error && persistedPart()) || props.part
  const state = () => part().state || {}
  const toolName = () => part().tool || "unknown"
  const input = () => state().input || {}
  const display = createMemo(() => describeToolCall(toolName(), input(), state(), selectedConversationDirectory()))
  const toolIdentity = createMemo(() => conversationToolIdentity(toolName(), input(), state().metadata))
  const collapseOutput = () =>
    shouldCollapseCompletedToolOutput({
      toolKey: toolNameKey(toolName()),
      status: display().status,
      identityKind: toolIdentity()?.kind,
    })
  // Result availability follows the original call lifecycle. MCP can return a
  // completed protocol result whose execution is displayed as an error.
  const status = () => normalizeToolStatus(state().status) || "pending"
  const savedOutputPath = createMemo(() => {
    if (status() !== "completed" || !selectedConversationDirectory()) return undefined
    const metadata = state().metadata
    return isRecord(metadata) && metadata.truncated === true &&
      typeof metadata.outputPath === "string" && metadata.outputPath.trim()
      ? metadata.outputPath
      : undefined
  })
  const icon = () => display().icon
  const detail = () => {
    const raw = display().detail
    return raw && raw.toLowerCase() !== toolName().toLowerCase() ? raw : ""
  }
  const raw = () => {
    const st = state()
    const r = typeof st.raw === "string" ? st.raw : ""
    return status() === "completed" ? r : visibleStreamingText(r)
  }
  const originalOutput = () => state().output || ""
  const output = () => stripAnsi(originalOutput())
  const failure = createMemo(() => toolFailurePresentation(state().failure))
  const failureClipboard = createClipboardCopy({
    text: () => stripAnsi(failure().diagnostic ?? ""),
    label: () => t("tool.copy_failure_diagnostic"),
    diagnosticID: "tool-failure",
  })
  const error = () => stripAnsi(failure().message || state().error || "") || output()
  const key = () => toolNameKey(toolName())
  const shellProgressOutput = createMemo(() => {
    if (!SHELL_TOOLS.has(key()) || (status() !== "running" && status() !== "error")) return ""
    const metadata = state().metadata
    return isRecord(metadata) && typeof metadata.output === "string" ? stripAnsi(metadata.output) : ""
  })
  const readView = createMemo(() => {
    if (status() !== "completed") return null
    if (!FILE_READ_TOOLS.has(key())) return null
    return parseReadOutput(output())
  })
  const readSummary = createMemo(() => readView() ? readToolResultSummary(state().metadata) : undefined)

  // Code rendering for completed file-content tools — always full (no
  // truncation) because block mode lives inside its own <Card> body
  // which is only rendered when the user expanded it.
  const codeResult = createMemo(() => {
    const k = key()
    if (!isFileContentTool(k)) return null
    if (FILE_READ_TOOLS.has(k) && status() !== "completed") return null
    if (status() !== "completed" && status() !== "running" && status() !== "pending") return null
    const parsedRead = readView()
    const fullContent = FILE_READ_TOOLS.has(k)
      ? (parsedRead?.body ?? extractCodeContent(k, input(), output()))
      : extractCodeContent(k, input(), output())
    const content =
      status() === "completed" ? fullContent : visibleStreamingText(fullContent, STREAMING_ACTIVE_TEXT_LIMIT)
    if (!content) return null
    const lang = parsedRead?.kind === "directory" ? "plaintext" : extToLang(extractFilePath(input()))
    return renderCodeBlock(content, lang, Infinity)
  })

  // Structured todo list — populated during streaming from state.input.todos,
  // once committed from state.metadata.todos. Both shapes are handled by
  // extractTodos so a streaming or completed todo renders identically.
  const todoItems = createMemo(() => {
    if (!TODO_TOOLS.has(key())) return null
    return extractTodos(state())
  })
  const toolDiffs = createMemo(() => {
    if (status() !== "completed" && status() !== "error") return null
    const source = part()
    const context =
      typeof source.sessionID === "string" &&
      source.sessionID &&
      typeof source.messageID === "string" &&
      source.messageID &&
      typeof source.id === "string" &&
      source.id
        ? { sessionID: source.sessionID, messageID: source.messageID, partID: source.id }
        : undefined
    const changes = toolFileChangesFromState(state(), selectedConversationDirectory(), context)
    return changes.length > 0 ? changes : null
  })
  const browserEvidenceScreenshotUrl = createMemo(() =>
    status() === "completed" ? browserEvidenceScreenshotUrlFromState(state()) : "",
  )
  const attachments = createMemo(() =>
    status() === "completed" ? toolAttachments(part(), state(), browserEvidenceScreenshotUrl()) : [],
  )
  const showStructuredOutput = createMemo(() => (toolDiffs()?.length ?? 0) > 0)
  const browserEvidence = createMemo(() => {
    if (status() !== "completed") return null
    const metadata = isRecord(state().metadata) ? state().metadata : {}
    const browser = isRecord(metadata.browser) ? metadata.browser : null
    if (!browser) return null
    const viewport = isRecord(browser.viewport) ? browser.viewport : {}
    const diagnostics = isRecord(browser.diagnostics) ? browser.diagnostics : {}
    const diagnosticText = [
      ["console", diagnostics.consoleErrors],
      ["page", diagnostics.pageErrors],
      ["network", diagnostics.failedRequests],
      ["http", diagnostics.httpErrors],
    ]
      .flatMap(([label, value]) => (typeof value === "number" && value > 0 ? [`${label} ${value}`] : []))
      .join(" · ")
    return {
      url: typeof browser.url === "string" ? browser.url : "",
      title: typeof browser.title === "string" ? browser.title : "",
      viewport:
        typeof viewport.width === "number" && typeof viewport.height === "number"
          ? `${viewport.width}x${viewport.height}`
          : "",
      screenshotUrl: browserEvidenceScreenshotUrl(),
      diagnosticText,
    }
  })
  const browserLiveView = createMemo(() => {
    if (status() !== "completed" || key() !== "browsersession") return null
    const metadata = isRecord(state().metadata) ? state().metadata : {}
    const browser = isRecord(metadata.browser) ? metadata.browser : {}
    const sessionID = firstString(part()?.sessionID)
    const browserSessionID = firstString(browser.sessionId)
    if (!sessionID || !browserSessionID || browser.liveViewReady !== true) return null
    return {
      sessionID,
      browserSessionID,
      mode: firstString(browser.mode),
      url: firstString(browser.url),
    }
  })
  const computerControl = createMemo(() => {
    if (status() !== "completed" || key() !== "computersession") return null
    const metadata = isRecord(state().metadata) ? state().metadata : {}
    const computer = isRecord(metadata.computer) ? metadata.computer : {}
    const sessionID = firstString(part()?.sessionID)
    const computerID = firstString(computer.sessionId, computer.computerId)
    if (!sessionID || !computerID || computer.destroyed === true) return null
    return { sessionID, computerID }
  })
  const showPlainOutput = createMemo(() => {
    if (status() !== "completed" || !output().trim() || readView()) return false
    if (showStructuredOutput()) return /<diagnostics\b/i.test(output())
    return !FILE_READ_TOOLS.has(key()) || !codeResult()
  })
  const readableShellOutput = createMemo(() => {
    const exitCode = display().commandExitCode
    if (key() !== "bash" || exitCode === undefined) return
    const result = output()
    const commandOutput = shellCommandOutput(result, exitCode)
    if (commandOutput === result) return
    return commandOutput || t("tool.command_no_output")
  })
  const readableOutputText = createMemo(() => {
    const shellReadable = readableShellOutput()
    if (shellReadable !== undefined) return shellReadable
    if (toolIdentity()?.kind !== "mcp" && (key() === "skill" || key() === "missionskill")) {
      const skillReadable = unwrapSkillToolOutput(output())
      if (skillReadable !== undefined) return skillReadable
    }
    return output() === originalOutput() ? undefined : output()
  })
  const visibleShellCommand = createMemo(() => {
    if (status() === "pending" || !SHELL_TOOLS.has(key())) return ""
    return toolInputCommand(input())
  })
  const specifiedShellWorkdir = createMemo(() => {
    const workdir = input().workdir
    return key() === "bash" && typeof workdir === "string" && workdir.trim() ? workdir : ""
  })
  const hasResultBody = createMemo(() =>
    Boolean(
      (todoItems()?.length ?? 0) > 0 ||
        showStructuredOutput() ||
        codeResult() ||
        readView()?.note ||
        readView()?.reminder ||
        browserEvidence() ||
        browserLiveView() ||
        computerControl() ||
        attachments().length > 0 ||
        shellProgressOutput().trim() ||
        showPlainOutput() ||
        (status() === "error" && error()),
    ),
  )
  const bodyReady = () => !persistedPart.loading && !persistedPart.error && (!deferredSource() || !!persistedPart())
  const inputPayload = () => (status() === "pending" && raw() ? raw() : toolPayloadText(state().input))
  const payloadStateKey = (section: "input" | "metadata" | "output" | "read-note" | "read-reminder") =>
    JSON.stringify([part().sessionID, part().messageID, part().id, section])
  const hasReadOutputBody = () =>
    status() === "completed" &&
    FILE_READ_TOOLS.has(key()) &&
    Boolean((codeResult() && !showStructuredOutput()) || readView()?.note || readView()?.reminder)

  const showChip = () => mode() !== "body"
  const showBody = () => mode() === "block" || mode() === "body"

  return (
    <>
      <Show when={showChip()}>
        <div class="msg-tool" data-status={display().status || "pending"} data-tool={toolName()}>
          <span class="tool-icon" aria-hidden="true">
            <Icon name={icon()} />
          </span>
          <span class="tool-name" title={toolName()}>{display().label}</span>
          <Show when={detail()}>
            <span class="tool-detail" title={detail()}>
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
                disabled={persistedPart.loading}
                onClick={() => void refetch()}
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
                      title={outputPath()}
                      disabled={opening() || fileEditorReserved()}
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
            when={hasToolPayloadValue(state().input) || raw()}
            fallback={<div class="msg-tool-state">{t("tool.no_arguments")}</div>}
          >
            <ToolPayload
              stateKey={payloadStateKey("input")}
              messageID={part().messageID}
              label={t("tool.input_for", { name: toolName() })}
              value={inputPayload()}
              live={status() === "pending"}
              collapsed
            />
          </Show>
          <Show
            when={
              key() === "webfetch" && status() === "completed" && typeof state().title === "string" && state().title
            }
          >
            {(title) => <div class="msg-tool-state">{title()}</div>}
          </Show>
          <Show when={status() === "pending" || status() === "running"}>
            <div class="msg-tool-state" role="status" aria-live={status() === "pending" ? "off" : "polite"}>
              {status() === "pending"
                ? toolInputProgress(t("tool.receiving_input"), display().pendingInputChars)
                : shellProgressOutput().trim()
                  ? display().statusLabel
                  : t("tool.awaiting_result")}
            </div>
          </Show>
          <Show when={display().commandExitCode !== undefined}>
            <div class="msg-tool-state" data-command-exit={display().commandExitCode !== 0 ? "nonzero" : undefined}>
              {display().statusLabel}
            </div>
          </Show>
          <Show when={status() === "completed" && !hasResultBody()}>
            <div class="msg-tool-state">{t("tool.empty_result")}</div>
            <Show when={hasToolPayloadValue(state().metadata)}>
              <ToolPayload
                stateKey={payloadStateKey("metadata")}
                messageID={part().messageID}
                label={t("tool.metadata")}
                value={toolPayloadText(state().metadata)}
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
                <Show when={showStructuredOutput()}>
                  <ToolDiffList items={toolDiffs()!} partial={status() === "error"} />
                </Show>
                <Show
                  when={hasReadOutputBody()}
                  fallback={
                    <Show when={codeResult() && !showStructuredOutput() && !FILE_READ_TOOLS.has(key())}>
                      <div class="msg-tool-code md-content" innerHTML={codeResult()!.html} />
                    </Show>
                  }
                >
                  <section class="msg-tool-payload" aria-label={t("tool.output")}>
                    <div class="msg-tool-payload__label">{t("tool.output")}</div>
                    <Show when={codeResult() && !showStructuredOutput()}>
                      <div class="msg-tool-code md-content" innerHTML={codeResult()!.html} />
                    </Show>
                    <Show when={readView()?.note}>
                      {(note) => (
                        <>
                          <Show when={readSummary()}>
                            {(summary) => <div class="msg-read-meta">{t("tool.read_result_summary", { summary: summary() })}</div>}
                          </Show>
                          <ToolPayload
                            stateKey={payloadStateKey("read-note")}
                            messageID={part().messageID}
                            label={t("tool.read_original_note")}
                            value={note()}
                            collapsed
                          />
                        </>
                      )}
                    </Show>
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
                <Show when={browserEvidence()}>
                  {(evidence) => (
                    <section class="msg-browser-evidence">
                      <Show when={evidence().screenshotUrl}>
                        <BrowserEvidenceImage url={evidence().screenshotUrl} alt={browserEvidenceAlt(evidence())} />
                      </Show>
                      <div class="msg-browser-evidence__meta">
                        <Show when={evidence().title || evidence().url}>
                          <div class="msg-browser-evidence__title">{evidence().title || evidence().url}</div>
                        </Show>
                        <Show when={evidence().url}>
                          <div class="msg-browser-evidence__url">{evidence().url}</div>
                        </Show>
                        <Show when={evidence().viewport || evidence().diagnosticText}>
                          <div class="msg-browser-evidence__facts">
                            {[evidence().viewport, evidence().diagnosticText].filter(Boolean).join(" · ")}
                          </div>
                        </Show>
                      </div>
                    </section>
                  )}
                </Show>
                <Show when={browserLiveView()}>{(live) => <BrowserLiveViewSurface {...live()} />}</Show>
                <Show when={computerControl()}>{(identity) => <ComputerControlSurface {...identity()} />}</Show>
                <Show when={attachments().length > 0}>
                  <section class="msg-tool-attachments">
                    <For each={attachments()}>{(attachment) => <FilePart part={attachment} />}</For>
                  </section>
                </Show>
                <Show when={showPlainOutput()}>
                  <ToolPayload
                    stateKey={payloadStateKey("output")}
                    messageID={part().messageID}
                    label={t("tool.output")}
                    value={originalOutput()}
                    readableText={readableOutputText()}
                    collapsed={collapseOutput()}
                  />
                </Show>
                <Show when={shellProgressOutput().trim()}>
                  <ToolPayload
                    stateKey={payloadStateKey("output")}
                    messageID={part().messageID}
                    label={t(status() === "running" ? "tool.live_output" : "tool.recorded_output")}
                    value={shellProgressOutput()}
                    live={status() === "running"}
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
              title={display().status === "cancelled" ? display().statusLabel : failure().headline}
              actions={(
                <Show when={failure().diagnostic}>
                  <Button
                    variant="outline"
                    tone="neutral"
                    size="icon"
                    title={failureClipboard.label()}
                    aria-label={failureClipboard.label()}
                    aria-disabled={failureClipboard.pending() || undefined}
                    aria-busy={failureClipboard.pending() || undefined}
                    onClick={() => void failureClipboard.copy()}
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
        </Show>
      </Show>
    </>
  )
}
