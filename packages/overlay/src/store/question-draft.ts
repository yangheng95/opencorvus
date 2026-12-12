import { createStore, reconcile } from "solid-js/store"
import type { InteractionData } from "../components/InteractionCard"
import { captureApiAuthority, onAuthChange } from "../services/api-state"
import type { InteractionReplyEndpoint, InteractionReplyTarget } from "../services/interaction-reply"

interface QuestionDraft {
  selected: (string[] | undefined)[]
  customText: (string | undefined)[]
}

const empty: QuestionDraft = { selected: [], customText: [] }
const [drafts, setDrafts] = createStore<Record<string, QuestionDraft | undefined>>({})
onAuthChange(() => setDrafts(reconcile({})))

function draftKey(target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint) {
  return JSON.stringify([captureApiAuthority().revision, target.directory, endpoint, target.id])
}

/** Editors share the pending request across dialog, conversation and navigation. */
export function questionDraft(target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint) {
  const key = draftKey(target, endpoint)
  return {
    read: () => drafts[key] ?? empty,
    write(update: (previous: QuestionDraft) => QuestionDraft) {
      setDrafts(key, (previous) => {
        const next = update(previous ?? empty)
        return next.selected.some((values) => values?.length) || next.customText.some(Boolean) ? next : undefined
      })
    },
    clear: () => setDrafts(key, undefined),
  }
}

/** A missing card may just be off screen. Only retire explicit terminal records. */
export function retireResolvedQuestionDrafts(interactions: Iterable<InteractionData>, directory: string) {
  for (const interaction of interactions) {
    if (interaction.type !== "question" || interaction.status === "pending") continue
    const target = { id: interaction.id, directory: interaction.directory?.trim() || directory }
    setDrafts(draftKey(target, interaction.replyEndpoint ?? "interaction"), undefined)
  }
}
