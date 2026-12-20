import { type Accessor, type JSX } from "solid-js"
import { type IconName } from "../ui/Icon"
import type { RightDockPanel, RightDockTab } from "../../store/right-dock"

export type { RightDockPanel, RightDockTab }

export type RightDockToolGroupID = "workspace" | "inspect" | "task"

export interface RightDockPanelMeta {
  id: RightDockPanel
  icon: IconName
  labelKey: string
  tabLabelKey: string
  descriptionKey?: string
  group?: RightDockToolGroupID
  shortcut?: string
  multiInstance?: boolean
}

export interface RightDockTabBadge {
  text?: string
  dot?: "accent" | "good" | "warn" | "bad" | "muted"
  title?: string
}

// Tools listed in the empty-page chooser and the "+" add menu, grouped semantically.
export const RIGHT_DOCK_CATALOG: readonly RightDockPanelMeta[] = [
  {
    id: "explorer",
    icon: "folder",
    labelKey: "explorer.title",
    tabLabelKey: "explorer.title",
    descriptionKey: "right_dock.tool.explorer_desc",
    group: "workspace",
    shortcut: "Ctrl+Shift+E",
  },
  {
    id: "search",
    icon: "search",
    labelKey: "right_dock.tool.search",
    tabLabelKey: "right_dock.tool.search",
    descriptionKey: "right_dock.tool.search_desc",
    group: "workspace",
    shortcut: "Ctrl+Shift+F",
  },
  {
    id: "terminal",
    icon: "terminal",
    labelKey: "right_dock.tool.terminal",
    tabLabelKey: "right_dock.tool.terminal",
    descriptionKey: "right_dock.tool.terminal_desc",
    group: "workspace",
    shortcut: "Ctrl+`",
    multiInstance: true,
  },
  {
    id: "problems",
    icon: "error-reason",
    labelKey: "problems.title",
    tabLabelKey: "problems.title",
    descriptionKey: "problems.description",
    group: "inspect",
  },
  {
    id: "diff",
    icon: "files",
    labelKey: "right_dock.tool.review",
    tabLabelKey: "right_dock.tool.review",
    descriptionKey: "right_dock.tool.review_desc",
    group: "inspect",
  },
  {
    id: "browser",
    icon: "web-search",
    labelKey: "right_dock.tool.browser",
    tabLabelKey: "right_dock.tab.new",
    descriptionKey: "right_dock.tool.browser_desc",
    group: "inspect",
    multiInstance: true,
  },
  {
    id: "deliveries",
    icon: "file-document",
    labelKey: "deliveries.title",
    tabLabelKey: "deliveries.title",
    descriptionKey: "right_dock.tool.deliveries_desc",
    group: "inspect",
  },
  {
    id: "screenshots",
    icon: "screenshots",
    labelKey: "screenshots.title",
    tabLabelKey: "screenshots.title",
    descriptionKey: "right_dock.tool.screenshots_desc",
    group: "inspect",
  },
  {
    id: "requirements",
    icon: "spec",
    labelKey: "right_dock.tool.requirements",
    tabLabelKey: "right_dock.tool.requirements",
    descriptionKey: "right_dock.tool.requirements_desc",
    group: "task",
  },
  {
    id: "goals",
    icon: "goals",
    labelKey: "task_scope.goals",
    tabLabelKey: "task_scope.goals",
    descriptionKey: "right_dock.tool.goals_desc",
    group: "task",
  },
]

export const TOOL_GROUP_ORDER: readonly { id: RightDockToolGroupID; labelKey: string }[] = [
  { id: "workspace", labelKey: "right_dock.group.workspace" },
  { id: "inspect", labelKey: "right_dock.group.inspect" },
  { id: "task", labelKey: "right_dock.group.task" },
]

export const FILE_PANEL_META: RightDockPanelMeta = {
  id: "file",
  icon: "file-document",
  labelKey: "file.title",
  tabLabelKey: "file.title",
}

export const ARTIFACT_PANEL_META: RightDockPanelMeta = {
  id: "artifact",
  icon: "file-document",
  labelKey: "deliveries.title",
  tabLabelKey: "deliveries.title",
}

export const SUBAGENT_PANEL_META: RightDockPanelMeta = {
  id: "subagent",
  icon: "config-agent-models",
  labelKey: "right_dock.tool.subagent",
  tabLabelKey: "right_dock.tool.subagent",
}

export const SIDE_CHAT_PANEL_META: RightDockPanelMeta = {
  id: "side-chat",
  icon: "side-chat",
  labelKey: "side_chat.title",
  tabLabelKey: "side_chat.title",
}

