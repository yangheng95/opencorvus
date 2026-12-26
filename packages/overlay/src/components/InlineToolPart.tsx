import type { ToolPart } from "@opencorvus-ai/sdk"
import { ViewportContent } from "./ViewportContent"
import { createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import stripAnsi from "strip-ansi"
import { shellCommandOutput } from "@opencorvus-ai/util/shell-result"
import { ChangeLineStats, DiffView, changeStatusLabel } from "./DiffView"
import { summarizeFileChanges } from "../services/diff"
import {
  describeToolCall,
  type ToolDisplayStatus,
  normalizeToolStatus,
  TODO_TOOLS,
  readToolResultSummary,
  requestedReadWindow,
  shortRelativePath,
  toolNameKey,
  toolInputProgress,
  toolInputCommand,
  toolFailurePresentation,
  toolPayloadText,
} from "../utils/tool"
import { extToLang, renderCodeBlock } from "../utils/markdown"
import { toolAttachments } from "../utils/message-part"
import { boardStore, selectedConversationDirectory } from "../store/board"
import { TodoListPart, extractTodos } from "./TodoListPart"
import { FilePart, isImageFilePart } from "./FilePart"
import { record as isRecord, toolMetadata, toolFileChangesFromState, type ToolFileChange } from "../utils/tool-file-changes"
import { STREAMING_ACTIVE_TEXT_LIMIT, visibleStreamingText } from "./text-part-model"
import {
  captureApiAuthority,
  isApiAuthorityCurrent,
} from "../services/api"
import { readToolPart } from "../services/tool-part"
import { fileEditorReserved, openSourceFileEditor } from "../services/file-workbench"
import type { ConversationSourcePart } from "../utils/conversation-source"
import { formatErrorDetails } from "../services/diagnostics"
import { Badge } from "./ui/Badge"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { localeTag, t, tc } from "../utils/i18n"
import { ComputerControlSurface } from "./ComputerControlSurface"
import { BrowserLiveViewSurface } from "./BrowserLiveViewSurface"
import { ToolPayload } from "./ToolPayload"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { shouldCollapseCompletedToolOutput, unwrapSkillToolOutput } from "../utils/tool-payload-format"
import { conversationDeferredToolState, conversationToolIdentity, decodeReadOutput, ReadToolResultFacts } from "@opencorvus-ai/transport-protocol"

// Same tool-kind sets used to drive code rendering below.
const FILE_WRITE_TOOLS = new Set(["write", "writefile"])
const FILE_EDIT_TOOLS = new Set(["edit", "editfile", "applypatch"])
const FILE_READ_TOOLS = new Set(["read", "readfile"])
const SHELL_TOOLS = new Set(["bash", "shellcommand", "runcommand"])

function hasToolPayloadValue(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value === "string") return Boolean(value.trim())
  if (Array.isArray(value)) return value.length > 0
  if (isRecord(value)) return Object.keys(value).length > 0
  return true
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

function attachmentPositionLabel(index: number, name: string) {
  return t("chat.attachment.duplicate_label", { position: (index + 1).toLocaleString(localeTag()), name })
}

function visibleToolAttachments(part: ToolPart): ToolAttachment[] {
  return toolAttachments(part).flatMap((attachment: unknown): ToolAttachment[] => {
    if (!isRecord(attachment)) return []
    const url = firstString(attachment.url)
    if (!url) return []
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

function extractFilePath(inp: Record<string, unknown>): string {
  const path = inp.file_path ?? inp.filePath ?? inp.path ?? inp.filename
  return typeof path === "string" ? path : ""
}

function extractCodeContent(key: string, inp: Record<string, unknown>): string {
  const content = typeof inp.content === "string" ? inp.content : ""
  if (FILE_WRITE_TOOLS.has(key)) return inp.content == null && typeof inp.text === "string" ? inp.text : content
  if (FILE_EDIT_TOOLS.has(key)) {
    const oldStr = typeof inp.old_string === "string" ? inp.old_string : ""
    const newStr = typeof inp.new_string === "string" ? inp.new_string : ""
    if (oldStr && newStr) return `--- old\n${oldStr}\n--- new\n${newStr}`
    return newStr || content
  }
  return ""
}

function ToolDiffList(props: { items: ToolFileChange[]; status?: ToolDisplayStatus }) {
  const totals = () => summarizeFileChanges(props.items)

  return (
    <section class="msg-tool-diffs">
      <Show when={props.status === "error" || props.status === "cancelled"}>
        <div class="msg-tool-payload__label">
          {props.status === "cancelled" ? t("tool.changes_before_cancellation") : t("tool.changes_before_failure")}
        </div>
      </Show>
      <div class="msg-tool-diffs__summary">
        <span class="msg-tool-diffs__count">{tc("files.changed", props.items.length)}</span>
        <span class="msg-tool-diffs__meta">
          <ChangeLineStats {...totals()} aggregate />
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
interface InlineToolProps {
  part: ToolPart
  sources?: readonly ConversationSourcePart[]
  mode?: "inline" | "block" | "body"
  headerDetail?: string
}

export function InlineToolPart(props: InlineToolProps) {
  return <ViewportContent estimate={64}><ToolContents {...props} /></ViewportContent>
}

function ToolContents(props: InlineToolProps) {
  const mode = () => props.mode ?? "inline"
  const deferredSource = () => {
    const deferred = conversationDeferredToolState(toolMetadata(props.part))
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
  const [persistedPart, { refetch }] = createResource(() => {
    const source = deferredSource()
    if (!source) return null
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return { ...source, signal: controller.signal }
  }, readToolPart)
  const part = () => (!persistedPart.loading && !persistedPart.error && persistedPart()) || props.part
  const state = () => part().state
  const metadataForPart = () => toolMetadata(part())
  const toolName = () => part().tool || "unknown"
  const input = () => state()?.input || {}
  const inputFields = (): Record<string, unknown> => {
    const value = input()
    return isRecord(value) ? value : {}
  }
  const display = createMemo(() => describeToolCall(toolName(), input(), state(), selectedConversationDirectory()))
  const toolIdentity = createMemo(() => conversationToolIdentity(toolName(), input(), metadataForPart()))
  const collapseOutput = () =>
    shouldCollapseCompletedToolOutput({
      toolKey: toolNameKey(toolName()),
      status: display().status,
      identityKind: toolIdentity()?.kind,
    })
  // Result availability follows the original call lifecycle. MCP can return a
  // completed protocol result whose execution is displayed as an error.
  const stateTitle = () => {
    const value = state()
    return value && "title" in value && typeof value.title === "string" ? value.title : ""
  }
  const status = () => normalizeToolStatus(state()?.status) || "pending"
  const savedOutputPath = createMemo(() => {
    if (status() !== "completed" || !selectedConversationDirectory()) return undefined
    const metadata = metadataForPart()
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
    const value = state()
    return value && "raw" in value && typeof value.raw === "string" ? value.raw : ""
  }
  const originalOutput = () => {
    const value = state()
    return value && "output" in value && typeof value.output === "string" ? value.output : ""
  }
  const output = () => stripAnsi(originalOutput())
  const failure = createMemo(() => {
    const value = state()
    return toolFailurePresentation(value?.status === "error" ? value.failure : undefined)
  })
  const failureClipboard = createClipboardCopy({
    text: () => stripAnsi(failure().diagnostic ?? ""),
    label: () => t("tool.copy_failure_diagnostic"),
    diagnosticID: "tool-failure",
  })
  const error = () => {
    const value = state()
    const detail = value && "error" in value && typeof value.error === "string" ? value.error : ""
    return stripAnsi(failure().message || detail) || output()
  }
  const key = () => toolNameKey(toolName())
  const progressOutput = createMemo(() => {
    if (!SHELL_TOOLS.has(key()) && key() !== "runscript") return ""
    if (status() !== "running" && status() !== "error") return ""
    const metadata = metadataForPart()
    return isRecord(metadata) && typeof metadata.output === "string" ? stripAnsi(metadata.output) : ""
  })
  const attachments = createMemo(() => status() === "completed" ? visibleToolAttachments(part()) : [])
  const imageRead = createMemo(() => {
    if (!FILE_READ_TOOLS.has(key()) || !attachments().length) return false
    const metadata = metadataForPart()
    const facts = ReadToolResultFacts.safeParse(metadata)
    return facts.success && facts.data.readType === "binary" &&
      attachments().length === (metadata.batchCount ?? 1) && attachments().every(isImageFilePart)
  })
  const readView = createMemo(() => {
    if (status() !== "completed" || !FILE_READ_TOOLS.has(key()) || imageRead()) return
    const metadata = metadataForPart()
    if (!ReadToolResultFacts.safeParse(metadata).success) return
    const receipt = decodeReadOutput(originalOutput(), metadata)
    if (!receipt) return
    const snapshots: unknown[] = Array.isArray(metadata.snapshots) ? metadata.snapshots : []
    const requestedFiles = inputFields().files
    const remaining = [...attachments()]
    const toolPartID = part().id
    const titles = new Map<string, string>()
    for (const source of props.sources ?? []) {
      if (toolPartID && source.toolPartID === toolPartID && source.type === "source-file" &&
        source.origin === "attachment" && source.path && source.title) {
        titles.set(source.path, source.title)
      }
    }
    const sections = receipt.sections.map((section, index) => {
      const snapshot = snapshots.find((item): item is Record<string, unknown> => isRecord(item) && item.index === index)
      // A crop and its original may both be present in the same batch.
      // Match the actual returned file, not the shared source of the two.
      const source = isRecord(snapshot?.imageRegion) ? snapshot.imageRegion.detail : snapshot?.source
      const returned = isRecord(source) ? source : undefined
      const url = returned?.url
      const at = section.kind === "binary" ? remaining.findIndex((file) => file.url === url) : -1
      const attachment = at >= 0 ? remaining.splice(at, 1)[0] : undefined
      const name = firstString(attachment?.filename, returned?.filename, titles.get(section.path)) ||
        shortRelativePath(section.path, selectedConversationDirectory())
      const lang = section.kind === "directory" ? "plaintext" : extToLang(section.path)
      const code = section.body && (section.kind === "file" || section.kind === "directory")
        ? renderCodeBlock(stripAnsi(section.body), lang, Infinity) : undefined
      const displayLabel = metadata.batchCount ? attachmentPositionLabel(index, [
        section.kind === "directory" ? `${name}/` : name,
        requestedReadWindow(Array.isArray(requestedFiles) ? requestedFiles[index] : undefined),
      ].filter(Boolean).join(t("card.meta_separator"))) : name
      return { ...section, displayLabel, code, attachment: attachment && { ...attachment, displayLabel } }
    })
    const files = sections.flatMap(section => section.attachment ? [section.attachment] : [])
    return { sections, files, remaining, reminder: receipt.reminder }
  })
  const readSummary = createMemo(() => readView() && !metadataForPart().batchCount ? readToolResultSummary(metadataForPart()) : undefined)

  // Code rendering for completed file-content tools — always full (no
  // truncation) because block mode lives inside its own <Card> body
  // which is only rendered when the user expanded it.
  const codeResult = createMemo(() => {
    const k = key()
    if (!FILE_WRITE_TOOLS.has(k) && !FILE_EDIT_TOOLS.has(k)) return null
    if (status() !== "completed" && status() !== "running" && status() !== "pending") return null
    const fullContent = extractCodeContent(k, inputFields())
    const content =
      status() === "completed" ? fullContent : visibleStreamingText(fullContent, STREAMING_ACTIVE_TEXT_LIMIT)
    if (!content) return null
    const lang = extToLang(extractFilePath(inputFields()))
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
  const evidence = createMemo(() => {
    if (status() !== "completed") return
    const metadata = metadataForPart() ?? {}
    const browser = isRecord(metadata.browser) ? metadata.browser : undefined
    const computer = isRecord(metadata.computer) ? metadata.computer : undefined
    const screenshot = isRecord(browser?.screenshot) ? browser.screenshot : undefined
    const image = browser
      ? attachments().find((file) => file.url === screenshot?.attachmentUrl && isImageFilePart(file))
      : computer ? attachments().find(isImageFilePart) : undefined
    if (!browser && !image) return

    const target = isRecord(computer?.activeTarget) ? computer.activeTarget : undefined
    const label = browser ? t("tool.capture.browser")
      : computer?.mode === "zoom" ? t("tool.capture.region")
      : computer?.mode === "desktop" ? t("tool.capture.desktop")
      : t("tool.capture.window")
    const location = browser
      ? firstString(browser.url)
      : firstString(target?.title, target?.appName)
    const title = firstString(browser?.title)
    const size = screenshot ?? (isRecord(browser?.viewport) ? browser.viewport : computer)
    const format = new Intl.NumberFormat(localeTag())
    const dimensions = typeof size?.width === "number" && typeof size?.height === "number"
      ? `${format.format(size.width)} × ${format.format(size.height)} px`
      : ""
    const diagnostics = isRecord(browser?.diagnostics) ? browser.diagnostics : undefined
    const facts = [
      dimensions,
      typeof diagnostics?.consoleErrors === "number" && diagnostics.consoleErrors > 0 && t("tool.capture.console", { count: format.format(diagnostics.consoleErrors) }),
      typeof diagnostics?.pageErrors === "number" && diagnostics.pageErrors > 0 && t("tool.capture.page", { count: format.format(diagnostics.pageErrors) }),
      typeof diagnostics?.failedRequests === "number" && diagnostics.failedRequests > 0 && t("tool.capture.network", { count: format.format(diagnostics.failedRequests) }),
      typeof diagnostics?.httpErrors === "number" && diagnostics.httpErrors > 0 && t("tool.capture.http", { count: format.format(diagnostics.httpErrors) }),
    ].filter(Boolean).join(" · ")
    if (!image && !location && !title && !facts) return
    return { image, label, location, title: title === location ? "" : title, facts }
  })
  const otherAttachments = createMemo(() => {
    const files = readView()?.remaining ?? attachments().filter((file) => file !== evidence()?.image)
    const gallery = files.length > 1 && files.every(isImageFilePart) && (!FILE_READ_TOOLS.has(key()) || imageRead())
    const items = files.map((file, index) => ({
      ...file,
      displayLabel: gallery ? attachmentPositionLabel(index, file.filename || t("image_preview.title")) : undefined,
    }))
    return { gallery, items }
  })
  const showStructuredOutput = createMemo(() => (toolDiffs()?.length ?? 0) > 0)
  const browserLiveView = createMemo(() => {
    if (status() !== "completed" || key() !== "browsersession") return null
    const metadata = metadataForPart() ?? {}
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
    const metadata = metadataForPart() ?? {}
    const computer = isRecord(metadata.computer) ? metadata.computer : {}
    const sessionID = firstString(part()?.sessionID)
    const computerID = firstString(computer.sessionId, computer.computerId)
    if (!sessionID || !computerID || computer.destroyed === true) return null
    return { sessionID, computerID }
  })
  const showPlainOutput = createMemo(() => {
    if (status() !== "completed" || !output().trim() || readView()) return false
    // A script can return anything independently of its nested file edits.
    if (showStructuredOutput() && key() !== "runscript") return /<diagnostics\b/i.test(output())
    return true
  })
  const readableShellOutput = createMemo(() => {
    const exitCode = display().command?.exitCode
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
    const workdir = inputFields().workdir
    return key() === "bash" && typeof workdir === "string" && workdir.trim() ? workdir : ""
  })
  const hasResultBody = createMemo(() =>
    Boolean(
      (todoItems()?.length ?? 0) > 0 ||
        showStructuredOutput() ||
        codeResult() ||
        readView() ||
        evidence() ||
        browserLiveView() ||
        computerControl() ||
        attachments().length > 0 ||
        progressOutput().trim() ||
        showPlainOutput() ||
        (status() === "error" && error()),
    ),
  )
  const bodyReady = () => !persistedPart.loading && !persistedPart.error && (!deferredSource() || !!persistedPart())
  const inputPayload = () => (status() === "pending" && raw() ? raw() : toolPayloadText(state()?.input))
  const payloadStateKey = (section: "input" | "metadata" | "output" | "read-note" | "read-reminder") =>
    JSON.stringify([part().sessionID, part().messageID, part().id, section])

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

  const showChip = () => mode() !== "body"
  const showBody = () => mode() === "block" || mode() === "body"
  const failureTitle = () => {
    if (display().status === "cancelled") return display().statusLabel
    const heading = failure().headline
    const visibleDetail = showChip() ? detail() : props.headerDetail
    return visibleDetail === heading ? undefined : heading
  }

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
