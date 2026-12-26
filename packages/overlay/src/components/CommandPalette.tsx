// ── CommandPalette ──
//
// Cmd+K / Ctrl+K modal that exposes the operator's most-used actions
// (task switching, settings navigation, theme/locale, logs) in a single
// searchable surface. Mounted once at app boot; visibility driven
// by an internal signal flipped by the global keyboard hotkey.
//
// Command sources:
//   * Recent items or paginated search (work ledger → project/session/task selection)
//   * Settings sections (CONFIG_SECTIONS -> openConfigDialog)
//   * Theme switcher (settingsStore.theme + applyTheme)
//   * Locale switcher
//   * New chat and the current page's continuous goal
//   * The selected Project's existing file workspace
//
// Search uses the existing Work Ledger query and cursor. Local commands use
// case-insensitive terms across their metadata. The shared Combobox owns active descendant,
// listbox option semantics, and keyboard navigation.

import { batch, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { unicodeCaseInsensitiveIncludes } from "@opencorvus-ai/util/unicode-search"
import { applyLocalePreference } from "../services/locale-preference"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { isPlainEscapeKey } from "../utils/keyboard"
import { applyThemePreference } from "../services/theme-preference"
import { themeOptionsForCurrentHost } from "../services/theme-registry"
import { activeDirectory, browseDirectory, closeProject } from "../services/workspace"
import { matchesSearchTerms } from "../services/text-search"
import { conversationExperienceIcon, conversationExperienceLabel } from "../services/conversation-experience"
import {
  WORK_LEDGER_SEARCH_DELAY_MS,
  loadWorkLedger,
  normalizeWorkLedgerSearch,
  workLedgerConversationOrdinals,
  workLedgerConversationTitle,
  workLedgerProject,
  type WorkLedgerChatRow,
  type WorkLedgerCursor,
  type WorkLedgerMissionRow,
  type WorkLedgerProjectRow,
  type WorkLedgerRow,
  type WorkLedgerTaskRow,
} from "../services/work-ledger"
import { openConfigDialog } from "../services/config-dialog-control"
import { toggleRsiDock } from "../services/rsi-dock-control"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { CONFIG_SECTIONS, configSectionSearchText } from "../store/dialog"
import { rsiDockOpen } from "../store/rsi-dock"
import {
  rightDockClosedHistory,
  rightDockExpanded,
  rightDockOpen,
  toggleRightDockExpanded,
  toggleRightDockVisible,
  type RightDockPanel,
} from "../store/right-dock"
import { settingsStore } from "../store/settings"
import { localeOptions, t } from "../utils/i18n"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { useDisclosure } from "../solid/disclosure"
import { useHotkey } from "../solid/hotkey"
import { Dialog } from "./ui/Dialog"
import { ComboboxControl } from "./ui/ComboboxControl"
import { Icon, type IconName } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { projectLedgerDisplayName } from "../utils/project-directory"
import { presentCommandPaletteEntries } from "./command-palette-grouping"

interface Command {
  id: string
  kind?: WorkLedgerRow["kind"]
  label: string
  hint?: string
  currentPreference?: boolean
  pendingMissionRequest?: string
  shortcut?: string
  group: string
  groupStart?: boolean
  keywords?: string
  icon: IconName
  visibleWhenEmpty?: boolean
  runAfterClose?: boolean
  run: () => void | Promise<void>
}

const COMMAND_PALETTE_INPUT_ID = "commandPaletteInput"
const COMMAND_PALETTE_LISTBOX_ID = "commandPaletteListbox"
const RECENT_COMMAND_LIMIT = 9
const LEDGER_PAGE_SIZE = 12

type PaletteLedgerRow = WorkLedgerProjectRow | WorkLedgerChatRow | WorkLedgerTaskRow | WorkLedgerMissionRow
type LedgerReadMode = "initial" | "append" | "refresh"
type LedgerSearch = {
  query: string
  authority: ApiAuthority
  controller: AbortController
  refreshPending: boolean
  failedMode?: LedgerReadMode
}

function paletteLedgerRows(rows: readonly WorkLedgerRow[], query: string): PaletteLedgerRow[] {
  const entries: PaletteLedgerRow[] = []
  for (const row of rows) {
    if (row.kind === "project" && !query.trim()) continue
    // Mission results include descendants whose individual relevance is selected here.
    if (row.kind === "mission") {
      if (rowMatches(row, query)) entries.push(row)
      entries.push(...row.tasks.filter((task) => rowMatches(task, query)))
    } else {
      entries.push(row)
    }
  }
  return entries
}

function rowCommandIcon(row: PaletteLedgerRow): IconName {
  if (row.kind === "project") return "folder"
  if (row.kind === "mission") return "mission"
  if (row.kind === "task") return "workflow"
  return conversationExperienceIcon(row.experience)
}

function rowCommandHint(row: PaletteLedgerRow): string {
  if (row.kind === "project") return `${t("work_ledger.kind.project")} · ${row.directory}`
  const directory = projectLedgerDisplayName({
    directory: row.directory,
    customName: workLedgerProject(row.directory)?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project"),
  })
  const kind = row.kind === "chat" ? conversationExperienceLabel(row.experience) : t(`work_ledger.kind.${row.kind}`)
  return `${kind} · ${directory} · ${row.directory}`
}

function rowMatches(row: WorkLedgerMissionRow | WorkLedgerTaskRow, query: string): boolean {
  const term = query.trim()
  return [
    row.title,
    row.id,
    row.directory,
    row.kind,
    workLedgerProject(row.directory)?.title,
    row.kind === "mission" ? row.pendingPromptText : undefined,
  ].some((part) => unicodeCaseInsensitiveIncludes(part ?? "", term))
}

export function CommandPalette(props: {
  onNewChat: () => Promise<void>
  onForkCurrentChat?: (isolation: "shared" | "worktree") => Promise<void>
  canForkCurrentWorktree?: boolean
  onOpenGoal?: () => void
  goalReadOnly?: boolean
  onOpenFiles?: () => void
  onQuickOpenFile?: () => void
  onOpenSpace?: () => void
  onOpenRightDockPanel?: (panel: RightDockPanel) => void
  onOpenTerminal?: () => void
  onOpenSearch?: () => void
  onNewBrowserTab?: () => void
  onReopenClosedRightDockTab?: () => void
  onSelectProject: (directory: string) => Promise<void>
  onSelectMission: (row: WorkLedgerMissionRow) => Promise<void>
  onSelectTask: (taskID: string, directory: string) => Promise<void>
  onSelectChat: (sessionID: string, directory: string, experience: "chat" | "work") => Promise<void>
}) {
  const palette = useDisclosure()
  const [ledgerRows, setLedgerRows] = createSignal<PaletteLedgerRow[]>([])
  const [query, setQuery] = createSignal("")
  const [ledgerCursor, setLedgerCursor] = createSignal<WorkLedgerCursor | null>(null)
  const [ledgerLoading, setLedgerLoading] = createSignal(false)
  const [initialLedgerPending, setInitialLedgerPending] = createSignal(false)
  const [ledgerError, setLedgerError] = createSignal<string>()
  let disposed = false
  let inputRef: HTMLInputElement | undefined
  let ledgerActionButton: HTMLButtonElement | undefined
  let ledgerSearch: LedgerSearch | undefined
  // Element that had focus right before the palette opened — restored on
  // close so keyboard users land back where they triggered Cmd+K from
  // (textarea, button, etc.) instead of leaking to <body>.
  let priorFocus: HTMLElement | null = null
  let runAfterClose: (() => void) | undefined

  const commands = createMemo<Command[]>(() => {
    const cmds: Command[] = []

    const quickOpenFile = props.onQuickOpenFile
    if (quickOpenFile) {
      cmds.push({
        id: "workspace:quick-open",
        label: t("quick_open.title"),
        hint: t("quick_open.hint"),
        shortcut: "Ctrl+P",
        group: t("cmdk.group.commands"),
        keywords: "quick open file jump go to file switcher 快速打开 跳转 文件",
        icon: "file-code",
        runAfterClose: true,
        run: quickOpenFile,
      })
    }

    const openFiles = props.onOpenFiles
    if (openFiles) {
      cmds.push({
        id: "workspace:files",
        label: t("explorer.browse_project_files"),
        hint: t("cmdk.files_hint"),
        shortcut: "Ctrl+Shift+E",
        group: t("cmdk.group.commands"),
        keywords: "files explorer browse project workspace directory 文件 浏览 目录",
        icon: "folder",
        runAfterClose: true,
        run: openFiles,
      })
    }

    const openSearch = props.onOpenSearch
    if (openSearch) {
      cmds.push({
        id: "right-dock:search",
        label: t("cmdk.right_dock.search"),
        hint: t("right_dock.tool.search_desc"),
        shortcut: "Ctrl+Shift+F",
        group: t("cmdk.group.commands"),
        keywords: "search find grep text code workspace content 搜索 查找 全文",
        icon: "search",
        runAfterClose: true,
        run: openSearch,
      })
    }

    const openTerminal = props.onOpenTerminal
    if (openTerminal) {
      cmds.push({
        id: "right-dock:terminal",
        label: t("cmdk.right_dock.terminal"),
        hint: t("right_dock.tool.terminal_desc"),
        shortcut: "Ctrl+`",
        group: t("cmdk.group.commands"),
        keywords: "terminal shell pty console bash powershell cmd 终端 命令行",
        icon: "terminal",
        runAfterClose: true,
        run: openTerminal,
      })
    }

    const openDockPanel = props.onOpenRightDockPanel
    if (openDockPanel) {
      cmds.push({
        id: "right-dock:toggle",
        label: t(rightDockOpen() ? "chat.right_dock_close" : "chat.right_dock_open"),
        shortcut: "Ctrl+Alt+B",
        group: t("cmdk.group.commands"),
        keywords: "right dock panel sidebar toggle show hide 右侧栏 面板 切换",
        icon: "panel-right",
        run: () => toggleRightDockVisible(),
      })
      cmds.push({
        id: "right-dock:expand",
        label: t(rightDockExpanded() ? "right_dock.restore" : "right_dock.expand"),
        shortcut: "Ctrl+Alt+M",
        group: t("cmdk.group.commands"),
        keywords: "right dock expand maximize restore fullscreen focus 右侧栏 展开 最大化 还原",
        icon: rightDockExpanded() ? "restore" : "maximize",
        run: () => toggleRightDockExpanded(),
      })
      cmds.push({
        id: "right-dock:diff",
        label: t("cmdk.right_dock.review"),
        hint: t("right_dock.tool.review_desc"),
        group: t("cmdk.group.commands"),
        keywords: "review diff changes git working tree 审阅 差异 变更",
        icon: "files",
        runAfterClose: true,
        run: () => openDockPanel("diff"),
      })
      if (props.onNewBrowserTab) {
        const newBrowser = props.onNewBrowserTab
        cmds.push({
          id: "right-dock:browser",
          label: t("cmdk.right_dock.browser"),
          hint: t("right_dock.tool.browser_desc"),
          group: t("cmdk.group.commands"),
          keywords: "browser preview web url page 浏览器 网页 预览",
          icon: "web-search",
          runAfterClose: true,
          run: newBrowser,
        })
      }
      cmds.push({
        id: "right-dock:deliveries",
        label: t("cmdk.right_dock.deliveries"),
        hint: t("right_dock.tool.deliveries_desc"),
        group: t("cmdk.group.commands"),
        keywords: "deliveries artifacts outputs 交付物 产物",
        icon: "file-document",
        runAfterClose: true,
        run: () => openDockPanel("deliveries"),
      })
      if (props.onOpenSpace) {
        const openSpace = props.onOpenSpace
        cmds.push({
          id: "workspace:space",
          label: t("cmdk.space.open"),
          hint: t("space.navigation_description"),
          group: t("cmdk.group.commands"),
          keywords: "space artifacts gallery deliverables outputs 产物空间 画廊 交付物",
          icon: "expert-squad-catalog",
          runAfterClose: true,
          run: openSpace,
        })
      }
      cmds.push({
        id: "right-dock:screenshots",
        label: t("cmdk.right_dock.screenshots"),
        hint: t("right_dock.tool.screenshots_desc"),
        group: t("cmdk.group.commands"),
        keywords: "screenshots images captures 截图",
        icon: "screenshots",
        runAfterClose: true,
        run: () => openDockPanel("screenshots"),
      })
      if (props.onReopenClosedRightDockTab && rightDockClosedHistory().length > 0) {
        const reopen = props.onReopenClosedRightDockTab
        cmds.push({
          id: "right-dock:reopen-closed",
          label: t("right_dock.tab.reopen_closed"),
          shortcut: "Ctrl+Alt+T",
          group: t("cmdk.group.commands"),
          keywords: "reopen undo closed tab right dock 重新打开 恢复 标签",
          icon: "rewind",
          runAfterClose: true,
          run: reopen,
        })
      }
    }

    const forkCurrentChat = props.onForkCurrentChat
    if (forkCurrentChat) {
      cmds.push({
        id: "chat:fork",
        label: t("fork.cmdk.fork_current"),
        hint: t("fork.cmdk.fork_current_hint"),
        group: t("cmdk.group.commands"),
        keywords: "fork branch duplicate clone conversation session 分支 复刻",
        icon: "git-fork",
        run: () => forkCurrentChat("shared"),
      })
      if (props.canForkCurrentWorktree) {
        cmds.push({
          id: "chat:fork-worktree",
          label: t("fork.cmdk.fork_worktree"),
          hint: t("fork.cmdk.fork_worktree_hint"),
          group: t("cmdk.group.commands"),
          keywords: "fork branch worktree git isolated sandbox conversation session 隔离 工作树 分支",
          icon: "git-branch",
          run: () => forkCurrentChat("worktree"),
        })
      }
    }

    const openGoal = props.onOpenGoal
    if (openGoal) {
      const readOnly = props.goalReadOnly
      const keywords = ["goal continuous objective"]
      if (!readOnly) {
        keywords.push(
          "budget",
          t("continuous_goal.token_budget"),
          t("continuous_goal.turn_budget"),
          t("continuous_goal.pause"),
          t("continuous_goal.resume"),
        )
      }
      cmds.push({
        id: "goal:open",
        label: t(readOnly ? "continuous_goal.view" : "continuous_goal.open"),
        hint: t(readOnly ? "continuous_goal.guide.archived" : "cmdk.goal_hint"),
        group: t("cmdk.group.commands"),
        keywords: keywords.join(" "),
        icon: "goals",
        run: openGoal,
      })
    }

    const ledger = ledgerRows()
    const conversationOrdinals = workLedgerConversationOrdinals(ledger)
    for (const row of ledger) {
      cmds.push({
        id: `ledger:${row.kind}:${row.id}`,
        kind: row.kind,
        label: row.kind === "project" ? projectLedgerDisplayName({
          directory: row.directory,
          customName: row.title,
          unknownName: t("task.project.unknown"),
          implicitProjectName: t("work_ledger.implicit_project_row"),
        }) : row.kind === "chat"
          ? workLedgerConversationTitle(row, conversationOrdinals.get(row.id))
          : row.title || row.id,
        hint: rowCommandHint(row),
        pendingMissionRequest: row.kind === "mission" ? row.pendingPromptText : undefined,
        group: t("cmdk.group.work"),
        icon: rowCommandIcon(row),
        run: async () => {
          if (row.kind === "project") {
            await props.onSelectProject(row.directory)
            return
          }
          if (row.kind === "mission") {
            await props.onSelectMission(row)
            return
          }
          if (row.kind === "chat") {
            await props.onSelectChat(row.sessionID, row.directory, row.experience)
            return
          }
          await props.onSelectTask(row.id, row.directory)
        },
      })
    }

    cmds.push({
      id: "chat:new",
      label: t("work_ledger.new_chat"),
      hint: "",
      shortcut: "Ctrl+N",
      group: t("cmdk.group.suggested"),
      keywords: "new chat quick chat create",
      icon: "edit",
      visibleWhenEmpty: true,
      run: props.onNewChat,
    })

    cmds.push({
      id: "workspace:open-folder",
      label: t("cmdk.suggested.open_folder"),
      shortcut: "Ctrl+O",
      group: t("cmdk.group.suggested"),
      keywords: "open folder project workspace directory",
      icon: "folder-open",
      visibleWhenEmpty: true,
      run: browseDirectory,
    })

    if (activeDirectory().trim()) {
      cmds.push({
        id: "workspace:close-project",
        label: t("titlebar.file.close"),
        group: t("cmdk.group.commands"),
        keywords: "close project folder workspace leave",
        icon: "folder",
        run: closeProject,
      })
    }

    cmds.push({
      id: "rsi-dock:toggle",
      label: t(rsiDockOpen() ? "rsi.dock.close" : "rsi.dock.open"),
      hint: t("rsi.title"),
      shortcut: "Ctrl+Alt+E",
      group: t("cmdk.group.commands"),
      keywords:
        "rsi evolution self-evolution genome skill crystallize expert squad workflow rollback dock 自进化 基因组 演化 技能沉淀 专家团 工作流 停靠栏",
      icon: "git-fork",
      visibleWhenEmpty: true,
      runAfterClose: true,
      run: () => {
        const dir = activeDirectory().trim()
        void toggleRsiDock(dir ? { scope: "project", projectDirectory: dir } : { scope: "global" })
      },
    })

    for (const section of CONFIG_SECTIONS) {
      const general = section.id === "general"
      const settingKeywords = general ? "settings config preferences" : "settings config"
      cmds.push({
        id: `settings:${section.id}`,
        label: t(section.labelKey),
        hint: t("config.title"),
        shortcut: general ? "Ctrl+," : undefined,
        group: t("cmdk.group.commands"),
        keywords: `${settingKeywords} ${configSectionSearchText(section, t)}`,
        icon: "config-general",
        visibleWhenEmpty: general,
        run: () => {
          openConfigDialog(section.id)
        },
      })
    }

    for (const theme of themeOptionsForCurrentHost()) {
      cmds.push({
        id: `theme:${theme.id}`,
        label: `${t("cmdk.theme_prefix")}: ${t(`cmdk.theme.${theme.i18nSlug}`)}`,
        currentPreference: theme.id === settingsStore.theme,
        group: t("cmdk.group.commands"),
        keywords: `theme ${theme.id}`,
        icon: "config-appearance",
        run: async () => {
          await applyThemePreference(theme.id)
        },
      })
    }

    for (const loc of localeOptions()) {
      cmds.push({
        id: `locale:${loc.value}`,
        label: `${t("cmdk.locale_prefix")}: ${loc.label}`,
        hint: loc.value,
        currentPreference: loc.value === settingsStore.locale,
        group: t("cmdk.group.commands"),
        keywords: `locale language ${loc.value}`,
        icon: "web-search",
        run: async () => {
          await applyLocalePreference(loc.value)
        },
      })
    }

    cmds.push({
      id: "logs:open",
      label: t("cmdk.open_logs"),
      group: t("cmdk.group.commands"),
      keywords: "logs viewer debug",
      icon: "log-lines",
      run: () => {
        window.dispatchEvent(new CustomEvent("oc:open-logs"))
      },
    })

    return cmds
  })

  const visibleCommands = createMemo(() => {
    const term = query()
    const visible = commands()
      .filter((command) => term
        ? command.id.startsWith("ledger:") || commandMatches(command, term)
        : command.id.startsWith("ledger:") || command.visibleWhenEmpty)
      .map((command) => !term && command.id === "settings:general"
        ? { ...command, label: t("cmdk.suggested.settings"), hint: undefined, group: t("cmdk.group.suggested") }
        : command)
    return presentCommandPaletteEntries(visible, {
      groupOrder: [t("cmdk.group.work"), t("cmdk.group.suggested"), t("cmdk.group.commands")],
      recentLimit: RECENT_COMMAND_LIMIT,
    })
  })

  function ownsSearch(search: LedgerSearch): boolean {
    return !disposed && ledgerSearch === search && palette.open() && query() === search.query &&
      isApiAuthorityCurrent(search.authority)
  }

  async function loadLedger(search: LedgerSearch, mode: LedgerReadMode = "initial"): Promise<void> {
    if (!ownsSearch(search)) return
    search.refreshPending = false
    const action = ledgerActionButton === document.activeElement ? ledgerActionButton : undefined
    setLedgerLoading(true)
    const append = mode === "append"
    const rows = new Map((append ? ledgerRows() : []).map((row) => [`${row.kind}:${row.id}`, row]))
    let cursor = append ? ledgerCursor() : null
    const rowTarget = search.query
      ? mode === "refresh" ? Math.max(1, ledgerRows().length) : rows.size + 1
      : RECENT_COMMAND_LIMIT
    try {
      do {
        const result = await loadWorkLedger({
          search: search.query,
          limit: LEDGER_PAGE_SIZE,
          cursor,
          signal: search.controller.signal,
          authority: search.authority,
        })
        if (!ownsSearch(search)) return
        for (const row of paletteLedgerRows(result.rows, search.query)) {
          rows.set(`${row.kind}:${row.id}`, row)
        }
        cursor = result.nextCursor
      } while (cursor && rows.size < rowTarget)
      search.failedMode = undefined
      batch(() => {
        setLedgerRows(search.query ? [...rows.values()] : [...rows.values()].slice(0, RECENT_COMMAND_LIMIT))
        setLedgerCursor(search.query ? cursor : null)
        setLedgerError(undefined)
        if (mode === "initial") setInitialLedgerPending(false)
      })
    } catch (error) {
      if (!ownsSearch(search) || error instanceof ApiAuthorityChangedError) return
      if (error instanceof DOMException && error.name === "AbortError") return
      search.failedMode = mode
      setLedgerError(formatErrorDetails(error))
    } finally {
      if (ownsSearch(search)) {
        if (mode === "initial") setInitialLedgerPending(false)
        if (search.refreshPending) void loadLedger(search, "refresh")
        else setLedgerLoading(false)
        if (action && !action.isConnected && document.activeElement === document.body && inputRef?.isConnected) {
          inputRef.focus({ preventScroll: true })
        }
      }
    }
  }

  function loadMore() {
    const search = ledgerSearch
    if (!search || ledgerLoading()) return
    void loadLedger(search, search.failedMode ?? (ledgerCursor() ? "append" : "initial"))
  }

  createEffect(
    on(
      [palette.open, query, captureApiAuthority],
      ([open, term, authority]) => {
        ledgerSearch?.controller.abort()
        ledgerSearch = undefined
        setLedgerRows([])
        setLedgerCursor(null)
        setLedgerError(undefined)
        setLedgerLoading(open)
        setInitialLedgerPending(open)
        if (!open) {
          setQuery("")
          return
        }
        const search = { query: term, authority, controller: new AbortController(), refreshPending: false }
        ledgerSearch = search
        const timer = setTimeout(() => void loadLedger(search), term ? WORK_LEDGER_SEARCH_DELAY_MS : 0)
        onCleanup(() => {
          clearTimeout(timer)
          search.controller.abort()
          if (ledgerSearch === search) ledgerSearch = undefined
        })
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    disposed = true
    ledgerSearch?.controller.abort()
    runAfterClose = undefined
    priorFocus = null
  })
  onCleanup(subscribeWorkLedgerChanges((event) => {
    if (disposed) return
    const searchChanged = event.type === "work-ledger.changed" &&
      (event.titleChanged || event.archiveUpdated || event.sourceType === "project.updated")
    if (!searchChanged && event.type !== "work-ledger.connected") return
    const search = ledgerSearch
    if (!search || !ownsSearch(search)) return
    if (ledgerLoading()) search.refreshPending = true
    else void loadLedger(search, "refresh")
  }))

  onMount(() => {
    const openFromChrome = () => {
      if (palette.open() || hasBlockingModalLayer()) return
      priorFocus = (document.activeElement as HTMLElement | null) ?? null
      palette.openIt()
    }
    window.addEventListener("oc:open-command-palette", openFromChrome)
    onCleanup(() => window.removeEventListener("oc:open-command-palette", openFromChrome))
  })

  function commandMatches(command: Command, inputValue: string): boolean {
    return matchesSearchTerms(inputValue, [command.label, command.hint, command.keywords])
  }

  function close() {
    palette.close()
  }

  function executeCommand(cmd: Command, authority: ApiAuthority) {
    if (disposed || !isApiAuthorityCurrent(authority)) return
    try {
      void Promise.resolve(cmd.run()).catch((err) => {
        if (disposed || !isApiAuthorityCurrent(authority) || err instanceof ApiAuthorityChangedError) return
        if (err instanceof DOMException && err.name === "AbortError") return
        reportError({
          title: t("common.error"),
          message: `${t("command_palette.label")}: ${cmd.label}`,
          details: formatErrorDetails(err),
        })
      })
    } catch (err) {
      if (disposed || !isApiAuthorityCurrent(authority) || err instanceof ApiAuthorityChangedError) return
      if (err instanceof DOMException && err.name === "AbortError") return
      reportError({
        title: t("common.error"),
        message: `${t("command_palette.label")}: ${cmd.label}`,
        details: formatErrorDetails(err),
      })
    }
  }

  function runCommand(cmd: Command | null) {
    if (!cmd) return
    const authority = captureApiAuthority()
    runAfterClose = cmd.runAfterClose ? () => executeCommand(cmd, authority) : undefined
    close()
    if (!cmd.runAfterClose) executeCommand(cmd, authority)
  }

  // Global hotkey: Cmd+K (mac) / Ctrl+K (others). Captured in capture
  // phase so we trump an open <textarea> default behavior. Skip when a
  // shared dialog content node is mounted — those modals own Esc/Enter.
  useHotkey({
    key: "k",
    cmdOrCtrl: true,
    alt: false,
    shift: false,
    target: "window",
    capture: true,
    when: () => palette.open() || !hasBlockingModalLayer(),
    run: (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (palette.open()) {
        close()
        return
      }
      priorFocus = (document.activeElement as HTMLElement | null) ?? null
      palette.openIt()
    },
  })

  useHotkey(
    Array.from({ length: 9 }, (_, index) => ({
      key: String(index + 1),
      ctrl: true,
      meta: false,
      alt: false,
      shift: false,
      target: "window" as const,
      capture: true,
      when: () => palette.open(),
      run: (event: KeyboardEvent) => {
        const command = visibleCommands().filter((item) => item.id.startsWith("ledger:"))[index]
        if (!command) return
        event.preventDefault()
        event.stopPropagation()
        runCommand(command)
      },
    })),
  )

  return (
    <Dialog
      id="commandPaletteDialog"
      open={palette.open()}
      title={t("command_palette.label")}
      titleAs="h2"
      class="cmdk-dialog"
      overlayClass="cmdk-backdrop"
      formClass="cmdk-panel"
      headerClass="cmdk-header"
      onClose={() => {
        if (palette.open()) close()
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (inputRef?.isConnected) inputRef.focus()
      }}
      onCloseAutoFocus={(event) => {
        const restore = !event.defaultPrevented
        event.preventDefault()
        const command = runAfterClose
        runAfterClose = undefined
        if (palette.open()) return
        const target = priorFocus
        priorFocus = null
        // Combobox selection focuses its input after onChange. Restore only
        // once that focus scope has retired, preserving a command's new focus.
        if (restore && target?.isConnected && target.getClientRects().length > 0) {
          target.focus({ preventScroll: true })
        }
        command?.()
      }}
    >
      <ComboboxControl<Command>
        class="cmdk-combobox"
        controlClass="cmdk-control"
        inputClass="cmdk-input"
        leadingIcon="search"
        listboxClass="cmdk-list"
        optionClass="cmdk-item"
        optionPrefixClass="cmdk-item-group"
        optionLabelClass="cmdk-item-label"
        optionDescriptionClass="cmdk-item-hint"
        inputID={COMMAND_PALETTE_INPUT_ID}
        listboxID={COMMAND_PALETTE_LISTBOX_ID}
        spellcheck={false}
        inputRef={(el) => {
          inputRef = el
        }}
        ariaLabel={t("cmdk.placeholder")}
        placeholder={t("cmdk.placeholder")}
        options={visibleCommands()}
        optionValue="id"
        optionTextValue={(command) => `${command.label} ${command.hint || ""} ${command.keywords || ""}`}
        optionLabel="label"
        value={null}
        open={palette.open()}
        noResetInputOnBlur
        preserveListFocusOnTab
        onInputKeyDown={(event) => {
          if (!isPlainEscapeKey(event)) return
          event.preventDefault()
          event.stopPropagation()
          close()
        }}
        onInputChange={(value) => setQuery(normalizeWorkLedgerSearch(value))}
        clearable
        clearDataUI="cmdk-clear"
        preserveFocusedOptionOnInputChange={(value) => normalizeWorkLedgerSearch(value) === query()}
        loadingLeadingOptions={initialLedgerPending()}
        defaultFilter={() => true}
        allowsEmptyCollection
        closeOnSelection
        onChange={runCommand}
        renderOptionPrefix={(command) => (
          <>
            <Show when={command.groupStart}>
              <span class="cmdk-group-label oc-section-heading">{command.group}</span>
            </Show>
            <span class="cmdk-item-icon" aria-hidden="true">
              <Icon name={command.icon} size="medium" />
            </span>
          </>
        )}
        renderOptionLabel={(command) => command.label}
        renderOptionDescription={(command) => (
          <>
            <Show when={command.hint}>
              <span class="cmdk-item-project">
                <Show when={command.pendingMissionRequest}>
                  {(request) => (
                    <span class="cmdk-item-draft">
                      {t("mission_board.create.manual_draft")} · <bdi>{request()}</bdi>
                    </span>
                  )}
                </Show>
                <span class="cmdk-item-project-path" title={command.hint}>{command.hint}</span>
              </span>
            </Show>
            <Show when={command.currentPreference}>
              <span>{t("cmdk.current_preference")}</span>
            </Show>
            <Show when={command.shortcut}>
              <span class="cmdk-item-shortcut">{command.shortcut}</span>
            </Show>
          </>
        )}
        optionData={(command) => ({
          "data-command-id": command.id,
          "data-kind": command.kind,
          "data-full-title": query() && (command.kind === "mission" || command.kind === "chat") ? "" : undefined,
          "data-group": command.group,
          "data-group-start": command.groupStart ? "" : undefined,
        })}
        emptyContent={<Show when={!ledgerLoading() && !ledgerError()}><div class="cmdk-empty">{t("cmdk.empty")}</div></Show>}
      />
      <Show when={ledgerLoading() || ledgerError() || ledgerCursor()}>
        <div class="cmdk-footer cmdk-ledger-footer">
          <Show when={ledgerLoading() && !ledgerError() && !ledgerCursor()}>
            <div role="status" aria-live="polite">{t("common.loading")}</div>
          </Show>
          <Show when={ledgerCursor() || ledgerError()}>
            <Button
              ref={ledgerActionButton}
              type="button"
              variant="ghost"
              size="md"
              tone="neutral"
              class="cmdk-ledger-action"
              aria-disabled={ledgerLoading() || undefined}
              aria-busy={ledgerLoading() || undefined}
              onClick={loadMore}
            >
              {t(ledgerError()
                ? ledgerLoading() ? "common.retrying" : "common.retry"
                : ledgerLoading() ? "common.loading" : "work_ledger.load_more")}
            </Button>
          </Show>
          <Show when={ledgerError()}>
            {(details) => <Feedback tone="error" details={details()}>{t("cmdk.search_failed")}</Feedback>}
          </Show>
        </div>
      </Show>
      <div class="cmdk-footer cmdk-hints-footer" aria-hidden="true">
        <span class="cmdk-hint-item">
          <kbd class="cmdk-hint-key">↑↓</kbd>
          <span>{t("cmdk.hint_navigate")}</span>
        </span>
        <span class="cmdk-hint-item">
          <kbd class="cmdk-hint-key">↵</kbd>
          <span>{t("cmdk.hint_open")}</span>
        </span>
        <span class="cmdk-hint-item">
          <kbd class="cmdk-hint-key">Esc</kbd>
          <span>{t("cmdk.hint_close")}</span>
        </span>
      </div>
    </Dialog>
  )
}
