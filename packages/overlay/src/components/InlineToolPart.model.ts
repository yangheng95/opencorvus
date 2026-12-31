import { createMemo } from "solid-js"
import stripAnsi from "strip-ansi"
import { shellCommandOutput } from "@opencorvus-ai/util/shell-result"
import {
  describeToolCall, normalizeToolStatus, TODO_TOOLS, readToolResultSummary, requestedReadWindow,
  shortRelativePath, toolNameKey, toolInputCommand, toolFailurePresentation, toolPayloadText,
} from "../utils/tool"
import { extToLang, renderCodeBlock } from "../utils/markdown"
import { selectedConversationDirectory } from "../store/board"
import { fileSourceLabel } from "../utils/conversation-source"
import { extractTodos } from "./TodoListPart"
import { isImageFilePart } from "./FilePart"
import { record as isRecord, toolMetadata, toolFileChangesFromState } from "../utils/tool-file-changes"
import { STREAMING_ACTIVE_TEXT_LIMIT, visibleStreamingText } from "./text-part-model"
import { localeTag, t } from "../utils/i18n"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { shouldCollapseCompletedToolOutput, unwrapSkillToolOutput } from "../utils/tool-payload-format"
import { conversationToolIdentity, decodeReadOutput, ReadToolResultFacts } from "@opencorvus-ai/transport-protocol"
import {
  FILE_WRITE_TOOLS, FILE_EDIT_TOOLS, FILE_READ_TOOLS, SHELL_TOOLS, firstString, attachmentPositionLabel,
  visibleToolAttachments, extractFilePath, extractCodeContent, type InlineToolProps, createPartRead,
} from "./InlineToolPart.content"

export function createInlineToolModel(props: InlineToolProps) {
  const mode = () => props.mode ?? "inline"
  const { deferredSource, persistedPart, refetch, part } = createPartRead(props)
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
    // Identical uploaded bytes share a path. Keep the ordered source occurrences
    // within this tool result, including repeat reads of distinct ZIP members.
    const titles = new Map<string, string[]>()
    for (const source of props.sources ?? []) {
      if (toolPartID && source.toolPartID === toolPartID && source.type === "source-file" &&
        source.origin === "attachment" && source.path && source.title) {
        const names = titles.get(source.path) ?? []
        names.push(fileSourceLabel(source.title, source.symbol))
        titles.set(source.path, names)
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
      const name = firstString(attachment?.filename, returned?.filename, titles.get(section.path)?.shift()) ||
        shortRelativePath(section.path, selectedConversationDirectory())
      const lang = section.kind === "directory" ? "plaintext" : extToLang(section.path)
      const cleanedBody = section.body ? stripAnsi(section.body) : ""
      const unnumberedCopy =
        section.kind === "file" && cleanedBody
          ? cleanedBody
              .split("\n")
              .map((line) => line.replace(/^\d+:(?: |$)/, ""))
              .join("\n")
          : undefined
      const code = section.body && (section.kind === "file" || section.kind === "directory")
        ? renderCodeBlock(cleanedBody, lang, Infinity, unnumberedCopy) : undefined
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
  const bodyReady = () => !deferredSource() ||
    (!persistedPart.loading && !persistedPart.error && persistedPart()?.owner === deferredSource())
  const inputPayload = () => (status() === "pending" && raw() ? raw() : toolPayloadText(state()?.input))
  const payloadStateKey = (section: "input" | "metadata" | "output" | "read-note" | "read-reminder") =>
    JSON.stringify([part().sessionID, part().messageID, part().id, section])

  const showChip = () => mode() !== "body"
  const showBody = () => mode() === "block" || mode() === "body"
  const failureTitle = () => {
    if (display().status === "cancelled") return display().statusLabel
    const heading = failure().headline
    const visibleDetail = showChip() ? detail() : props.headerDetail
    return visibleDetail === heading ? undefined : heading
  }

  return {
    mode, persistedPart, refetch, part, state, metadataForPart, toolName, display, collapseOutput,
    stateTitle, status, savedOutputPath, icon, detail, raw, originalOutput, failure, failureClipboard,
    error, key, progressOutput, imageRead, readView, readSummary, codeResult, todoItems, toolDiffs,
    evidence, otherAttachments, showStructuredOutput, browserLiveView, computerControl, showPlainOutput,
    readableOutputText, visibleShellCommand, specifiedShellWorkdir, hasResultBody, bodyReady, inputPayload,
    payloadStateKey, showChip, showBody, failureTitle,
  }
}
