// ── InteractionDialogHost ──
// Pops the oldest pending permission/question interaction into a dismissible
// overlay so the user never has to hunt for the answer surface inside the
// conversation timeline or task-scope panel. The inline <InteractionCard>
// still renders in both surfaces as the persistent record; replies funnel
// through the same services/interaction-reply mutex, so submitting in either
// surface is safe.
//
// Behavior:
//   • Reactively reads the card tree's normalized interaction-card parts,
//     picks the oldest pending interaction not already dismissed for this
//     overlay session.
//   • Reuses <InteractionCard> for the body — there is exactly one place that
//     renders an interaction (rule 8 / rule 9). Replies update the shared
//     current interaction projection, which closes the dialog once its
//     interaction leaves "pending".
//   • Esc / outside pointer interaction marks the current interaction id as
//     dismissed for the lifetime of the host (until status changes or a fresh id arrives),
//     letting the user fall back to the inline card without the popup
//     re-asserting itself for the same prompt.
//     Moving focus outside this non-modal dialog keeps the pending prompt visible.

import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import { cardTreeStore } from "../store/card-tree"
import { interactionReplyKey } from "../store/permission-draft"
import { currentTraceDirectory } from "../services/trace-directory"
import {
  collectDialogInteractions,
  pickDialogInteraction,
  pruneDismissedInteractions,
} from "../utils/interaction-dialog"
import { t } from "../utils/i18n"
import { InteractionCard, type InteractionData } from "./InteractionCard"
import { Dialog } from "./ui/Dialog"

const [activeDialogID, setActiveDialogID] = createSignal<string | null>(null)

/** Reactive ID of the pending interaction currently displayed in the overlay dialog. */
export function activeDialogInteractionID(): string | null {
  return activeDialogID()
}

export function InteractionDialogHost(props: { deferred: boolean }) {
  const [dismissed, setDismissed] = createSignal<ReadonlySet<string>>(new Set())

  const interactions = createMemo<InteractionData[]>(
    () => collectDialogInteractions(cardTreeStore.cards) as InteractionData[],
  )

  createEffect(() => {
    const list = interactions()
    const currentDismissed = untrack(dismissed)
    const pruned = pruneDismissedInteractions(currentDismissed, list)
    if (pruned !== currentDismissed) setDismissed(pruned)
  })

  const current = createMemo<InteractionData | null>(() => pickDialogInteraction(interactions(), dismissed()))

  const titleText = (it: InteractionData) => {
    return it.type === "permission" ? t("interaction.icon.permission") : t("interaction.icon.question")
  }

  // Keep the focus scope alive while the controlled open state changes.
  const visible = () => props.deferred ? null : current()
  const visibleKey = createMemo(() => {
    const it = visible()
    return it && interactionReplyKey(
      { id: it.id, directory: it.directory?.trim() || currentTraceDirectory() },
      it.replyEndpoint ?? "interaction",
    )
  })
  let previousVisibleKey: string | null = null
  createEffect(() => {
    const nextKey = visibleKey() ?? null
    const switchedWhileOpen = Boolean(previousVisibleKey && nextKey && previousVisibleKey !== nextKey)
    previousVisibleKey = nextKey
    setActiveDialogID(visible()?.id ?? null)
    if (!switchedWhileOpen) return
    const restoreStackedCardFocus = () => {
      if ((visibleKey() ?? null) !== nextKey) return
      const dialog = document.getElementById("interactionDialog")
      if (!dialog?.isConnected) return
      const active = document.activeElement
      if (
        active &&
        active !== document.body &&
        active !== document.documentElement &&
        active.isConnected &&
        dialog.contains(active)
      ) {
        return
      }
      const card = dialog.querySelector<HTMLElement>(".interaction-card")
      if (!card?.isConnected) return
      const preferred = visible()?.type === "permission" ? card : undefined
      if (preferred?.isConnected) {
        preferred.focus({ preventScroll: true })
        return
      }
      const focusable = card.querySelector<HTMLElement>(
        'textarea:not(:disabled), input:not(:disabled):not([type="hidden"]), button:not(:disabled):not([aria-disabled="true"]), [tabindex="0"]',
      )
      if (focusable?.isConnected && focusable.getClientRects().length > 0) {
        focusable.focus({ preventScroll: true })
      } else {
        card.focus({ preventScroll: true })
      }
    }
    queueMicrotask(restoreStackedCardFocus)
    window.requestAnimationFrame(restoreStackedCardFocus)
  })
  onCleanup(() => {
    setActiveDialogID(null)
  })
  return (
    <Dialog
      id="interactionDialog"
      open={Boolean(visible())}
      backdropClose={true}
      modal={true}
      overlayClass="interaction-dialog-backdrop"
      title={<Show when={visible()}>{it => <span>{titleText(it())}</span>}</Show>}
      formClass="interaction-dialog-form"
      onOpenAutoFocus={(event) => {
        if (visible()?.type !== "permission") return
        event.preventDefault()
        const card = document.querySelector<HTMLElement>("#interactionDialog .interaction-card")
        card?.focus({ preventScroll: true })
      }}
      initialFocusTarget={
        visible()?.type === "permission"
          ? () => document.querySelector<HTMLElement>("#interactionDialog .interaction-card")
          : undefined
      }
      onClose={() => {
        const it = visible()
        if (it) setDismissed(prev => new Set(prev).add(it.id))
      }}
    >
      <Show when={visibleKey()} keyed>
        {(_key) => (
          <InteractionCard
            interaction={visible()!}
            surface="dialog"
            pending={interactions().filter(item => !dismissed().has(item.id))}
          />
        )}
      </Show>
    </Dialog>
  )
}