// Environment Information is a parent launcher for Right Dock workspace tools.
export const RIGHT_DOCK_ENVIRONMENT_TOOL_CATALOG: readonly RightDockPanelMeta[] = [
  ...RIGHT_DOCK_CATALOG,
  FILE_PANEL_META,
]

export const ALL_RIGHT_DOCK_PANELS = [
  ...RIGHT_DOCK_CATALOG.map((meta) => meta.id),
  SUBAGENT_PANEL_META.id,
  SIDE_CHAT_PANEL_META.id,
  FILE_PANEL_META.id,
  ARTIFACT_PANEL_META.id,
] as const

export const FIXED_RIGHT_DOCK_TABS = new Map<RightDockPanel, RightDockTab>(
  ALL_RIGHT_DOCK_PANELS.map((panel) => [panel, { id: panel, panel }]),
)

export const META_BY_ID = Object.fromEntries(
  [...RIGHT_DOCK_CATALOG, SUBAGENT_PANEL_META, SIDE_CHAT_PANEL_META, FILE_PANEL_META, ARTIFACT_PANEL_META].map(
    (meta) => [meta.id, meta],
  ),
) as Record<RightDockPanel, RightDockPanelMeta>

export function rightDockPanelMeta(id: RightDockPanel): RightDockPanelMeta {
  return META_BY_ID[id]
}

export interface RightDockProps {
  /** Open tool tabs, in tab order (pinned tabs always precede regular tabs). */
  tabs: Accessor<RightDockTab[]>
  /** Whether the Dock is visible. Open file drafts and terminals retain their mount while hidden. */
  open: Accessor<boolean>
  /** Whether the Dock is expanded into full-workspace focus mode. */
  expanded: Accessor<boolean>
  /** Currently active (visible) tab. */
  active: Accessor<string | null>
  /** Optional secondary split tab shown simultaneously inside the Right Dock body. */
  splitTabID?: Accessor<string | null>
  splitRatio?: Accessor<number>
  onSplitTab?: (tabID: string) => void
  onOpenInSplit?: (panel: RightDockPanel) => void
  onToggleSplit?: () => void
  onCloseSplit?: () => void
  onSwapSplit?: () => void
  onSplitRatioChange?: (ratio: number) => void
  dirtyFileCount?: Accessor<number>
  onSaveAllDirty?: typeof import("../../services/file-workbench").saveAllDirtyFileTabs
  onSelect: (tabID: string) => void
  onOpen: (panel: RightDockPanel) => void
  onNewBrowserTab: (tabID: string) => void
  onNewTerminalTab: (tabID: string) => void
  onClose: (tabID: string) => Promise<boolean>
  onCloseOtherTabs: (tabID: string) => Promise<void>
  onCloseTabsToRight: (tabID: string) => Promise<void>
  onCloseAllTabs: () => Promise<void>
  savedClosableCount?: Accessor<number>
  onCloseSavedTabs?: () => Promise<void>
  onTogglePin: (tabID: string) => void
  onReorderTab: (sourceID: string, targetID: string, position: "before" | "after") => void
  canReopenClosedTab: Accessor<boolean>
  onReopenClosedTab: () => void
  onToggleExpanded: () => void
  onCloseDock: () => void
  canNavigateTextFile: Accessor<boolean>
  onKeyDown?: JSX.EventHandler<HTMLDivElement, KeyboardEvent>
  addMenuOpen: Accessor<boolean>
  onAddMenuOpenChange: (open: boolean) => void
  overflowMenuOpen: Accessor<boolean>
  onOverflowMenuOpenChange: (open: boolean) => void
  titleForTab?: (tab: RightDockTab) => string | undefined
  tooltipForTab?: (tab: RightDockTab) => string | undefined
  iconForTab?: (tab: RightDockTab) => IconName | undefined
  badgeForTab?: (tab: RightDockTab) => RightDockTabBadge | undefined
  canCopyTabPath?: (tab: RightDockTab) => boolean
  onCopyTabPath?: (tab: RightDockTab) => void
  canCopyRelativeTabPath?: (tab: RightDockTab) => boolean
  onCopyRelativeTabPath?: (tab: RightDockTab) => void
  canRevealTabInExplorer?: (tab: RightDockTab) => boolean
  onRevealTabInExplorer?: (tab: RightDockTab) => void
  canReferenceTabInChat?: (tab: RightDockTab) => boolean
  onReferenceTabInChat?: (tab: RightDockTab) => void
  canRenameTerminalTab?: (tab: RightDockTab) => boolean
  onRenameTerminalTab?: (tab: RightDockTab) => void
  canCopyBrowserUrl?: (tab: RightDockTab) => boolean
  onCopyBrowserUrl?: (tab: RightDockTab) => void
  onQuickOpenFile?: () => void
  /** Panel bodies. Open browser/terminal/file owners survive tool selection changes. */
  children: JSX.Element
}
