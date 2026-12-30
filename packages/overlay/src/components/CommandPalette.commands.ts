import { createMemo } from "solid-js"
import { applyLocalePreference } from "../services/locale-preference"
import { applyThemePreference } from "../services/theme-preference"
import { themeOptionsForCurrentHost } from "../services/theme-registry"
import { activeDirectory, browseDirectory, closeProject } from "../services/workspace"
import { getHostTransport } from "../services/host-transport-runtime"
import { usesNativeMacosMenu } from "../services/native-menu"
import { resolveFileShortcut, DOCK_SHORTCUTS, dockPanelShortcut } from "./titlebar/file-shortcuts"
import { QUICK_OPEN_SHORTCUT } from "../solid/hotkey"
import { matchesSearchTerms } from "../services/text-search"
import { conversationExperienceIcon, conversationExperienceLabel } from "../services/conversation-experience"
import {
  workLedgerActiveRows, workLedgerConversationOrdinals, workLedgerConversationTitle, workLedgerProject, type WorkLedgerChatRow,
  type WorkLedgerMissionRow, type WorkLedgerProjectRow, type WorkLedgerRow, type WorkLedgerTaskRow,
} from "../services/work-ledger"
import { openConfigDialog } from "../services/config-dialog-control"
import { toggleRsiDock } from "../services/rsi-dock-control"
import { CONFIG_SECTIONS, configSectionSearchText } from "../store/dialog"
import { rsiDockOpen } from "../store/rsi-dock"
import {
  rightDockClosedHistory, rightDockExpanded, rightDockOpen, toggleRightDockExpanded,
  toggleRightDockVisible, type RightDockPanel,
} from "../store/right-dock"
import { settingsStore } from "../store/settings"
import { boardStore } from "../store/board"
import { isConversationForkPendingForSession, pendingConversationFork } from "../store/conversation-fork"
import { localeOptions, t } from "../utils/i18n"
import { type IconName } from "./ui/Icon"
import { buildDisambiguatedTaskTitles } from "../utils/task-display-title"
import { projectDirectoryHints, projectLedgerDisplayName } from "../utils/project-directory"
import { presentCommandPaletteEntries } from "./command-palette-grouping"

interface CommandRunContext {
  returnFocusTarget?: HTMLElement | null
}

export interface Command {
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
  run: (context?: CommandRunContext) => void | Promise<void>
}

export const RECENT_COMMAND_LIMIT = 9

export type PaletteLedgerRow = WorkLedgerProjectRow | WorkLedgerChatRow | WorkLedgerTaskRow | WorkLedgerMissionRow

function rowCommandIcon(row: PaletteLedgerRow): IconName {
  if (row.kind === "project") return "folder"
  if (row.kind === "mission") return "mission"
  if (row.kind === "task") return "workflow"
  return conversationExperienceIcon(row.experience)
}

