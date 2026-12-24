import { createMemo, createResource, createSignal, onCleanup } from "solid-js"
import { activeTaskID, boardStore } from "../../store/board"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import { appStore } from "../../store/app"
import { formatNumber, localeTag, t } from "../../utils/i18n"
import { AppLog } from "../../utils/log"
import {
  changeGroupsRevisionKey,
  currentChangeGroups,
  resolveCurrentChangeGroups,
  summarizeChangeGroups,
} from "../../services/diff"
import {
  currentConversationFileChangeSource,
  mergeChangeGroups,
  reduceToolFileChangeGroups,
  resolveConversationFileChangeSource,
} from "../../utils/file-change-summary"
import { fileWorkbenchRevision, loadFileDirectory, selectedFileTarget } from "../../services/file-workbench"
import { cardTreeStore } from "../../store/card-tree"
import { RIGHT_DOCK_ENVIRONMENT_TOOL_CATALOG, type RightDockPanel } from "../RightDock"
import { conversationAgentRecordsForSource } from "../../store/conversation-agents"
import { isSubagentActivityRecord } from "../../utils/subagent-presentation"
import { isAgentActivityTerminalStatus } from "../../utils/agent-activity"
import { currentConversationDeliveryCount } from "../ProjectDeliveries"
import {
  errorMessage,
  type ProjectRuntimeToolShortcut,
  type ProjectRuntimeFileInformation,
  type ProjectRuntimeStatusPanelProps,
} from "./model"

