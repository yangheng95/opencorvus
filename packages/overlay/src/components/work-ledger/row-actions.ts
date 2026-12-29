import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import {
  type WorkLedgerItemRow,
  setWorkLedgerItemPinned, workLedgerActionFailureText, workLedgerProject, workLedgerTaskCanStop,
  conversationStopTarget, ownsConversationStop,
} from "../../services/work-ledger"
import { showAppDialog } from "../../services/app-dialog"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { t } from "../../utils/i18n"
import {
  type WorkLedgerProps, type WorkLedgerRenamePresentation, type WorkLedgerController, rowTitle,
  projectDisplayName, kindLabel, missionHasVisibleStoppableTask,
} from "./model"

export function ledgerActions(
  props: WorkLedgerProps,
  reload: WorkLedgerController["reload"],
  resolveDisplayTitle?: (row: WorkLedgerItemRow) => string | undefined,
) {
  const displayRowTitle = (current: WorkLedgerItemRow): string => {
    const resolved = resolveDisplayTitle?.(current)?.trim()
    if (resolved) return resolved
    const base = rowTitle(current)
    const disambiguator = "disambiguator" in current ? current.disambiguator?.trim() : ""
    return disambiguator ? `${base} (${disambiguator})` : base
  }
  const createRowActions: WorkLedgerController["createRowActions"] = (row, getMainButton, closeMenu) => {
    const [busy, setBusy] = createSignal(false)

    const canStop = () => {
      const current = row()
      if (current.kind === "mission") return current.interruptible && !missionHasVisibleStoppableTask(current)
      if (current.kind === "task") return workLedgerTaskCanStop(current)
      return !!conversationStopTarget(current)
    }

    let actionGeneration = 0
    createEffect(() => {
      captureApiAuthority()
      row()
      actionGeneration += 1
      setBusy(false)
      closeMenu()
    })
    onCleanup(() => {
      actionGeneration += 1
    })

    async function runAction(actionName: string, action: () => void | Promise<void>) {
      if (busy()) return
      const authority = captureApiAuthority()
      const generation = ++actionGeneration
      const current = row()
      const ownsAction = () => generation === actionGeneration && isApiAuthorityCurrent(authority) && row() === current
      setBusy(true)
      try {
        await action()
        if (!ownsAction()) return
        void reload()
      } catch (error) {
        if (!ownsAction() || error instanceof ApiAuthorityChangedError) return
        const details = formatErrorDetails(error)
        reportError({
          id: `work-ledger:${current.kind}:${actionName}:${current.id}`,
          title: t("common.error"),
          message: error instanceof Error ? error.message : String(error),
          details,
        })
        await showAppDialog({
          ...workLedgerActionFailureText(actionName, error, rowTitle(current)),
          details,
          kind: "error",
          openingGuard: ownsAction,
          returnFocusTarget: () => ownsAction() ? getMainButton() ?? null : null,
        }).catch((cause) => {
          if (ownsAction()) reportError({ title: t("common.error"), details: formatErrorDetails(cause) })
        })
      } finally {
        if (ownsAction()) setBusy(false)
      }
    }

    function renameCurrentRow() {
      return runAction("rename", () => {
        const current = row()
        const authority = captureApiAuthority()
        const ownsTarget = () => isApiAuthorityCurrent(authority) && row().id === current.id &&
          row().kind === current.kind && row().directory === current.directory
        const presentation: WorkLedgerRenamePresentation = {
          openingGuard: () => ownsTarget() && getMainButton()?.isConnected === true,
          returnFocusTarget: () => ownsTarget() ? getMainButton() ?? null : null,
        }
        if (current.kind === "task") return props.onRenameTask(current, presentation)
        if (current.kind === "mission") return props.onRenameMission(current, presentation)
        return props.onRenameChat(current, presentation)
      })
    }

    const chatStop = createMemo(() => {
      const current = row()
      return current.kind === "chat" ? conversationStopTarget(current) : undefined
    }, undefined, {
      equals: (previous, next) => previous === next || !!previous && !!next && ownsConversationStop(previous, row()),
    })
    const confirmationScope = createMemo(() => {
      const target = chatStop()
      if (!target) return
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      return { target, signal: controller.signal }
    })

    async function confirmAndStopCurrentRow(): Promise<void> {
      const current = row()
      const authority = captureApiAuthority()
      const confirmationScopeAtOpen = confirmationScope()
      const target = confirmationScopeAtOpen?.target
      if (current.kind === "chat" && !target) return
      const background = target?.stopKind === "background"
      const { id, kind, directory } = current
      const ownsTarget = () => isApiAuthorityCurrent(authority) && row().id === id &&
        row().kind === kind && row().directory === directory && confirmationScopeAtOpen === confirmationScope()
      const description = t(background ? "coding_assistant.background_stop_confirm.message"
        : "work_ledger.stop_confirm.message", { title: displayRowTitle(current) })
      const project = projectDisplayName({
        directory: current.directory,
        project: workLedgerProject(current.directory),
      })
      const projectContext = [project, current.directory].filter(Boolean).join("\n")
      const confirmation = await showAppDialog({
        signal: confirmationScopeAtOpen?.signal,
        title: background ? t("coding_assistant.background_stop_confirm.title")
          : t("work_ledger.stop_confirm.title", { kind: kindLabel(current) }),
        message: [description, projectContext].join("\n\n"),
        cancel: true,
        okLabel: t(background ? "coding_assistant.background_stop_confirm.action" : "work_ledger.stop_confirm.action"),
        okTone: "danger",
        openingGuard: () => ownsTarget() && canStop(),
        returnFocusTarget: () => ownsTarget() ? getMainButton() ?? null : null,
      })
      if (
        !ownsTarget() ||
        !confirmation.confirmed ||
        !canStop()
      )
        return
      if (current.kind === "mission") return props.onAbortMission(current)
      if (current.kind === "chat") return props.onStopChat(target!)
      return props.onCancelTask(current)
    }

    return {
      busy,
      canStop,
      canFork: () => Boolean(props.onForkChat),
      stop: () => runAction("stop", confirmAndStopCurrentRow),
      rename: renameCurrentRow,
      download: () => runAction("download", () => {
        const current = row()
        if (current.kind === "mission") return props.onDownloadMission(current)
        if (current.kind === "task") return props.onDownloadTask(current)
      }),
      fork: (isolation) => runAction(isolation === "shared" ? "fork" : "fork-worktree", () => {
        const current = row()
        if (current.kind === "chat") return props.onForkChat?.(current, isolation)
      }),
      togglePin: () => runAction("pin", () => setWorkLedgerItemPinned({ row: row(), pinned: !row().pinned })),
      archive: () => {
        const mainBtn = getMainButton()
        const rowEl = mainBtn?.closest<HTMLElement>('[data-ui="work-ledger-row"]')
        const archivedKey = rowEl?.dataset.rowKey
        const scroll = mainBtn?.closest<HTMLElement>("#workLedgerProjectsScroll") ?? document.getElementById("workLedgerProjectsScroll")
        const allRowButtons = scroll
          ? Array.from(scroll.querySelectorAll<HTMLElement>('[data-ui="work-ledger-row"] .work-row-main'))
          : []
        const currentIndex = mainBtn ? allRowButtons.indexOf(mainBtn) : -1
        const preferredKeys: string[] = []
        if (currentIndex >= 0) {
          for (let i = currentIndex + 1; i < allRowButtons.length; i++) {
            const key = allRowButtons[i]?.closest<HTMLElement>('[data-ui="work-ledger-row"]')?.dataset.rowKey
            if (key && key !== archivedKey) preferredKeys.push(key)
          }
          for (let i = currentIndex - 1; i >= 0; i--) {
            const key = allRowButtons[i]?.closest<HTMLElement>('[data-ui="work-ledger-row"]')?.dataset.rowKey
            if (key && key !== archivedKey) preferredKeys.push(key)
          }
        }
        const projectGroup = rowEl?.closest<HTMLElement>(".work-ledger-project-group")
        const projectHeading = projectGroup?.querySelector<HTMLButtonElement>("button:not(.work-row-main)") ?? null
        const authority = captureApiAuthority()
        return runAction("archive", async () => {
          const current = row()
          if (current.kind === "mission") await props.onArchiveMission(current, displayRowTitle(current))
          else if (current.kind === "chat") await props.onArchiveChat(current)
          else await props.onArchiveTask(current)
          const restoreFocus = (remainingFrames: number) => {
            if (!isApiAuthorityCurrent(authority)) return
            const active = document.activeElement
            const lostFocus =
              !active ||
              active === document.body ||
              !active.isConnected ||
              (rowEl != null && rowEl.contains(active))
            if (!lostFocus) return
            const container = document.getElementById("workLedgerProjectsScroll")
            if (archivedKey && container?.querySelector(`[data-ui="work-ledger-row"][data-row-key="${CSS.escape(archivedKey)}"]`)) {
              if (remainingFrames > 0) {
                requestAnimationFrame(() => restoreFocus(remainingFrames - 1))
                return
              }
            }
            const focusIfUsable = (el: HTMLElement | null | undefined): boolean => {
              if (
                el?.isConnected &&
                el.getClientRects().length > 0 &&
                !el.closest('[hidden], [inert], [aria-hidden="true"]')
              ) {
                el.focus({ preventScroll: true })
                return document.activeElement === el
              }
              return false
            }
            if (container) {
              for (const key of preferredKeys) {
                const candidate = container.querySelector<HTMLButtonElement>(
                  `[data-ui="work-ledger-row"][data-row-key="${CSS.escape(key)}"] .work-row-main`,
                )
                if (focusIfUsable(candidate)) return
              }
              const anyRow = Array.from(
                container.querySelectorAll<HTMLButtonElement>('[data-ui="work-ledger-row"] .work-row-main'),
              ).find((btn) => {
                const key = btn.closest<HTMLElement>('[data-ui="work-ledger-row"]')?.dataset.rowKey
                return !archivedKey || key !== archivedKey
              })
              if (focusIfUsable(anyRow)) return
            }
            if (focusIfUsable(projectHeading)) return
            const fallback = document.querySelector<HTMLElement>('[data-ui="work-ledger-new-chat"]')
            focusIfUsable(fallback)
          }
          requestAnimationFrame(() => restoreFocus(24))
        })
      },
    }
  }
  return createRowActions
}