export function rowCommandHint(
  row: PaletteLedgerRow,
  directoryHints?: ReadonlyMap<string, string>,
): string {
  const distinctParent = directoryHints?.get(row.directory)
  if (row.kind === "project") {
    return distinctParent
      ? `${t("work_ledger.kind.project")} · ${distinctParent} · ${row.directory}`
      : `${t("work_ledger.kind.project")} · ${row.directory}`
  }
  const directory = projectLedgerDisplayName({
    directory: row.directory,
    customName: workLedgerProject(row.directory)?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
  const projectLabel = distinctParent ? `${directory} · ${distinctParent}` : directory
  const kind = row.kind === "chat" ? conversationExperienceLabel(row.experience) : t(`work_ledger.kind.${row.kind}`)
  return `${kind} · ${projectLabel} · ${row.directory}`
}

export type CommandPaletteProps = {
  onNewChat: () => Promise<void>
  onForkCurrentChat?: (isolation: "shared" | "worktree") => Promise<void>
  canForkCurrentWorktree?: boolean
  onOpenGoal?: () => void
  goalReadOnly?: boolean
  onOpenFiles?: () => void
  onQuickOpenFile?: (returnFocusTarget?: HTMLElement | null) => void
  onOpenConversations?: () => void
  onOpenMissionBoard?: () => void
  onOpenSpace?: () => void
  onOpenRightDockPanel?: (panel: RightDockPanel) => void
  onOpenTerminal?: () => void
  onOpenSearch?: () => void
  onNewBrowserTab?: () => void
  onReopenClosedRightDockTab?: () => void
  onSelectProject: (directory: string) => Promise<void>
  onSelectMission: (row: WorkLedgerMissionRow) => Promise<void>
  onSelectTask: (taskID: string, directory: string) => Promise<void>
  onSelectChat: (sessionID: string, directory: string, experience: "chat" | "work") => Promise<void>}

export function createPaletteCommands(
  props: CommandPaletteProps,
  ledgerRows: () => PaletteLedgerRow[],
  query: () => string,
) {
  const commands = createMemo<Command[]>(() => {
    const cmds: Command[] = []

    const quickOpenFile = props.onQuickOpenFile
    if (quickOpenFile) {
      cmds.push({
        id: "workspace:quick-open",
        label: t("quick_open.title"),
        hint: t("quick_open.hint"),
        shortcut: QUICK_OPEN_SHORTCUT.display,
        group: t("cmdk.group.commands"),
        keywords: "quick open file jump go to file switcher 快速打开 跳转 文件",
        icon: "file-code",
        runAfterClose: true,
        run: (context) => quickOpenFile(context?.returnFocusTarget),
      })
    }

    const openFiles = props.onOpenFiles
    if (openFiles) {
      cmds.push({
        id: "workspace:files",
        label: t("explorer.browse_project_files"),
        hint: t("cmdk.files_hint"),
        shortcut: dockPanelShortcut("explorer"),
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
        shortcut: dockPanelShortcut("search"),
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
        shortcut: dockPanelShortcut("terminal"),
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
        shortcut: DOCK_SHORTCUTS.toggle.display,
        group: t("cmdk.group.commands"),
        keywords: "right dock panel sidebar toggle show hide 右侧栏 面板 切换",
        icon: "panel-right",
        run: () => toggleRightDockVisible(),
      })
      cmds.push({
        id: "right-dock:expand",
        label: t(rightDockExpanded() ? "right_dock.restore" : "right_dock.expand"),
        shortcut: DOCK_SHORTCUTS.expand.display,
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
      if (props.onOpenConversations) {
        const openConversations = props.onOpenConversations
        cmds.push({
          id: "workspace:conversations",
          label: t("work_ledger.home"),
          hint: t("work_ledger.navigation"),
          group: t("cmdk.group.commands"),
          keywords: "chats conversations home 对话 聊天 首页",
          icon: "home",
          runAfterClose: true,
          run: openConversations,
        })
      }
      if (props.onOpenMissionBoard) {
        const openMissionBoard = props.onOpenMissionBoard
        cmds.push({
          id: "workspace:mission-board",
          label: t("mission_board.navigation"),
          hint: t("mission_board.navigation_description"),
          group: t("cmdk.group.commands"),
          keywords: "missions mission board tasks 多步任务 任务看板 看板",
          icon: "tasks",
          runAfterClose: true,
          run: openMissionBoard,
        })
      }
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
          shortcut: DOCK_SHORTCUTS.reopen.display,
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
      const selectedSessionID = boardStore.selectedSource?.kind === "session" ? boardStore.selectedSource.id : undefined
      const pendingFork = pendingConversationFork()
      const forkBusy = isConversationForkPendingForSession(pendingFork, selectedSessionID)
      const busyHint =
        forkBusy && pendingFork
          ? t(pendingFork.isolation === "worktree" ? "fork.status.creating_worktree" : "fork.status.forking")
          : undefined
      cmds.push({
        id: "chat:fork",
        label: t("fork.cmdk.fork_current"),
        hint: busyHint ?? t("fork.cmdk.fork_current_hint"),
        group: t("cmdk.group.commands"),
        keywords: "fork branch duplicate clone conversation session 分支 复刻",
        icon: forkBusy ? "loading" : "git-fork",
        run: () => {
          if (!forkBusy) return forkCurrentChat("shared")
        },
      })
      if (props.canForkCurrentWorktree) {
        cmds.push({
          id: "chat:fork-worktree",
          label: t("fork.cmdk.fork_worktree"),
          hint: busyHint ?? t("fork.cmdk.fork_worktree_hint"),
          group: t("cmdk.group.commands"),
          keywords: "fork branch worktree git isolated sandbox conversation session 隔离 工作树 分支",
          icon: forkBusy ? "loading" : "git-branch",
          run: () => {
            if (!forkBusy) return forkCurrentChat("worktree")
          },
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
    const fullLedger = workLedgerActiveRows()
    const ordinalSource = fullLedger.length > 0 ? fullLedger : ledger
    const distinctProjects = new Map<string, string>()
    for (const row of ordinalSource) {
      if (!row.directory.trim() || distinctProjects.has(row.directory)) continue
      distinctProjects.set(
        row.directory,
        projectLedgerDisplayName({
          directory: row.directory,
          customName: row.kind === "project" ? row.title : workLedgerProject(row.directory)?.title,
          unknownName: t("task.project.unknown"),
          implicitProjectName: t("work_ledger.implicit_project_row"),
        }),
      )
    }
    const directoryHints = projectDirectoryHints(
      Array.from(distinctProjects, ([directory, name]) => ({ directory, name })),
    )
    const conversationOrdinals = workLedgerConversationOrdinals(ordinalSource)
    const taskDisplayTitles = buildDisambiguatedTaskTitles(
      ledger.filter((item): item is Extract<typeof item, { kind: "task" }> => item.kind === "task"),
    )
    const missionDisplayTitles = buildDisambiguatedTaskTitles(
      ledger.filter((item): item is Extract<typeof item, { kind: "mission" }> => item.kind === "mission"),
    )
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
          : row.kind === "task"
            ? row.disambiguator
              ? `${row.title || row.id} ${row.disambiguator}`
              : taskDisplayTitles.get(row.id) ?? (row.title || row.id)
            : row.disambiguator
              ? `${row.title || row.id} ${row.disambiguator}`
              : missionDisplayTitles.get(row.id) ?? (row.title || row.id),
        hint: rowCommandHint(row, directoryHints),
        pendingMissionRequest: row.kind === "mission" ? row.pendingPromptText : undefined,
        group: t("cmdk.group.work"),
        icon: rowCommandIcon(row),
        runAfterClose: true,
        run: async (context) => {
          const restoreComposerIfFocusDropped = () => {
            const attempt = (remaining: number) => {
              const active = document.activeElement
              if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
              const composer = document.querySelector<HTMLElement>(
                '#chatTextarea:not(:disabled), #solidChatComposer textarea:not(:disabled), [data-ui="work-composer-input"]:not(:disabled), [data-ui="coding-assistant-composer-input"]:not(:disabled), [data-ui="chat-composer-input"]:not(:disabled)',
              )
              if (composer?.isConnected && composer.getClientRects().length > 0 && !composer.closest('[hidden], [inert], [aria-hidden="true"]')) {
                composer.focus({ preventScroll: true })
                return
              }
              if (remaining > 0) requestAnimationFrame(() => attempt(remaining - 1))
            }
            queueMicrotask(() => attempt(12))
          }
          if (row.kind === "project") {
            restoreOriginFocus(context?.returnFocusTarget)
            await props.onSelectProject(row.directory)
            restoreComposerIfFocusDropped()
            return
          }
          if (row.kind === "mission") {
            await props.onSelectMission(row)
            restoreComposerIfFocusDropped()
            return
          }
          if (row.kind === "chat") {
            await props.onSelectChat(row.sessionID, row.directory, row.experience)
            restoreComposerIfFocusDropped()
            return
          }
          await props.onSelectTask(row.id, row.directory)
          restoreComposerIfFocusDropped()
        },
      })
    }

    const hostTransport = getHostTransport()
    const shortcutHost = {
      nativeMacosMenu: usesNativeMacosMenu(__OPENCORVUS_BUILD_PLATFORM__, hostTransport.kind),
      webHost: hostTransport.kind === "browser",
    }
    const newChatShortcut = resolveFileShortcut("new-chat", shortcutHost)
    cmds.push({
      id: "chat:new",
      label: t("work_ledger.new_chat"),
      hint: "",
      ...(newChatShortcut ? { shortcut: newChatShortcut.display } : {}),
      group: t("cmdk.group.suggested"),
      keywords: "new chat quick chat create 新建对话 新对话 聊天",
      icon: "edit",
      visibleWhenEmpty: true,
      runAfterClose: true,
      run: props.onNewChat,
    })

    const nativePickDir = hostTransport.capabilities.nativeCommands["workspace.pickDir"]
    const openFolderShortcut = nativePickDir ? resolveFileShortcut("open-folder", shortcutHost) : null
    cmds.push({
      id: "workspace:open-folder",
      label: t("cmdk.suggested.open_folder"),
      ...(openFolderShortcut ? { shortcut: openFolderShortcut.display } : {}),
      group: t("cmdk.group.suggested"),
      keywords: "open folder project workspace directory path 打开文件夹 打开项目 目录 工作区",
      icon: "folder-open",
      visibleWhenEmpty: true,
      runAfterClose: true,
      run: (context) => browseDirectory({ returnFocusTarget: context?.returnFocusTarget }),
    })

    if (activeDirectory().trim()) {
      cmds.push({
        id: "workspace:close-project",
        label: t("titlebar.file.close"),
        group: t("cmdk.group.commands"),
        keywords: "close project folder workspace leave 关闭项目 离开",
        icon: "folder",
        run: closeProject,
      })
    }

    cmds.push({
      id: "rsi-dock:toggle",
      label: t(rsiDockOpen() ? "rsi.dock.close" : "rsi.dock.open"),
      hint: t("rsi.title"),
      shortcut: DOCK_SHORTCUTS.evolution.display,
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

    const restoreOriginFocus = (origin?: HTMLElement | null) => {
      if (origin?.isConnected && origin.getClientRects().length > 0 && !origin.closest("[inert], [hidden]")) {
        origin.focus({ preventScroll: true })
      }
    }

    for (const section of CONFIG_SECTIONS) {
      const general = section.id === "general"
      const settingKeywords = general ? "settings config preferences 设置 配置 偏好 通用" : "settings config 设置 配置"
      cmds.push({
        id: `settings:${section.id}`,
        label: t(section.labelKey),
        hint: t("config.title"),
        shortcut: general ? resolveFileShortcut("settings", shortcutHost)?.display : undefined,
        group: t("cmdk.group.commands"),
        keywords: `${settingKeywords} ${configSectionSearchText(section, t)}`,
        icon: "config-general",
        visibleWhenEmpty: general,
        runAfterClose: true,
        run: (context) => {
          restoreOriginFocus(context?.returnFocusTarget)
          return openConfigDialog(section.id)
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
      runAfterClose: true,
      run: (context) => {
        restoreOriginFocus(context?.returnFocusTarget)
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
      query: term,
    })
  })

  function commandMatches(command: Command, inputValue: string): boolean {
    return matchesSearchTerms(inputValue, [command.label, command.hint, command.keywords])
  }

  return visibleCommands
}
