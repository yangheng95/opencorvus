import { allowsMotion } from "../../utils/motion"
import { createMemo, onMount, onCleanup, createSignal, createEffect, on, untrack } from "solid-js"
import { cardTreeStore, publishedCardTreeVersion } from "../../store/card-tree"
import { boardStore, activeTaskID, type BoardSource } from "../../store/board"
import { settingsStore } from "../../store/settings"
import { appStore } from "../../store/app"
import { conversationSessionStore } from "../../store/conversation-session"
import { localeTag, t } from "../../utils/i18n"
import { renderedConversationCardTargetForMessage } from "../../services/tree-writer"
import { setupAutoScroll, transcriptReadingOffset, type AutoScrollController } from "../../utils/dom-utils"
import { observeScrollableContentBelow, type ScrollOverflowObserver } from "../../utils/scroll-overflow"
import { suppressMessageNativeTooltips } from "../../utils/message-native-tooltip"
import {
  captureConversationReadingAnchor,
  conversationReadingAnchorOwner,
  resolveConversationReadingTop,
} from "../../utils/conversation-reading-anchor"
import {
  canLoadOlderConversationHistory,
  loadOlderConversationHistory,
  selectedConversationHasVisibleItems,
  ownsConversationHistory,
} from "../../services/conversation"
import { requestConversationCardScroll, type ConversationCardScrollRequest } from "../../services/conversation-scroll"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import {
  mainReadingPosition,
  setMainReadingPosition,
  registerMainReadingCapture,
  type MainConversationReadingPosition,
} from "../../store/conversation-ui"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { AppLog } from "../../utils/log"
import { showAppDialog } from "../../services/app-dialog"
import {
  projectDirectoryHints,
  projectDirectoryKey,
  projectDisplayName,
  projectLedgerDisplayName,
} from "../../utils/project-directory"
import { retrySelectedTaskSelection } from "../../services/task"
import {
  workLedgerProject,
  workLedgerProjects,
  workLedgerSessionExecution,
  workLedgerTaskExecution,
} from "../../services/work-ledger"
import {
  createWelcomeSuggestionsController,
  type WelcomeSuggestionItem,
  type WelcomeSuggestionLaunchMode,
} from "../../services/welcome-suggestions"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"
import {
  type ConversationProps,
  type ConversationController,
  CARD_SCROLL_TARGET_MAX_FRAMES,
  clipText,
  compactPath,
  firstVisibleConversationAnchor,
  waitForAnimationFrame,
  renderErrorMessage,
  rankStarterSuggestions,
  starterSuggestions,
} from "./model"

async function restoreConversationAnchor(
  container: HTMLElement,
  anchor: { id: string; top: number },
  current: () => boolean,
) {
  // Virtua shifts estimates on prepend. The measured row boxes arrive
  // afterwards, sometimes over several frames. Only correct residual drift.
  let stable = 0
  const selector = `.conversation-virtual-item > [data-card-id="${CSS.escape(anchor.id)}"]`
  for (let frame = 0; frame < CARD_SCROLL_TARGET_MAX_FRAMES; frame++) {
    await waitForAnimationFrame()
    if (!current()) return
    const node = container.querySelector<HTMLElement>(selector)
    if (!node) return
    const delta = node.getBoundingClientRect().top - container.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) <= 1) {
      if (++stable >= 3) return
    } else {
      stable = 0
      container.scrollTop += delta
    }
  }
}

