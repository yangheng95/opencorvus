import { createSignal, createMemo, createEffect, onCleanup, onMount } from "solid-js"
import { useDisclosure } from "../solid/disclosure"
import { settingsStore } from "../store/settings"
import { t } from "../utils/i18n"
import {
  clampComposerTextareaHeight,
  composerTextareaResizeBounds,
  nextComposerTextareaKeyboardHeight,
  resolveComposerToolbarLayout,
  type ComposerToolbarLayout,
} from "./composer-resizer"
import { currentUIScale } from "../utils/layout-tokens"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"
import {
  type ComposerLaunchModeOption, type ComposerLaunchMode, type ChatComposerProps,
} from "./ChatComposer.contract"
import { createComposerCatalog } from "./ChatComposer.catalog"
import { createComposerAttachments } from "./ChatComposer.attachments"
import { createComposerSubmission } from "./ChatComposer.submission"

export function createChatComposerController(props: ChatComposerProps) {
  const catalog = createComposerCatalog(props)
  const files = createComposerAttachments(props, catalog)
  const submission = createComposerSubmission(props, catalog, files)
  const {
    composerEnabled, busy, text, setFocused, setCaretPosition, setHighlightedMentionKey, savingRunControl,
    parallelismFailure, runControlState, mentionCatalog, activeSquadMentionQuery, squadMentionLoading,
    activeMentionOptions, mentionMenuOpen, selectedMentionOption, mentionPresentation,
    hasMentionPresentation, slashMenuOpen, activeSlashQuery, activeSlashOptions, selectedSlashOption, slashCatalogLoading,
    slashCatalogError, setHighlightedSlashKey, selectSlashOption, resetSlashInteraction, retrySlashCommands,
    setUnattended, setParallelism, syncMentionPresentationScroll, writeDraftText,
    resetMentionInteraction, updateCaretFromTextarea, selectMentionOption, submitErrorMessage, elements,
  } = catalog
  const {
    attachments, attachmentDisplayLabel, attachmentParts, dragover, uploadingCount, attachmentCounts,
    removeAttachment, pickerTarget, addFiles, addFolder, handleDragOver, handleDragLeave, handleDrop, handlePaste,
  } = files
  const {
    composerContext, parkedEditPending, busyQueueModeActive, submissionError, setSubmissionError,
    setComposing, prediction, showLargeRequestWarning, uninstalledSquadIDs, removeUninstalledSquads,
    stopping, handleSubmit, handleKeyDown, primaryAction,
    stopMode, stopLabel, stopDescription, sendDisabled, sendTitle, sendAriaLabel, sendLabel,
  } = submission

  let toolbarRef!: HTMLDivElement
  let overflowTrigger: HTMLButtonElement | undefined
  let overflowContent: HTMLDivElement | undefined
  const [toolbarLayout, setToolbarLayout] = createSignal<ComposerToolbarLayout>("full")
  const [overflowOpen, setOverflowOpen] = createSignal(false)
  const launchModes = useDisclosure()
  const references = useDisclosure()
  const permissions = useDisclosure()
  const models = useDisclosure()
  const reasoning = useDisclosure()
  const [toolbarMeasurement, setToolbarMeasurement] = createSignal({ width: 0, overflow: false })
  let foldedOrigin: string | undefined

  const measureToolbar = () => {
    if (!toolbarRef?.clientWidth) return
    const width = toolbarRef.getBoundingClientRect().width / currentUIScale()
    if (!(width > 0)) return
    const overflow = toolbarRef.scrollWidth > toolbarRef.clientWidth + 1
    setToolbarMeasurement((previous) => {
      // A folded trigger fitting at the same width says nothing about the inline controls.
      if (previous.width === width && (toolbarRef.dataset.layout === "overflow" || previous.overflow === overflow)) {
        return previous
      }
      return { width, overflow }
    })
  }
  createEffect(() => {
    const { width, overflow } = toolbarMeasurement()
    if (!width || overflowOpen()) return
    // Moving the controls into the overflow panel destroys their popovers.
    // Keep the current anchor until dismissal, even during a transient resize.
    const folded = toolbarLayout() === "overflow"
    const keepInline = !folded && (launchModes.open() || permissions.open() || models.open() || reasoning.open())
    const baseNext = resolveComposerToolbarLayout(width, {
      conversationActive: Boolean(props.conversationActive),
      keepInline,
    })
    const next = !keepInline && overflow ? "overflow" : baseNext
    if ((next === "overflow") === folded) {
      setToolbarLayout(next)
      return
    }
    const focused = document.activeElement
    const movingOption = focused instanceof HTMLButtonElement &&
      (toolbarRef.contains(focused) || overflowContent?.contains(focused)) &&
      focused.closest(".composer-toolbar-options") ? focused : undefined
    const origin = movingOption ? movingOption.dataset.ui : foldedOrigin
    const transfer = !!movingOption || focused === overflowTrigger
    setToolbarLayout(next)
    if (!transfer) return
    queueMicrotask(() => {
      if (!toolbarRef.isConnected || (toolbarLayout() === "overflow") !== (next === "overflow")) return
      if (document.activeElement !== document.body && document.activeElement !== focused) return
      if (next === "overflow") {
        if (!overflowTrigger?.isConnected) return
        foldedOrigin = origin
        overflowTrigger.addEventListener("blur", () => { foldedOrigin = undefined }, { once: true })
        overflowTrigger.focus({ preventScroll: true })
        return
      }
      const selector = origin ? `button[data-ui="${CSS.escape(origin)}"]` : "button:not(:disabled)"
      toolbarRef.querySelector<HTMLButtonElement>(`.composer-toolbar-options ${selector}`)?.focus({ preventScroll: true })
    })
  })
  onMount(() => {
    const observer = new ResizeObserver(measureToolbar)
    observer.observe(toolbarRef)
    const mutationObserver = new MutationObserver(() => {
      window.requestAnimationFrame(measureToolbar)
    })
    mutationObserver.observe(toolbarRef, { childList: true, subtree: true, characterData: true })
    measureToolbar()
    onCleanup(() => {
      observer.disconnect()
      mutationObserver.disconnect()
    })
  })
  createEffect(() => {
    settingsStore.zoom
    measureToolbar()
  })

  const [textareaResizeHeight, setTextareaResizeHeight] = createSignal<number | null>(null)
  let resizeSession: { pointerID: number; startY: number; startHeight: number } | undefined

  // ── Auto-grow textarea ──
  // Content-driven height (capped, then scroll) is owned by the shared
  // <AutoGrowTextarea> primitive. The drag handle below still sets
  // `--chat-textarea-height` as a min-height floor on the wrap, so manual
  // resize remains a hard floor while the primitive handles content height.

  onMount(() => {
    // Park the caret at the start of the input. Click-focus uses the click
    // position, so this only matters for keyboard-driven focus.
    if (elements.textareaRef?.isConnected) elements.textareaRef.setSelectionRange(0, 0)
  })

  // ── Composer resize ──

  function textareaResizeBounds() {
    const base = composerTextareaResizeBounds(currentUIScale())
    const form = elements.formRef
    const textarea = elements.textareaRef
    if (!form || !textarea) return base
    const formRect = form.getBoundingClientRect()
    const textareaRect = textarea.getBoundingClientRect()
    const chromeHeight = Math.max(0, Math.round(formRect.height - textareaRect.height))
    const maxFittingWindow = Math.max(base.min, Math.floor(window.innerHeight * 0.52) - chromeHeight)
    return {
      ...base,
      max: Math.max(base.min, Math.min(base.max, maxFittingWindow)),
    }
  }

  function currentTextareaResizeHeight(): number {
    const bounds = textareaResizeBounds()
    const height = textareaResizeHeight()
    return clampComposerTextareaHeight(height ?? bounds.min, bounds)
  }

  function applyTextareaResizeHeight(height: number) {
    if (!elements.formRef) return
    const nextHeight = clampComposerTextareaHeight(height, textareaResizeBounds())
    setTextareaResizeHeight(nextHeight)
    elements.formRef.style.setProperty("--chat-textarea-height", `${nextHeight}px`)
  }

  function handleResizePointerDown(e: PointerEvent) {
    if (e.button !== 0 || !elements.textareaRef) return
    const handle = e.currentTarget as HTMLElement
    resizeSession = {
      pointerID: e.pointerId,
      startY: e.clientY,
      startHeight: elements.textareaRef.getBoundingClientRect().height,
    }
    handle.setPointerCapture(e.pointerId)
    e.preventDefault()
  }

  function handleResizePointerMove(e: PointerEvent) {
    if (!resizeSession || resizeSession.pointerID !== e.pointerId || !elements.formRef) return
    applyTextareaResizeHeight(resizeSession.startHeight + resizeSession.startY - e.clientY)
  }

  function handleResizePointerEnd(e: PointerEvent) {
    if (!resizeSession || resizeSession.pointerID !== e.pointerId) return
    const handle = e.currentTarget as HTMLElement
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId)
    resizeSession = undefined
  }

  function handleResizeKeyDown(e: KeyboardEvent) {
    const nextHeight = nextComposerTextareaKeyboardHeight(currentTextareaResizeHeight(), e.key, textareaResizeBounds())
    if (nextHeight === undefined) return
    e.preventDefault()
    applyTextareaResizeHeight(nextHeight)
  }

  // ── Send/Stop button rendering (mirrors renderChatComposer SVG logic) ──

  const launchModeOptions = createMemo<ComposerLaunchModeOption[]>(() => [
    {
      value: "work",
      label: t("chat.composer_mode_work"),
      description: t("chat.composer_mode_work_description"),
      icon: "work",
    },
    {
      value: "code",
      label: t("chat.composer_mode_code"),
      description: t("chat.composer_mode_code_description"),
      icon: "terminal",
    },
    {
      value: "mission",
      label: t("chat.composer_target_mission"),
      description: t("chat.composer_target_mission_description"),
      icon: "mission",
    },
  ])
  const selectedLaunchMode = createMemo<ComposerLaunchMode>(() =>
    props.composerIntent.conversationTarget === "mission"
      ? "mission"
      : props.composerIntent.productPillar === "work"
        ? "work"
        : "code",
  )
  const activeLaunchModeOption = createMemo<ComposerLaunchModeOption>(
    () => launchModeOptions().find((option) => option.value === selectedLaunchMode()) ?? launchModeOptions()[0]!,
  )

  function selectLaunchMode(mode: ComposerLaunchMode): void {
    if (!composerEnabled() || busy()) return
    const next: ComposerIntent =
      mode === "mission"
        ? { productPillar: props.composerIntent.productPillar, conversationTarget: "mission" }
        : { productPillar: mode, conversationTarget: "chat" }
    if (
      next.productPillar === props.composerIntent.productPillar &&
      next.conversationTarget === props.composerIntent.conversationTarget
    ) {
      return
    }
    props.onComposerIntentChange(next)
  }

  function pickLaunchMode(value: string): void {
    if (value !== "work" && value !== "code" && value !== "mission") return
    selectLaunchMode(value)
  }

  const toolbarContextLabel = () => {
    if (!props.conversationActive) return undefined
    const context = composerContext()
    if (!context) return undefined
    if (context.kind === "mission") return t("chat.composer_target_mission")
    if (context.kind === "task") return t("work_ledger.kind.task")
    return t(context.productPillar === "work" ? "chat.composer_mode_work" : "chat.composer_mode_code")
  }

  return {
    composer: {
      busy, parkedEditPending, busyQueueModeActive, composerEnabled, toolbarLayout, overflowOpen, setOverflowOpen,
      launchModes, references, permissions, models, reasoning, text, attachments, attachmentDisplayLabel, attachmentParts,
      dragover, setFocused, setCaretPosition, setHighlightedMentionKey, submissionError, setSubmissionError,
      uploadingCount, attachmentCounts, savingRunControl, parallelismFailure, runControlState, mentionCatalog,
      activeSquadMentionQuery, squadMentionLoading, activeMentionOptions, mentionMenuOpen, selectedMentionOption,
      slashMenuOpen, activeSlashQuery, activeSlashOptions, selectedSlashOption, slashCatalogLoading, slashCatalogError,
      setHighlightedSlashKey,
      mentionPresentation, hasMentionPresentation, setComposing, prediction,
    },
    attachments: {
      setUnattended, setParallelism, showLargeRequestWarning, stopping, syncMentionPresentationScroll,
      writeDraftText, resetMentionInteraction, resetSlashInteraction, retrySlashCommands,
      updateCaretFromTextarea, selectMentionOption, selectSlashOption, removeAttachment,
      pickerTarget, addFiles, addFolder,
    },
    submission: {
      submitErrorMessage, handleSubmit, handleKeyDown, handleDragOver, handleDragLeave, handleDrop, handlePaste,
      textareaResizeBounds, currentTextareaResizeHeight, handleResizePointerDown, handleResizePointerMove,
      handleResizePointerEnd, handleResizeKeyDown, primaryAction, stopMode, stopLabel, stopDescription, sendDisabled,
      sendTitle, sendAriaLabel, sendLabel, launchModeOptions, selectedLaunchMode, activeLaunchModeOption,
      pickLaunchMode, toolbarContextLabel, uninstalledSquadIDs, removeUninstalledSquads,
    },
    refs: {
      get textareaRef() { return elements.textareaRef },
      set textareaRef(value: typeof elements.textareaRef) { elements.textareaRef = value },
      get mentionPresentationRef() { return elements.mentionPresentationRef },
      set mentionPresentationRef(value: typeof elements.mentionPresentationRef) { elements.mentionPresentationRef = value },
      get formRef() { return elements.formRef },
      set formRef(value: typeof elements.formRef) { elements.formRef = value },
      get toolbarRef() { return toolbarRef },
      set toolbarRef(value: typeof toolbarRef) { toolbarRef = value },
      get overflowTrigger() { return overflowTrigger },
      set overflowTrigger(value: typeof overflowTrigger) { overflowTrigger = value },
      get overflowContent() { return overflowContent },
      set overflowContent(value: typeof overflowContent) { overflowContent = value },
    }
  }
}

export type ChatComposerController = ReturnType<typeof createChatComposerController>
