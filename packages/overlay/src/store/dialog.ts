import { createStore } from "solid-js/store"

export type AppDialogOptions = {
  title?: string
  message?: string
  details?: string
  kind?: string
  okLabel?: string
  submittingLabel?: string
  /** An in-flight read may be abandoned without waiting for a write receipt. */
  cancelWhileSubmitting?: boolean
  okTone?: "accent" | "danger"
  cancelLabel?: string
  cancel?: boolean
  input?: boolean
  inputType?: "text" | "password"
  inputLabel?: string
  inputPlaceholder?: string
  inputValue?: string
  inputRequired?: boolean
  inputRequiredMessage?: string
  inputMaxLength?: number
  inputError?: string
  returnFocusTarget?: () => HTMLElement | null
  select?: boolean
  selectLabel?: string
  selectValue?: string
  selectOptions?: Array<{ value: string; label?: string }>
  /**
   * An external URL offered as a button in the dialog footer. The open happens
   * inside that click, which is the only way a browser will allow it — a flow
   * that opens after an await has already lost its user activation.
   */
  link?: { url: string; label: string }
}

export type ConfigDialogTab =
  | "general"
  | "appearance"
  | "code"
  | "work"
  | "expert-squad-install"
  | "expert-squad"
  | "channel"
  | "skill"
  | "mission-skill"
  | "mcp"
  | "browser-computer"
  | "memory"
  | "network"
  | "providers"
  | "usage"
  | "scheduled"
  | "archive"
  | "changelog"
  | "about"

export interface ConfigSection {
  id: ConfigDialogTab
  labelKey: string
  searchTerms?: readonly string[]
  searchLabelKeys?: readonly string[]
}

export function configSectionSearchText(section: ConfigSection, translate: (key: string) => string): string {
  return [
    section.id,
    section.id.replace(/-/g, " "),
    translate(section.labelKey),
    ...(section.searchTerms ?? []),
    ...(section.searchLabelKeys ?? []).map((key) => translate(key)),
  ].join(" ")
}

// Single source for the config sections, translated search labels, and order.
// Consumed by:
//   • ConfigDialogHost — renders the sidebar nav (adds per-section icons),
//   • config-dialog-control — the valid-tab guard set,
//   • CommandPalette — the Cmd/Ctrl+K Settings commands.
// Add a section here once and it surfaces in every settings entrypoint.
export const CONFIG_SECTIONS: readonly ConfigSection[] = [
  {
    id: "general",
    labelKey: "settings.title",
    searchLabelKeys: [
      "settings.section.notifications",
      "settings.desktop_notifications_label",
      "permissions.title",
      "settings.git_preferences",
      "settings.offer_git_init",
      "settings.section.preferences_diagnostics",
      "settings.log_export_label",
    ],
  },
  {
    id: "appearance",
    labelKey: "settings.section.appearance",
    searchLabelKeys: ["settings.theme.label", "settings.language"],
  },
  {
    id: "code",
    labelKey: "settings.section.code",
    searchTerms: ["coding", "chat", "harness", "tools", "skills", "MCP", "编码", "对话", "能力"],
  },
  {
    id: "work",
    labelKey: "settings.section.work",
    searchTerms: ["documents", "presentations", "spreadsheets", "PDF", "office", "skills", "MCP", "办公", "文档"],
  },
  { id: "mission-skill", labelKey: "mission_skill.title", searchTerms: ["mission", "orchestration", "工作流"] },
  { id: "scheduled", labelKey: "automations.title", searchTerms: ["automation", "recurring", "schedule", "定时"] },
  { id: "expert-squad-install", labelKey: "expert_squad.market" },
  { id: "expert-squad", labelKey: "expert_squad.configuration" },
  { id: "providers", labelKey: "cmdk.settings.providers" },
  {
    id: "skill",
    labelKey: "settings.section.skill_library",
    searchTerms: ["installed", "shared", "skills", "extensions", "已安装", "共享", "资源"],
  },
  {
    id: "mcp",
    labelKey: "settings.section.mcp_connections",
    searchTerms: ["model context protocol", "servers", "connections", "shared", "服务", "连接", "共享"],
  },
  {
    id: "browser-computer",
    labelKey: "settings.section.browser_computer",
    searchTerms: [
      "browser",
      "computer",
      "desktop",
      "playwright",
      "cdp",
      "automation",
      "ssrf",
      "aria",
      "uia",
      "浏览器",
      "桌面",
      "自动化",
      "操控",
    ],
  },
  { id: "channel", labelKey: "channel.title" },
  { id: "memory", labelKey: "memory.title" },
  {
    id: "network",
    labelKey: "network.title",
    searchLabelKeys: ["settings.section.connection", "settings.server_url", "network.proxy.title"],
  },
  {
    id: "usage",
    labelKey: "usage.title",
    searchTerms: ["usage", "tokens", "cost", "billing", "statistics", "用量", "令牌", "计费", "统计"],
  },
  { id: "archive", labelKey: "archive.title" },
  {
    id: "changelog",
    labelKey: "releases.title",
    searchTerms: ["release", "changelog", "version", "history", "更新", "版本", "日志"],
  },
  { id: "about", labelKey: "about.title" },
]

export interface AppDialogState extends AppDialogOptions {
  open: boolean
  epoch: number
  submitting: boolean
  submitError: string
  submitErrorDetails: string
}

export interface ConfigDialogState {
  open: boolean
  search: string
  activeTab: ConfigDialogTab
  sidebarWidth: number | null
}

export interface DialogState {
  app: AppDialogState
  config: ConfigDialogState
}

const DEFAULT_DIALOG_STATE: DialogState = {
  app: {
    open: false,
    epoch: 0,
    title: "",
    message: "",
    details: "",
    kind: "",
    okLabel: "",
    okTone: "accent",
    cancelLabel: "",
    cancel: false,
    input: false,
    inputType: "text",
    inputLabel: "",
    inputPlaceholder: "",
    inputValue: "",
    inputRequired: false,
    inputRequiredMessage: "",
    inputError: "",
    submitting: false,
    submitError: "",
    submitErrorDetails: "",
    select: false,
    selectLabel: "",
    selectValue: "",
    selectOptions: [],
  },
  config: {
    open: false,
    search: "",
    activeTab: "general",
    sidebarWidth: null,
  },
}

export const [dialogStore, setDialogStore] = createStore<DialogState>(DEFAULT_DIALOG_STATE)