export function createRuntimeProjections(options: {
  props: ProjectRuntimeStatusPanelProps
  dir: () => string
  runtimePanelOpen: () => boolean
  panelWarm: () => boolean
  canReadWorktrees: () => boolean
  ownsAuthority: (authority: ApiAuthority) => boolean
  ownsProject: (authority: ApiAuthority, directory: string, selectionEpoch: number) => boolean
}) {
  const { props, dir, runtimePanelOpen, panelWarm, canReadWorktrees, ownsAuthority, ownsProject } = options
  const deliveryCount = createMemo(() => (runtimePanelOpen() ? currentConversationDeliveryCount() : 0))
  const [acceptedFileCount, setAcceptedFileCount] = createSignal<{
    key: string
    count: number
  }>()
  const conversationSource = createMemo(() => (runtimePanelOpen() ? currentConversationFileChangeSource() : undefined))
  const agentChangeGroups = createMemo(() => {
    const source = conversationSource()
    return source ? reduceToolFileChangeGroups(source.inputs, source.facts, source.directory) : []
  })
  const persistedChangeGroups = createMemo(() => (runtimePanelOpen() ? currentChangeGroups() : []))
  const changeGroups = createMemo(() =>
    runtimePanelOpen() ? mergeChangeGroups([...agentChangeGroups(), ...persistedChangeGroups()]) : [],
  )
  const changeGroupsRequestKey = createMemo(() => {
    if (!runtimePanelOpen()) return false
    const groups = changeGroups()
    if (groups.length === 0) return false
    return JSON.stringify([
      captureApiAuthority().revision,
      boardStore.selectedSource?.kind,
      boardStore.selectedSource?.id,
      conversationSource()?.directory,
      activeTaskID(),
      changeGroupsRevisionKey(agentChangeGroups()),
      changeGroupsRevisionKey(persistedChangeGroups()),
    ])
  })
  const [resolvedChangeGroups] = createResource(changeGroupsRequestKey, async (key) => {
    const source = conversationSource()
    const authority = captureApiAuthority()
    const [agents, persisted] = await Promise.all([
      source ? resolveConversationFileChangeSource(source, authority) : Promise.resolve([]),
      resolveCurrentChangeGroups(),
    ])
    return {
      key,
      groups: mergeChangeGroups([...agents, ...persisted]),
    }
  })
  const visibleChangeGroups = createMemo(() => {
    if (!runtimePanelOpen()) return []
    const resolved = resolvedChangeGroups()
    return resolved?.key === changeGroupsRequestKey() ? resolved.groups : changeGroups()
  })
  const changeTotals = createMemo(() => summarizeChangeGroups(visibleChangeGroups()))
  const changedFileCount = createMemo(
    () => new Set(visibleChangeGroups().flatMap((group) => group.changes.map((change) => change.file))).size,
  )
  const hasLineChanges = () => {
    const totals = changeTotals()
    return totals.additions === null || totals.deletions === null || totals.additions > 0 || totals.deletions > 0
  }
  const requestSources = createMemo(() => {
    if (!runtimePanelOpen()) return []
    const attachments = boardStore.board?.task?.attachments
    return attachments?.map((attachment) => ({ ...attachment, type: "file" as const })) ?? []
  })
  const subagentRecords = createMemo(() =>
    runtimePanelOpen()
      ? conversationAgentRecordsForSource(boardStore.selectedSource).filter(isSubagentActivityRecord)
      : [],
  )
  const workingSubagentCount = createMemo(
    () =>
      subagentRecords().filter(
        (record) => record.status !== "unobserved" && !isAgentActivityTerminalStatus(record.status),
      ).length,
  )
  const doneSubagentCount = createMemo(
    () => subagentRecords().filter((record) => isAgentActivityTerminalStatus(record.status)).length,
  )
  const recordedSubagentCount = createMemo(
    () => subagentRecords().filter((record) => record.status === "unobserved").length,
  )
  const subagentConversationTarget = createMemo(
    () =>
      subagentRecords().find(
        (record) => record.status !== "unobserved" && !isAgentActivityTerminalStatus(record.status),
      ) ?? subagentRecords().at(-1),
  )
  const subagentSummaryLabel = createMemo(() => {
    const counts = [
      t("project_runtime.subagents_working", { count: formatNumber(workingSubagentCount()) }),
      t("project_runtime.subagents_done", { count: formatNumber(doneSubagentCount()) }),
    ]
    if (recordedSubagentCount()) {
      counts.push(t("project_runtime.subagents_recorded", { count: formatNumber(recordedSubagentCount()) }))
    }
    return `${t("project_runtime.subagents")}: ${counts.join(", ")}`
  })
  const hasGoalInformation = createMemo(() => {
    if (!runtimePanelOpen()) return false
    const goals = boardStore.board?.goals
    return Array.isArray(goals) && goals.length > 0
  })
  const taskScopeShortcuts = createMemo(() => {
    if (!runtimePanelOpen()) return []
    const board = boardStore.board
    const requirements = Array.isArray(board?.requirements) ? board.requirements : []
    const goals = Array.isArray(board?.goals) ? board.goals : []
    const passedRequirements = requirements.filter((item) => item?.acceptance?.accepted === true).length
    const passedGoals = goals.filter((item) => item?.acceptance?.accepted === true).length

    const shortcuts: ProjectRuntimeToolShortcut[] = []
    if (requirements.length > 0) {
      shortcuts.push({
        id: "requirements",
        label: t("right_dock.tool.requirements"),
        summary: `${formatNumber(passedRequirements)}/${formatNumber(requirements.length)}`,
        resource: false,
      })
    }
    if (goals.length > 0) {
      shortcuts.push({
        id: "goals",
        label: t("task_scope.goals"),
        summary: `${formatNumber(passedGoals)}/${formatNumber(goals.length)}`,
        resource: false,
      })
    }
    return shortcuts
  })
  const browserCanInspect = createMemo(() => {
    if (!runtimePanelOpen()) return false
    const read = props.taskBrowserPreview
    const scope = read.scope()
    return (
      !!scope &&
      scope.taskID === activeTaskID() &&
      scope.directory === dir().trim() &&
      (read.loading() || !!read.failure() || !!read.target()?.url?.trim())
    )
  })
  const browserReadSummary = () =>
    props.taskBrowserPreview.loading()
      ? t("common.loading")
      : props.taskBrowserPreview.retryable()
        ? t("browser_preview.target_read_status")
        : ""
  const fileScopeKey = (authority: ApiAuthority, selectionEpoch: number, directory: string) =>
    `${authority.revision}:${selectionEpoch}:${directory}`
  const fileInformationScope = createMemo(() => {
    const directory = dir().trim()
    if (!appStore.connected || (!runtimePanelOpen() && !panelWarm()) || !directory) return undefined
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return {
      directory,
      signal: controller.signal,
      refreshKey: fileWorkbenchRevision(),
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
    }
  })
  const [fileInformation] = createResource(
    fileInformationScope,
    async (scope): Promise<ProjectRuntimeFileInformation | undefined> => {
      const key = fileScopeKey(scope.authority, scope.selectionEpoch, scope.directory)
      try {
        const items = await loadFileDirectory("", scope, scope.signal)
        if (!ownsProject(scope.authority, scope.directory, scope.selectionEpoch) || scope !== fileInformationScope())
          return undefined
        setAcceptedFileCount({ key, count: items.length })
        return { status: "loaded", directory: scope.directory, count: items.length }
      } catch (error) {
        if (!ownsProject(scope.authority, scope.directory, scope.selectionEpoch) || scope !== fileInformationScope())
          return undefined
        setAcceptedFileCount((current) => (current?.key === key ? undefined : current))
        const message = errorMessage(error)
        AppLog.warn("ui", "Failed to load project Files information", {
          directory: scope.directory,
          error: message,
        })
        return { status: "failed", directory: scope.directory, error: message }
      }
    },
  )
  const filesHaveInformation = createMemo(() => {
    const scope = fileInformationScope()
    if (!scope || !ownsAuthority(scope.authority)) return false
    const key = fileScopeKey(scope.authority, scope.selectionEpoch, scope.directory)
    const retained = acceptedFileCount()
    if (fileInformation.loading) {
      return Boolean(retained && retained.key === key && retained.count > 0)
    }
    const information = fileInformation()
    if (information && information.directory === scope.directory) {
      return information.status === "loaded" && information.count > 0
    }
    return Boolean(retained && retained.key === key && retained.count > 0)
  })
  const resourceToolInformation = createMemo(() =>
    !runtimePanelOpen()
      ? new Set<RightDockPanel>()
      : new Set<RightDockPanel>([
          ...taskScopeShortcuts().map((shortcut) => shortcut.id),
          ...(deliveryCount() !== 0 ? (["deliveries"] as const) : []),
          ...(browserCanInspect() ? (["browser"] as const) : []),
          ...(changedFileCount() > 0 ? (["diff"] as const) : []),
          ...(filesHaveInformation() ? (["explorer"] as const) : []),
          ...(cardTreeStore.screenshotItems.length > 0 ? (["screenshots"] as const) : []),
          ...(selectedFileTarget() ? (["file"] as const) : []),
        ]),
  )
  const runtimeToolShortcuts = createMemo<ProjectRuntimeToolShortcut[]>(() => {
    const taskScopeByID = new Map(taskScopeShortcuts().map((shortcut) => [shortcut.id, shortcut]))
    return RIGHT_DOCK_ENVIRONMENT_TOOL_CATALOG.filter(
      (meta) => meta.id !== "goals" && resourceToolInformation().has(meta.id),
    ).map((meta) => {
      const taskScope = taskScopeByID.get(meta.id)
      return (
        taskScope ?? {
          id: meta.id,
          label: t(meta.labelKey),
          summary: meta.id === "deliveries" ? (deliveryCount()?.toLocaleString(localeTag()) ?? "") : "",
          resource: true,
        }
      )
    })
  })
  const taskInformationShortcuts = createMemo(() => runtimeToolShortcuts().filter((shortcut) => !shortcut.resource))
  const resourceToolShortcuts = createMemo(() => runtimeToolShortcuts().filter((shortcut) => shortcut.resource))
  const hasRuntimeResourceSections = createMemo(
    () =>
      hasGoalInformation() ||
      taskInformationShortcuts().length > 0 ||
      canReadWorktrees() ||
      resourceToolShortcuts().length > 0,
  )

  return {
    clearFileCount: () => setAcceptedFileCount(undefined),
    subagentConversationTarget,
    changeTotals,
    changedFileCount,
    hasLineChanges,
    requestSources,
    subagentRecords,
    workingSubagentCount,
    doneSubagentCount,
    recordedSubagentCount,
    subagentSummaryLabel,
    hasGoalInformation,
    browserReadSummary,
    taskInformationShortcuts,
    resourceToolShortcuts,
    hasRuntimeResourceSections,
  }
}
