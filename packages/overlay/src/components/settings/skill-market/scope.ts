import { createSignal, createMemo } from "solid-js"
import { localeTag, t } from "../../../utils/i18n"
import { configure as configureApi } from "../../../services/api"
import { activeDirectory } from "../../../services/workspace"
import { formatErrorDetails } from "../../../services/diagnostics"
import { type ExtensionPanelMode, type ResourceNotice, type ResourceProps } from "./model"

/**
 * Shared reactive install-result notice builder for both local and market
 * Skill installs: keeps heading and details localized dynamically when the UI
 * language switches instead of freezing interpolated strings at install time.
 */
export function buildSkillInstallResultNotice(
  name: string,
  policy: "allow" | "deny",
  options: Partial<Pick<ResourceNotice, "directory" | "origin">> = {},
): Omit<ResourceNotice, "origin"> & { origin?: ResourceNotice["origin"] } {
  const vars = () => ({ name })
  if (policy === "deny") {
    return {
      key: "skill.install_denied_policy",
      vars,
      tone: "warning",
      details: () => `${name} · ${t("skill.policy")}: ${t("skill.policy.deny")}`,
      ...options,
    }
  }
  return {
    key: "skill.market_install_success",
    vars,
    tone: "success",
    ...options,
  }
}

export function createResourceScope(props: ResourceProps, mode: ExtensionPanelMode) {
  const refs: {
    mcpReadFeedback?: HTMLDivElement
    mcpStatusHeading?: HTMLSpanElement
    skillReloadButton?: HTMLButtonElement
    skillInventoryFeedback?: HTMLDivElement
    skillDiscoveryFeedback?: HTMLDivElement
    installedSkillList?: HTMLDivElement
    installedSkillSearchInput?: HTMLInputElement
    mcpList?: HTMLDivElement
    skillInstallTrigger?: HTMLButtonElement
    skillInstallForm?: HTMLFormElement
    skillInstallValueInput?: HTMLInputElement
    skillProjectScopeTrigger?: HTMLElement
    mcpProjectScopeTrigger?: HTMLElement
    mcpAddTrigger?: HTMLButtonElement
    mcpAddNameInput?: HTMLInputElement
    mcpRemoteUrlInput?: HTMLInputElement
    mcpArgumentsInput?: HTMLInputElement
  } = {}
  const marketNumber = (value: number) => new Intl.NumberFormat(localeTag()).format(value)
  const [notice, setNotice] = createSignal<ResourceNotice>()
  const [loading, setLoading] = createSignal(false)
  function setPanelNotice(key: string, options: Partial<Omit<ResourceNotice, "key">> = {}) {
    setNotice({
      key,
      vars: options.vars,
      tone: options.tone ?? "error",
      details: options.details,
      refreshIssues: options.refreshIssues,
      origin: options.origin ?? "panel",
      directory: options.directory,
    })
  }

  function setPanelError(
    error: unknown,
    key = mode === "skill" ? "skill.action_failed" : "mcp.action_failed",
    source: Pick<ResourceNotice, "origin" | "directory"> = { origin: "panel" },
  ) {
    setPanelNotice(key, { ...source, details: formatErrorDetails(error) })
  }

  function selectedDirectory(): string {
    if (props.directory === undefined) return activeDirectory().trim()
    const value = typeof props.directory === "function" ? props.directory() : props.directory
    return String(value || "").trim()
  }

  function currentDirectory(): string {
    const directory = selectedDirectory()
    configureApi({ directory })
    return directory
  }

  function sourceMatchesDirectory(directory: string): boolean {
    return selectedDirectory() === directory
  }

  const panelActive = createMemo(() => props.active !== false)
  const skillPanelActive = createMemo(() => mode === "skill" && panelActive())
  const mcpPanelActive = createMemo(() => mode === "mcp" && panelActive())
  function notifyResourceChange() {
    props.onResourcesChanged?.()
  }

  const [showAddMcp, setShowAddMcp] = createSignal(false)
  function noticeLocation(): ResourceNotice["origin"] {
    const origin = notice()?.origin
    if (origin === "skill-install" || origin === "skill-drop") return origin
    if (origin === "mcp-add" && showAddMcp()) return origin
    return "panel"
  }

  return {
    props,
    mode,
    refs,
    marketNumber,
    notice,
    setNotice,
    loading,
    setLoading,
    setPanelNotice,
    setPanelError,
    selectedDirectory,
    currentDirectory,
    sourceMatchesDirectory,
    skillPanelActive,
    mcpPanelActive,
    notifyResourceChange,
    showAddMcp,
    setShowAddMcp,
    panelActive,
    noticeLocation,
  }
}

export type ResourceScope = ReturnType<typeof createResourceScope>