export function createConversationController(props: ConversationProps): ConversationController {
  const el = props.container
  let scrollController: AutoScrollController | undefined
  let overflowObserver: ScrollOverflowObserver | undefined
  let reader: {
    key: string
    source: BoardSource
    authority: ApiAuthority
    pending?: MainConversationReadingPosition & { alignBottom?: boolean }
    restoring: boolean
  } | undefined
  let mounted = false
  let historyLoadInFlight = false
  let historyIntentUntil = 0
  let touchStartY: number | null = null

  const hasItems = selectedConversationHasVisibleItems

  const [tracking, setTracking] = createSignal(true)
  const [hasOverflowBelow, setHasOverflowBelow] = createSignal(false)
  const readingKey = () => {
    const source = boardStore.selectedSource
    return source ? JSON.stringify([captureApiAuthority().revision, source.kind, source.id]) : ""
  }
  const ownsReader = (owner: NonNullable<typeof reader>) => reader === owner &&
    isApiAuthorityCurrent(owner.authority) && readingKey() === owner.key
  const rememberReadingPosition = (currentLayout = false) => {
    const owner = reader
    if (!owner || !ownsReader(owner) || owner.pending || !scrollController?.canCaptureReading() || boardStore.taskSwitching ||
      !ownsConversationHistory(owner.source, owner.authority) || !hasItems() || !el.isConnected ||
      el.clientHeight <= 0 || el.clientWidth <= 0 || el.closest("[inert], [hidden]")) return
    const position = scrollController.readingPosition()
    const remembered = mainReadingPosition(owner.key)
    // Layout-induced scroll/clamp events must not replace the pre-resize reader.
    // Explicit reading input and settled restoration can adopt the new layout.
    if (!currentLayout && remembered && !remembered.following && remembered.viewportWidth !== el.clientWidth && !scrollController.hasScrollInput()) return
    const anchor = position.following ? undefined : captureConversationReadingAnchor(el, remembered?.anchor)
    setMainReadingPosition(owner.key, { ...position, viewportWidth: el.clientWidth, anchor })
  }
  const changeTracking = (following: boolean, explicit = true) => {
    if (explicit && reader?.pending) {
      reader.pending = undefined
      reader.restoring = false
      setHistoryAnchorPinID(null)
    }
    setTracking(following)
    rememberReadingPosition(true)
  }
  const createReaderController = (
    position: MainConversationReadingPosition | undefined,
    restoration?: { resolveTop?: () => number | null; onRestoreSettled: (restored: boolean) => void },
  ) => {
    scrollController?.cleanup()
    setTracking(position?.following ?? true)
    const layoutRoot = el.parentElement
    if (!layoutRoot) throw new Error("Main conversation layout owner is missing")
    scrollController = setupAutoScroll(el, {
      initialPosition: position && !position.following ? { kind: "position", top: position.top, layoutRoot, ...restoration } : { kind: "bottom" },
      isTracking: () => tracking() && !missionContextReadingKey(),
      onUserScrollUp: () => changeTracking(false),
      onFollowRequested: () => changeTracking(true),
      onPositionRestored: () => rememberReadingPosition(true),
    })
  }
  const bindReader = () => {
    if (!mounted) return
    setHistoryAnchorPinID(null)
    const source = boardStore.selectedSource
    const key = readingKey()
    const position = key ? untrack(() => mainReadingPosition(key)) : undefined
    reader = source ? { key, source, authority: captureApiAuthority(), pending: position && !position.following ? position : undefined, restoring: false } : undefined
    historyIntentUntil = 0
    createReaderController(position && !position.following ? { ...position, top: position.anchor ? 0 : position.top } : position)
    resumeReadingOnFrame.schedule()
  }
  const resumeReading = async () => {
    const owner = reader
    const position = owner?.pending
    if (!owner || !position || owner.restoring || !ownsReader(owner) || boardStore.taskSwitching ||
      !ownsConversationHistory(owner.source, owner.authority)) return
    owner.restoring = true
    let handedToController = false
    const onRestoreSettled = (restored: boolean) => {
      if (!ownsReader(owner) || owner.pending !== position) return
      owner.pending = undefined
      owner.restoring = false
      setHistoryAnchorPinID(null)
      if (restored) rememberReadingPosition(true)
    }
    try {
      const anchor = position.anchor
      if (position.alignBottom) {
        createReaderController(position, { resolveTop: () => el.scrollHeight, onRestoreSettled })
      } else if (anchor) {
        const targetCard = () => renderedConversationCardTargetForMessage(anchor.messageID)?.renderedCardID
        while (ownsReader(owner) && owner.pending === position && !targetCard() && canLoadOlderConversationHistory(owner.source)) {
          if (!await loadOlderConversationHistory(owner.source, owner.authority)) break
        }
        if (!ownsReader(owner) || owner.pending !== position) return
        const cardID = targetCard()
        if (!cardID) throw new Error(`Main reading message ${anchor.messageID} is outside current conversation history`)
        if (conversationReadingAnchorOwner(el, anchor)) setHistoryAnchorPinID(cardID)
        else if (!await requestConversationCardScroll({ cardID, block: "start", readingRestore: true }))
          throw new Error(`Main reading card ${cardID} could not be mounted`)
        if (!ownsReader(owner) || owner.pending !== position) return
        let element = conversationReadingAnchorOwner(el, anchor)
        for (let frame = 0; (!element || element.getBoundingClientRect().height <= 0) && frame < CARD_SCROLL_TARGET_MAX_FRAMES; frame++) {
          await waitForAnimationFrame()
          if (!ownsReader(owner) || owner.pending !== position) return
          element = conversationReadingAnchorOwner(el, anchor)
        }
        if (!element) throw new Error(`Main reading message ${anchor.messageID} has no visible ${anchor.kind} anchor`)
        createReaderController(position, {
          resolveTop: () => {
            if (!ownsReader(owner) || owner.pending !== position) return null
            return resolveConversationReadingTop(el, anchor)
          },
          onRestoreSettled,
        })
      } else createReaderController(position, { onRestoreSettled })
      handedToController = true
      scrollController?.contentChanged()
    } finally {
      if (!handedToController) {
        owner.restoring = false
        if (ownsReader(owner)) setHistoryAnchorPinID(null)
      }
    }
  }
  const resumeReadingOnFrame = createAnimationFrameScheduler(() => {
    const owner = reader
    const position = owner?.pending
    void resumeReading().catch(error => {
      if (!owner || !ownsReader(owner) || owner.pending !== position ||
        (error instanceof DOMException && error.name === "AbortError")) return
      AppLog.error("conversation", t("stream.position_main"), {
        diagnosticID: `conversation-reading:${owner.key}`,
        diagnosticTitle: t("stream.position"),
        diagnosticMessage: t("stream.location"),
        diagnosticDetails: renderErrorMessage(error),
        source: owner.source,
      })
    })
  })
  const measuredContentChanged = () => {
    const owner = reader
    if (owner && ownsReader(owner) && !owner.pending && !tracking() && scrollController?.canCaptureReading() && !scrollController.hasScrollInput() && el.clientWidth > 0) {
      const position = mainReadingPosition(owner.key)
      if (position && !position.following && position.viewportWidth !== el.clientWidth) {
        // Align a paused live edge once on reflow, without enabling follow
        // or applying that alignment to a later navigation back to this chat.
        owner.pending = { ...position, alignBottom: position.atBottom }
        owner.restoring = false
        resumeReadingOnFrame.schedule()
      }
    }
    scrollController?.contentChanged()
    overflowObserver?.measure()
  }
  const [pinnedCard, setPinnedCard] = createSignal<{ cardID: string; request?: ConversationCardScrollRequest } | null>(null)
  const historyAnchorPinID = () => pinnedCard()?.cardID ?? null
  const setHistoryAnchorPinID = (cardID: string | null) => setPinnedCard(cardID ? { cardID } : null)
  const beginCardNavigation = (request: ConversationCardScrollRequest) => {
    changeTracking(false, !request.readingRestore)
    setPinnedCard({ cardID: request.cardID, request })
    const owner = reader
    return {
      finish: () => {
        if (!request.readingRestore && pinnedCard()?.request === request) setPinnedCard(null)
      },
      settle: async (target: () => HTMLElement | null) => {
        if (!owner || !ownsReader(owner) || pinnedCard()?.request !== request) return false
        const element = target()
        if (!element?.isConnected) return false
        const offset = transcriptReadingOffset(el, element)
        let position: MainConversationReadingPosition | undefined
        const current = () => ownsReader(owner) && pinnedCard()?.request === request &&
          (!position || owner.pending === position)
        const resolveTop = () => {
          const element = target()
          return current() && element?.isConnected
            ? Math.max(0, el.scrollTop + element.getBoundingClientRect().top - el.getBoundingClientRect().top - offset)
            : null
        }
        const top = resolveTop()
        if (top === null) return false
        position = { top, following: false, viewportWidth: el.clientWidth }
        owner.pending = position
        owner.restoring = true
        return new Promise<boolean>((resolve) => {
          createReaderController(position, {
            resolveTop,
            onRestoreSettled: (restored) => {
              const accepted = current()
              if (ownsReader(owner) && owner.pending === position) {
                owner.pending = undefined
                owner.restoring = false
                if (restored && accepted) rememberReadingPosition(true)
              }
              resolve(restored && accepted && Boolean(target()?.isConnected))
            },
          })
          scrollController?.contentChanged()
        })
      },
    }
  }
  const [scrollButtonMount, setScrollButtonMount] = createSignal<HTMLElement | null>(null)
  const [homePromptMount, setHomePromptMount] = createSignal<HTMLElement | null>(null)
  const [homeAfterMount, setHomeAfterMount] = createSignal<HTMLElement | null>(null)
  const isSessionSource = () => boardStore.selectedSource?.kind === "session"
  const sessionBoard = () => (isSessionSource() && boardStore.board?.kind === "session" ? boardStore.board : null)
  const emptyMissionSource = createMemo(() => {
    const source = boardStore.selectedSource
    const board = boardStore.board
    if (
      source?.kind !== "session" ||
      source.sessionKind !== "mission" ||
      board?.kind !== "session" ||
      board.sessionID !== source.id ||
      boardStore.taskSwitching ||
      hasItems()
    )
      return null
    return source
  })
  const emptyMissionItem = createMemo(() => {
    const source = emptyMissionSource()
    const item = props.item()
    if (!source || item?.kind !== "mission" || item.sessionID !== source.id ||
      projectDirectoryKey(item.directory) !== projectDirectoryKey(source.directory || "")) return null
    return item
  })
  const missionContextReadingKey = createMemo(() => emptyMissionItem() ? readingKey() : "")
  const currentTaskID = () => (isSessionSource() ? "" : String(activeTaskID() || boardStore.board?.task?.id || ""))
  const taskContextItem = () => {
    if (isSessionSource()) return null
    const taskID = currentTaskID()
    const tasks = [...boardStore.tasks, ...boardStore.pendingTasks]
    if (taskID) {
      return tasks.find((item) => item.task.id === taskID) || null
    }
    return null
  }
  const taskContextID = () => {
    const item = taskContextItem()
    return currentTaskID() || String(item?.task?.id || "")
  }
  const selectedTaskItem = () => {
    const taskID = currentTaskID()
    if (!taskID) return null
    return (
      boardStore.tasks.find((item) => item.task.id === taskID) ||
      boardStore.pendingTasks.find((item) => item.task.id === taskID) ||
      null
    )
  }
  const selectedBoardTask = () => boardStore.board?.task ?? null
  const selectedTaskTitle = () => {
    if (isSessionSource()) {
      const sessionID = String(boardStore.selectedSource?.id || "")
      const ledgerSession = sessionID ? workLedgerSessionExecution(sessionID) : null
      return clipText(sessionBoard()?.title || ledgerSession?.title || sessionID)
    }
    const item = selectedTaskItem() || taskContextItem()
    const ledgerTask = currentTaskID() ? workLedgerTaskExecution(currentTaskID()) : null
    return clipText(
      item?.task?.title || selectedBoardTask()?.title || ledgerTask?.title || currentTaskID(),
    )
  }
  const selectedTaskStatus = () => {
    if (isSessionSource()) return String(sessionBoard()?.status || "")
    const item = selectedTaskItem() || taskContextItem()
    if (item && "requestID" in item) return "running"
    return String(item?.task?.status || selectedBoardTask()?.status || "")
  }
  const selectedTaskPresentationStatus = () => selectedTaskStatus().trim() || "idle"
  const selectedTaskDirectoryText = () => {
    if (isSessionSource()) return compactPath(sessionBoard()?.directory || "")
    const item = selectedTaskItem() || taskContextItem()
    return compactPath(item?.task?.directory || selectedBoardTask()?.directory || "")
  }
  const selectedTaskLoadError = () => {
    const failure = boardStore.taskSelectionError
    return failure?.taskID === currentTaskID() ? failure : null
  }
  const homeContentActive = () => props.homeActive && !taskContextID() && !selectedTaskLoadError() && !hasItems()
  const retryTaskLoad = () => {
    void retrySelectedTaskSelection().catch(() => undefined)
  }
  const selectedSessionDirectory = () => {
    if (!isSessionSource()) return ""
    const sessionID = String(boardStore.selectedSource?.id || "")
    const session = conversationSessionStore.sessions.find((item) => item.id === sessionID)
    return String(sessionBoard()?.directory || session?.directory || "").trim()
  }
  const homeProjectDirectory = () => selectedSessionDirectory() || settingsStore.directory.trim()
  const homeProjectName = (directory: string, customName?: string) => {
    const label = { directory, customName, unknownName: directory, implicitProjectName: t("work_ledger.implicit_project_row") }
    return customName?.trim() ? projectDisplayName(label) : projectLedgerDisplayName(label)
  }
  const homeProjectLabel = createMemo(() => {
    if (!homeContentActive()) return ""
    const directory = homeProjectDirectory()
    const project = workLedgerProject(directory)
    const name = homeProjectName(directory, project?.title)
    if (!project) return name
    const projects = workLedgerProjects().map((row) => ({
      directory: row.directory,
      name: homeProjectName(row.directory, row.title),
    }))
    const hint = projectDirectoryHints(projects).get(project.directory)
    return hint ? t("chat.home_project_with_context", { name, hint }) : name
  })
  const currentLaunchMode = createMemo<WelcomeSuggestionLaunchMode>(() =>
    props.launcherIntent.conversationTarget === "mission"
      ? "mission"
      : props.launcherIntent.productPillar === "code"
        ? "code"
        : "work",
  )

  const fallbackHomeSuggestions = createMemo(() => starterSuggestions(currentLaunchMode()))

  const suggestionOwner = createMemo(() => ({
    authority: captureApiAuthority(), selectionEpoch: boardStore.selectEpoch,
    directory: homeProjectDirectory(), locale: localeTag(), launchMode: currentLaunchMode(),
    active: homeContentActive() && appStore.connected,
  }))
  const [suggestionsPointerInside, setSuggestionsPointerInside] = createSignal(false)
  let suggestionsBarEl: HTMLDivElement | undefined

  const canHotSwapSuggestions = () => {
    if (suggestionsPointerInside()) return false
    if (suggestionsBarEl && document.activeElement && suggestionsBarEl.contains(document.activeElement)) return false
    const textarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (textarea && textarea.value.trim().length > 0) return false
    return true
  }

  const suggestionController = createWelcomeSuggestionsController(suggestionOwner, canHotSwapSuggestions)
  const { suggestions, flushDeferredSuggestions } = suggestionController
  const welcomeSuggestionsPayload = () => suggestions()?.accepted
  const refreshingSuggestions = () => suggestions()?.loading
  const handleManualRefreshSuggestions = () => suggestionController.load(true)
  createEffect(on(suggestionOwner, () => {
    void suggestionController.load()
    onCleanup(suggestionController.retire)
  }))

  const homeSuggestions = createMemo<WelcomeSuggestionItem[]>(() => {
    const payload = welcomeSuggestionsPayload()
    if (!payload || payload.items.length === 0) return fallbackHomeSuggestions()
    return payload.source === "starter" ? rankStarterSuggestions(payload.items, currentLaunchMode()) : payload.items
  })

  const homeSuggestionScope = suggestionOwner
  const [homeSuggestionFailure, setHomeSuggestionFailure] = createSignal<{ error: unknown } | null>(null)
  createEffect(on(homeSuggestionScope, () => setHomeSuggestionFailure(null)))
  const fillHomeSuggestionPrompt = async (item: WelcomeSuggestionItem) => {
    const value = item.prompt
    const textarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (!textarea) return
    const draft = textarea.value
    const authority = captureApiAuthority()
    const scope = homeSuggestionScope()
    const ownsHome = () =>
      textarea.isConnected &&
      homeContentActive() &&
      isApiAuthorityCurrent(authority) &&
      homeSuggestionScope() === scope &&
      document.querySelector("#solidChatComposer textarea") === textarea
    const current = () => ownsHome() && textarea.value === draft
    setHomeSuggestionFailure(null)
    if (draft.trim()) {
      try {
        const result = await showAppDialog({
          title: t("chat.home_suggestion.replace_title"),
          message: t("chat.home_suggestion.replace_message", { example: value }),
          okLabel: t("chat.home_suggestion.replace_confirm"),
          cancelLabel: t("chat.home_suggestion.keep_draft"),
          cancel: true,
          openingGuard: current,
          returnFocusTarget: () => ownsHome() ? textarea : null,
        })
        if (!result.confirmed) return
      } catch (error) {
        if (current()) setHomeSuggestionFailure({ error })
        return
      }
    }
    if (!current()) return
    if (!draft.trim() && item.launchMode && item.launchMode !== currentLaunchMode() && props.onComposerIntentChange) {
      const nextIntent: ComposerIntent =
        item.launchMode === "mission"
          ? { productPillar: props.launcherIntent.productPillar, conversationTarget: "mission" }
          : { productPillar: item.launchMode, conversationTarget: "chat" }
      await props.onComposerIntentChange(nextIntent)
      const next = suggestionOwner()
      if (!next.active || !isApiAuthorityCurrent(authority) || next.selectionEpoch !== scope.selectionEpoch ||
          next.directory !== scope.directory || next.locale !== scope.locale || next.launchMode !== item.launchMode) return
    }
    const activeTextarea = document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
    if (!activeTextarea) return
    activeTextarea.value = value
    activeTextarea.dispatchEvent(new Event("input", { bubbles: true }))
    activeTextarea.focus()
  }

  onMount(() => {
    const mount = el.parentElement
    if (!mount) throw new Error("Conversation requires chatScroll to be mounted inside conversation-scroll-shell")
    const promptMount = document.getElementById("solidChatHomePromptMount")
    const afterMount = document.getElementById("solidChatHomeAfterMount")
    const composerMount = document.getElementById("solidChatComposer")
    if (!promptMount || !afterMount || !composerMount) throw new Error("Conversation composition mounts are missing")
    const syncComposerClearance = () => {
      if (el.clientHeight <= 0) return
      el.style.setProperty("--conversation-composer-block-size", `${composerMount.getBoundingClientRect().height}px`)
      scrollController?.contentChanged()
    }
    const composerClearanceOnFrame = createAnimationFrameScheduler(syncComposerClearance)
    setScrollButtonMount(composerMount)
    setHomePromptMount(promptMount)
    setHomeAfterMount(afterMount)
    mounted = true
    bindReader()
    const stopReadingCapture = registerMainReadingCapture(rememberReadingPosition)
    const stopNativeTooltips = suppressMessageNativeTooltips(el)
    syncComposerClearance()
    const composerObserver = new ResizeObserver(composerClearanceOnFrame.schedule)
    composerObserver.observe(composerMount)
    // Conversation is rendered directly into an existing `.chat-scroll`
    // host owned by main.tsx. The host remains the
    // single scroll container while `virtua` owns only the virtualized
    // content window inside it.
    const markHistoryIntent = () => {
      historyIntentUntil = Date.now() + 700
    }
    const hasHistoryIntent = () => Date.now() <= historyIntentUntil
    const onHistoryWheel = (event: WheelEvent) => {
      if (!scrollController?.canCaptureReading()) return
      if (event.deltaY < 0) markHistoryIntent()
    }
    const keyboardLineStep = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight)
      return Number.isFinite(lineHeight) ? lineHeight * 3 : el.clientHeight * 0.1
    }
    const keyboardScrollActions: Record<string, () => void> = {
      ArrowUp: () => el.scrollBy({ top: -keyboardLineStep(), behavior: allowsMotion() ? "smooth" : "instant" }),
      ArrowDown: () => el.scrollBy({ top: keyboardLineStep(), behavior: allowsMotion() ? "smooth" : "instant" }),
      PageUp: () => el.scrollBy({ top: -el.clientHeight * 0.9, behavior: allowsMotion() ? "smooth" : "instant" }),
      PageDown: () => el.scrollBy({ top: el.clientHeight * 0.9, behavior: allowsMotion() ? "smooth" : "instant" }),
      Home: () => el.scrollTo({ top: 0, behavior: allowsMotion() ? "smooth" : "instant" }),
      End: () => el.scrollTo({ top: el.scrollHeight, behavior: allowsMotion() ? "smooth" : "instant" }),
    }
    const onHistoryKeyDown = (event: KeyboardEvent) => {
      if (!scrollController?.canCaptureReading()) return
      if (event.target !== el || event.defaultPrevented) return
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const scroll = keyboardScrollActions[event.key]
      if (!scroll) return
      event.preventDefault()
      if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") markHistoryIntent()
      scroll()
    }
    const onHistoryTouchStart = (event: TouchEvent) => {
      if (!scrollController?.canCaptureReading()) return
      touchStartY = event.touches[0]?.clientY ?? null
    }
    const onHistoryTouchMove = (event: TouchEvent) => {
      if (!scrollController?.canCaptureReading()) return
      const y = event.touches[0]?.clientY ?? null
      if (touchStartY !== null && y !== null && y > touchStartY + 8) {
        markHistoryIntent()
      }
    }
    const captureOnFrame = createAnimationFrameScheduler(() => {
      if (!tracking()) rememberReadingPosition()
    })
    const onHistoryScroll = () => {
      if (!scrollController?.canCaptureReading()) return
      if (!tracking()) captureOnFrame.schedule()
      if (reader?.pending) return
      if (historyLoadInFlight || el.scrollTop > 96 || !hasHistoryIntent()) return
      const source = boardStore.selectedSource
      if (!canLoadOlderConversationHistory(source)) return
      historyIntentUntil = 0
      historyLoadInFlight = true
      const owner = reader
      let anchor: ReturnType<typeof firstVisibleConversationAnchor> = null
      let inputRevision: number | undefined
      const controller = scrollController
      void loadOlderConversationHistory(source, owner?.authority, {
        kind: "scroll",
        beforeCommit() {
          if (reader !== owner || !mounted || pinnedCard() || scrollController !== controller) return
          inputRevision = controller.readingRevision()
          anchor = firstVisibleConversationAnchor(el)
          if (anchor) setHistoryAnchorPinID(anchor.id)
        },
      })
        .then((loaded) => {
          if (!loaded || !anchor) return
          const id = anchor.id
          return restoreConversationAnchor(el, anchor, () =>
            mounted && reader === owner && controller === scrollController && controller.readingRevision() === inputRevision &&
            pinnedCard()?.cardID === id && !pinnedCard()?.request && !tracking(),
          )
        })
        .catch((error) => {
          if (error instanceof DOMException && error.name === "AbortError") return
          // loadOlderConversationHistory owns visible AppLog diagnostics.
        })
        .finally(() => {
          if (anchor && reader === owner && pinnedCard()?.cardID === anchor.id && !pinnedCard()?.request)
            setHistoryAnchorPinID(null)
          historyLoadInFlight = false
        })
    }
    el.addEventListener("wheel", onHistoryWheel, { passive: true })
    el.addEventListener("keydown", onHistoryKeyDown)
    el.addEventListener("touchstart", onHistoryTouchStart, { passive: true })
    el.addEventListener("touchmove", onHistoryTouchMove, { passive: true })
    el.addEventListener("scroll", onHistoryScroll, { passive: true })
    overflowObserver = observeScrollableContentBelow(el, setHasOverflowBelow)
    onCleanup(() => {
      overflowObserver?.dispose()
      overflowObserver = undefined
      el.removeEventListener("wheel", onHistoryWheel)
      el.removeEventListener("keydown", onHistoryKeyDown)
      el.removeEventListener("touchstart", onHistoryTouchStart)
      el.removeEventListener("touchmove", onHistoryTouchMove)
      el.removeEventListener("scroll", onHistoryScroll)
      captureOnFrame.cancel()
      composerObserver.disconnect()
      composerClearanceOnFrame.cancel()
      el.style.removeProperty("--conversation-composer-block-size")
      rememberReadingPosition()
      mounted = false
      stopReadingCapture()
      stopNativeTooltips()
      resumeReadingOnFrame.cancel()
      reader = undefined
      scrollController?.cleanup()
      scrollController = undefined
    })
  })

  createEffect(on(readingKey, bindReader, { defer: true }))
  createEffect(on(missionContextReadingKey, (key, previous) => {
    if (key) el.scrollTop = 0
    if (key || previous) scrollController?.contentChanged()
  }))

  createEffect(
    on(
      () => cardTreeStore.treeEpoch,
      () => {
        // Every replacement remounts Virtua, which can clamp the old scrollport.
        // Restore the saved reader against the new message/source geometry even
        // when the replacement explicitly preserves the current conversation.
        bindReader()
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      publishedCardTreeVersion,
      () => {
        scrollController?.contentChanged()
        resumeReadingOnFrame.schedule()
      },
      { defer: true },
    ),
  )

  const scrollToBottom = () => {
    changeTracking(true)
    scrollController?.scrollToBottom()
    rememberReadingPosition()
    overflowObserver?.measure()
  }

  createEffect(on(() => props.acceptedSubmissionRevision, scrollToBottom, { defer: true }))

  return {
    el, hasItems, tracking, hasOverflowBelow, measuredContentChanged,
    artifactContentChanged: () => {
      scrollController?.contentChanged()
      overflowObserver?.measure()
    }, historyAnchorPinID, beginCardNavigation,
    scrollButtonMount, scrollToBottom, emptyMissionItem, taskContextID, selectedTaskTitle, selectedTaskStatus,
    selectedTaskPresentationStatus, selectedTaskDirectoryText, selectedTaskLoadError, retryTaskLoad,
    homeContentActive, homeProjectDirectory, homeProjectLabel, homePromptMount, homeAfterMount,
    setSuggestionsBar: (element) => { suggestionsBarEl = element }, setSuggestionsPointerInside,
    flushDeferredSuggestions, suggestionLoadFailure: () => suggestions()?.failure, homeSuggestionFailure,
    welcomeSuggestionsPayload, homeSuggestions, refreshingSuggestions, handleManualRefreshSuggestions,
    fillHomeSuggestionPrompt,
  }
}
