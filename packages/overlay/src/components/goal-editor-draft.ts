import type { ComposerDraftRevision } from "../services/composer-draft"

export type GoalCreationDraft = {
  scope: string
  objective: string
  objectiveEdited: boolean
  revision?: ComposerDraftRevision
  tokens: string
  turns: string
  budgetOptionsOpen: boolean
}

export function goalCreationDraftScope(input: {
  authorityRevision: number
  selectionEpoch?: number
  sourceKey?: string
  currentGoalID?: string
  composerDraftKey?: string
}): string {
  return JSON.stringify([
    input.authorityRevision,
    input.selectionEpoch,
    input.sourceKey,
    input.currentGoalID,
    input.composerDraftKey,
  ])
}

/**
 * Reconcile the Create Goal draft when opening the modal.
 * Preserves user-authored objective and budget inputs across ordinary composer
 * draft edits within the same owner scope, while syncing untouched objectives
 * with the current composer text.
 */
export function reconcileGoalCreationDraft(input: {
  current: GoalCreationDraft | undefined
  scope: string
  composerText: string
  composerRevision?: ComposerDraftRevision
}): GoalCreationDraft {
  const { current, scope, composerText, composerRevision } = input
  if (!current || current.scope !== scope) {
    return {
      scope,
      objective: composerText,
      objectiveEdited: false,
      revision: composerRevision,
      tokens: "",
      turns: "",
      budgetOptionsOpen: false,
    }
  }
  if (!current.objectiveEdited) {
    return {
      ...current,
      objective: composerText,
      revision: composerRevision,
    }
  }
  return current
}

export function updateGoalCreationDraft(
  current: GoalCreationDraft | undefined,
  fields: Partial<Pick<GoalCreationDraft, "objective" | "tokens" | "turns" | "budgetOptionsOpen">>,
): GoalCreationDraft | undefined {
  if (!current) return undefined
  return {
    ...current,
    ...fields,
    ...(fields.objective !== undefined ? { objectiveEdited: true } : {}),
  }
}
