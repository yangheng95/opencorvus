export type WorkItemCopyKind = "chat" | "task" | "mission"

export function resolveConversationWorkKind(input: {
  itemKind?: WorkItemCopyKind
  selectedSource?: { kind: "task" } | { kind: "session"; sessionKind?: string } | null
}): WorkItemCopyKind {
  if (input.itemKind === "mission" || input.itemKind === "task" || input.itemKind === "chat") {
    return input.itemKind
  }
  if (input.selectedSource?.kind === "task") return "task"
  if (input.selectedSource?.kind === "session" && input.selectedSource.sessionKind === "mission") {
    return "mission"
  }
  return "chat"
}

export function archivedWorkCopyKeys(kind: WorkItemCopyKind) {
  if (kind === "mission") {
    return {
      readonly: "work_ledger.archived_mission_readonly",
      composer: "work_ledger.archived_mission_composer",
      restore: "work_ledger.restore_mission",
      restoreError: "work_ledger.restore_mission_error",
      restoreErrorHint: "work_ledger.restore_mission_error_hint",
      selectionError: "work_ledger.selection_mission_error",
    } as const
  }
  if (kind === "task") {
    return {
      readonly: "work_ledger.archived_task_readonly",
      composer: "work_ledger.archived_task_readonly",
      restore: "work_ledger.restore_task",
      restoreError: "work_ledger.restore_task_error",
      restoreErrorHint: "work_ledger.restore_task_error_hint",
      selectionError: "work_ledger.selection_task_error",
    } as const
  }
  return {
    readonly: "work_ledger.archived_readonly",
    composer: "work_ledger.archived_readonly",
    restore: "work_ledger.restore",
    restoreError: "work_ledger.restore_error",
    restoreErrorHint: "work_ledger.restore_error_hint",
    selectionError: "work_ledger.selection_error",
  } as const
}
