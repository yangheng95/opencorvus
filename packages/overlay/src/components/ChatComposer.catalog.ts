import { settingsStore } from "../store/settings"
import { conversationExperienceFromProductPillar } from "@opencorvus-ai/transport-protocol"
import type { ConversationExperience } from "../store/conversation-session"
import { projectDirectoryKey } from "../utils/project-directory"
import { createSignal, createMemo, createEffect, on, onCleanup, untrack } from "solid-js"
import { t } from "../utils/i18n"
import { expertSquadDescription } from "../utils/expert-squad-description"
import { builtinSkillDescription, builtinSkillSearchTerms } from "../utils/builtin-skill-description"
import { missionSkillDescription } from "../utils/mission-skill-description"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { boardStore } from "../store/board"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { fileEditorReserved } from "../services/file-workbench"
import {
  DraftPersistenceError, composerDraftText, draftStorageUpgrade, normalizeComposerDraftKey, setComposerDraft,
} from "../services/composer-draft"
import { appStore } from "../store/app"
import { currentProjectConfigRequestOptions, patchConfig } from "../services/config"
import {
  composerRunControlState, parallelismConfigPatch, questionExpiryConfigPatch,
} from "../services/composer-run-controls"
import {
  applyComposerMentionOption, composerMentionAtomicCaret, composerMentionAtomicEdit,
  composerMentionAtomicNavigation, composerMentionAtomicSelection, composerMentionDirectiveRanges,
  ComposerMentionDirectiveError, composerMentionOptions, composerMentionPresentationSegments,
  composerMentionQueryKey, findComposerMentionQuery, type ComposerMentionCatalog,
  type ComposerMentionEntity, type ComposerMentionOption,
} from "../services/composer-mention"
import { shouldResetComposerExpertSquadSearch } from "../services/composer-expert-squad-catalog"
import {
  applyComposerSlashOption,
  buildComposerSlashOptions,
  ComposerCommandError,
  composerSlashQueryKey,
  filterComposerSlashOptions,
  findComposerSlashQuery,
  formatComposerCommandError,
  loadServerSlashCommands,
  type ComposerSlashOption,
  type ServerSlashCommand,
} from "../services/composer-command"
import { activeProjectDirectory } from "../services/project-directory"
import { composerSlashCatalogRevision } from "../services/composer-slash-refresh"
import { type ChatComposerProps } from "./ChatComposer.contract"

type SlashTarget = { directory: string; experience: ConversationExperience }

export function createServerSlashCatalog(
  currentTarget: () => SlashTarget | undefined,
  load: typeof loadServerSlashCommands = loadServerSlashCommands,
) {
  const [commands, setCommands] = createSignal<ServerSlashCommand[]>([])
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string>()
  let slashLoadGeneration = 0
  let scope: { revision: number; target?: SlashTarget; reload: number; catalog: number } | undefined
  let wasOpen = false
  let pending = false

  async function sync(open: boolean, reload: number) {
    const authority = captureApiAuthority()
    const target = currentTarget()
    const matches = (other?: SlashTarget) =>
      target?.directory === other?.directory && target?.experience === other?.experience
    const catalog = composerSlashCatalogRevision()
    const changed = scope?.revision !== authority.revision || !matches(scope.target) ||
      scope.reload !== reload || scope.catalog !== catalog
    const justOpened = open && !wasOpen
    wasOpen = open
    if (changed) {
      scope = { revision: authority.revision, target, reload, catalog }
      ++slashLoadGeneration
      pending = false
      setCommands([])
      setLoading(false)
      setError(undefined)
    }
    if (!target?.directory || !open || pending || !(changed || justOpened)) return

    const generation = ++slashLoadGeneration
    const owns = () => generation === slashLoadGeneration && isApiAuthorityCurrent(authority) &&
      matches(currentTarget())
    pending = true
    setLoading(untrack(commands).length === 0 || Boolean(untrack(error)))
    setError(undefined)
    try {
      const result = await untrack(() => load(target.directory, target.experience, authority))
      if (owns()) setCommands(result)
    } catch (cause) {
      if (owns()) setError(cause instanceof Error && cause.message ? cause.message : String(cause))
    } finally {
      if (owns()) {
        pending = false
        setLoading(false)
      }
    }
  }

  return { commands, loading, error, sync, dispose: () => { ++slashLoadGeneration } }
}

export function createComposerCatalog(props: ChatComposerProps) {
  const elements: {
    textareaRef?: HTMLTextAreaElement
    mentionPresentationRef?: HTMLDivElement
    formRef?: HTMLFormElement
  } = {}

  const busy = () => props.stopAction !== undefined
  const composerEnabled = createMemo(() => props.availability === "ready" && !draftStorageUpgrade())
  const composerContext = createMemo(() => props.conversationActive
    ? props.activeComposerContext
    : { kind: props.composerIntent.conversationTarget, productPillar: props.composerIntent.productPillar })

  const [text, setText] = createSignal("")
  let loadedDraftKey: string | null = null

  const [focused, setFocused] = createSignal(false)
  const [caretPosition, setCaretPosition] = createSignal(0)
  const [dismissedMentionQueryKey, setDismissedMentionQueryKey] = createSignal("")
  const [highlightedMentionKey, setHighlightedMentionKey] = createSignal("")
  const [dismissedSlashQueryKey, setDismissedSlashQueryKey] = createSignal("")
  const [highlightedSlashKey, setHighlightedSlashKey] = createSignal("")
  const [slashReloadRevision, setSlashReloadRevision] = createSignal(0)

  const [savingRunControl, setSavingRunControl] = createSignal<"parallelism" | "questionExpiry" | null>(null)
  const [parallelismFailure, setParallelismFailure] = createSignal<{ cause: unknown }>()
  createEffect(
    on(
      () => [captureApiAuthority().revision, boardStore.selectEpoch],
      () => {
        setSavingRunControl(null)
        setParallelismFailure(undefined)
      },
    ),
  )

  const runControlState = createMemo(() => {
    const directory = settingsStore.directory.trim()
    const writable = composerEnabled() && !busy() && !boardStore.taskSwitching && appStore.connected &&
      !!appStore.config && !appStore.configLoadIssues.some(issue => issue.resource === "config") &&
      !!directory && projectDirectoryKey(directory) === projectDirectoryKey(activeProjectDirectory())
    return { ...composerRunControlState(appStore.config), writable }
  })
  const mentionCatalog = createMemo<ComposerMentionCatalog>(() => ({
    categories: [
      {
        kind: "skill",
        label: t("chat.mention.category_skill"),
        description: t("chat.mention.category_skill_description"),
      },
      {
        kind: "mission-skill",
        label: t("mission_skill.label"),
        description: t("chat.mention.category_mission_skill_description"),
      },
      {
        kind: "squad",
        label: t("chat.mention.category_squad"),
        description: t("chat.mention.category_squad_description"),
      },
    ],
    skills: props.skills.map(
      (skill): ComposerMentionEntity => ({
        kind: "skill",
        id: skill.name,
        label: skill.name,
        description: builtinSkillDescription(skill).text,
        sourceDescription: builtinSkillSearchTerms(skill).join(" "),
      }),
    ),
    missionSkills: props.missionSkills.map(
      (skill): ComposerMentionEntity => ({
        kind: "mission-skill",
        id: skill.name,
        label: skill.name,
        description: missionSkillDescription(skill),
        sourceDescription: skill.description,
      }),
    ),
    squadSearch: props.expertSquadSearch,
    squads: props.expertSquads.map(
      (squad): ComposerMentionEntity => ({
        kind: "squad",
        id: squad.id,
        label: squad.name,
        description: expertSquadDescription(squad),
      }),
    ),
  }))
  const activeMentionQuery = createMemo(() => {
    if (!focused() || !composerEnabled() || busy()) return null
    return findComposerMentionQuery(text(), caretPosition())
  })
  const activeSquadMentionQuery = createMemo(() => {
    const mention = activeMentionQuery()
    return mention && (mention.stage === "category" || mention.kind === "squad") ? mention : null
  })
  const squadMentionLoading = () => {
    const mention = activeSquadMentionQuery()
    return Boolean(mention && (
      props.expertSquadSearch.status === "pending" || props.expertSquadSearch.query !== mention.query.trim()
    ))
  }
  createEffect<{ key: string; query: string }>(
    (previous) => {
      const mention = activeSquadMentionQuery()
      if (!mention) {
        if (shouldResetComposerExpertSquadSearch(previous.query, untrack(() => props.expertSquadSearch))) {
          const selectedExpertSquadIDs = composerMentionDirectiveRanges(untrack(text))
            .filter((directive) => directive.kind === "squad")
            .map((directive) => directive.value)
          props.onExpertSquadQuery?.("", selectedExpertSquadIDs)
        }
        return { key: "", query: "" }
      }
      const query = mention.query
      const key = JSON.stringify([props.referenceCatalogKey, query])
      if (key !== previous.key) {
        const selectedExpertSquadIDs = composerMentionDirectiveRanges(text())
          .filter((directive) => directive.kind === "squad")
          .map((directive) => directive.value)
        props.onExpertSquadQuery?.(query, selectedExpertSquadIDs)
      }
      return { key, query }
    },
    { key: "", query: "" },
  )
  const activeMentionOptions = createMemo(() => {
    const query = activeMentionQuery()
    return query ? composerMentionOptions(query, mentionCatalog()) : []
  })
  const mentionMenuOpen = createMemo(() => {
    const query = activeMentionQuery()
    if (!query || composerMentionQueryKey(query) === dismissedMentionQueryKey()) return false
    return true
  })
  const selectedMentionOption = createMemo<ComposerMentionOption | null>(() => {
    const options = activeMentionOptions()
    return (
      options.find((option) => option.key === highlightedMentionKey() && !option.disabled) ??
      options.find((option) => !option.disabled) ??
      null
    )
  })
  const mentionPresentation = createMemo(() => composerMentionPresentationSegments(text()))
  const hasMentionPresentation = createMemo(() => mentionPresentation().some((segment) => segment.kind !== undefined))

  const slashTarget = createMemo(() => {
    const context = composerContext()
    if (context?.kind !== "chat" || !context.productPillar) return
    return {
      directory: props.sessionInbox?.directory?.trim() || activeProjectDirectory().trim(),
      experience: conversationExperienceFromProductPillar(context.productPillar),
    }
  })
  const activeSlashQuery = createMemo(() => {
    if (!focused() || !composerEnabled() || busy() || mentionMenuOpen()) return null
    return findComposerSlashQuery(text(), caretPosition())
  })
  const slash = createServerSlashCatalog(slashTarget)
  const { commands: serverSlashCommands, loading: slashCatalogLoading, error: slashCatalogError } = slash
  createEffect(() => { void slash.sync(Boolean(activeSlashQuery()), slashReloadRevision()) })
  onCleanup(slash.dispose)

  const localSlashOptions = createMemo(() => {
    const items: Array<{ name: "goal" | "side" | "fork" | "compact"; description: string; argumentHint?: string }> = []
    if (props.onGoal) {
      items.push({ name: "goal", description: t("chat.command.local_goal") })
    }
    if (props.onSideChat) {
      items.push({ name: "side", description: t("chat.command.local_side") })
    }
    if (props.onForkConversation) {
      items.push({ name: "fork", description: t("chat.command.local_fork") })
    }
    if (props.onCompactConversation) {
      items.push({ name: "compact", description: t("chat.command.local_compact") })
    }
    return items
  })
  const slashMenuOpen = createMemo(() => {
    const query = activeSlashQuery()
    return !!query && composerSlashQueryKey(query) !== dismissedSlashQueryKey() &&
      (!!slashTarget()?.directory || localSlashOptions().length > 0)
  })
  const allSlashOptions = createMemo(() =>
    buildComposerSlashOptions({
      local: localSlashOptions(),
      server: serverSlashCommands(),
    }),
  )
  const activeSlashOptions = createMemo(() => {
    const query = activeSlashQuery()
    return query ? filterComposerSlashOptions(query.query, allSlashOptions()) : []
  })
  const selectedSlashOption = createMemo<ComposerSlashOption | null>(() => {
    const options = activeSlashOptions()
    return options.find((option) => option.key === highlightedSlashKey()) ?? options[0] ?? null
  })

  function resetSlashInteraction(): void {
    setDismissedSlashQueryKey("")
    setHighlightedSlashKey("")
  }

  function retrySlashCommands(): void {
    setSlashReloadRevision((value) => value + 1)
  }

  function selectSlashOption(option: ComposerSlashOption): void {
    const query = activeSlashQuery()
    if (!query) return
    const inserted = applyComposerSlashOption(text(), query, option)
    writeDraftText(inserted.text)
    setCaretPosition(inserted.caret)
    resetSlashInteraction()
    elements.textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
    queueMicrotask(() => {
      elements.textareaRef?.focus()
      elements.textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
    })
  }

  function moveSlashHighlight(delta: number): void {
    const options = activeSlashOptions()
    if (options.length === 0) return
    const current = selectedSlashOption()
    const currentIndex = current ? options.findIndex((option) => option.key === current.key) : 0
    const nextIndex = (currentIndex + delta + options.length) % options.length
    setHighlightedSlashKey(options[nextIndex]!.key)
  }

  async function saveRunControl(owner: "parallelism" | "questionExpiry", diff: Record<string, unknown>) {
    if (!runControlState().writable || savingRunControl()) return
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = activeProjectDirectory()
    const owns = () =>
      isApiAuthorityCurrent(authority) &&
      boardStore.selectEpoch === selectionEpoch &&
      activeProjectDirectory() === directory
    setSavingRunControl(owner)
    setParallelismFailure(undefined)
    try {
      await patchConfig(diff, { ...currentProjectConfigRequestOptions(), authority, ownsResponse: owns })
    } catch (error) {
      if (!owns()) return
      if (owner === "parallelism") setParallelismFailure({ cause: error })
      reportError({
        id: `composer-run-control:${owner}`,
        title: t("chat.run_control_save_failed"),
        message: submitErrorMessage(error),
        details: formatErrorDetails(error),
      })
    } finally {
      if (owns()) setSavingRunControl(null)
    }
  }

  function setQuestionExpiry(enabled: boolean) {
    const current = runControlState().questionExpiry
    if (current === null || current === enabled) return
    void saveRunControl("questionExpiry", questionExpiryConfigPatch(enabled))
  }

  function setParallelism(value: number) {
    const current = runControlState().parallelism
    if (current === null || current === value) return
    void saveRunControl("parallelism", parallelismConfigPatch(value))
  }

  function writeText(next: string): void {
    setText(next)
    if (elements.textareaRef && elements.textareaRef.value !== next) elements.textareaRef.value = next
    queueMicrotask(syncMentionPresentationScroll)
  }

  function syncMentionPresentationScroll(): void {
    if (!elements.textareaRef || !elements.mentionPresentationRef) return
    elements.mentionPresentationRef.scrollTop = elements.textareaRef.scrollTop
    elements.mentionPresentationRef.scrollLeft = elements.textareaRef.scrollLeft
  }

  function writeDraftText(next: string): void {
    if (fileEditorReserved()) return
    const key = normalizeComposerDraftKey(props.draftKey)
    if (key) setComposerDraft(key, next, props.composerIntent)
    writeText(next)
  }

  function resetMentionInteraction(): void {
    setDismissedMentionQueryKey("")
    setHighlightedMentionKey("")
  }

  function updateCaretFromTextarea(): void {
    if (!elements.textareaRef) {
      setCaretPosition(text().length)
      return
    }
    const start = elements.textareaRef.selectionStart ?? text().length
    const end = elements.textareaRef.selectionEnd ?? start
    if (start !== end) {
      const selection = composerMentionAtomicSelection(text(), start, end)
      if (selection.start !== start || selection.end !== end) {
        elements.textareaRef.setSelectionRange(selection.start, selection.end)
      }
      setCaretPosition(selection.start)
      return
    }
    const atomicCaret = composerMentionAtomicCaret(text(), start, "nearest")
    if (atomicCaret !== start) elements.textareaRef.setSelectionRange(atomicCaret, atomicCaret)
    setCaretPosition(atomicCaret)
  }

  function applyAtomicMentionEdit(key: "Backspace" | "Delete"): boolean {
    if (!elements.textareaRef) return false
    const edit = composerMentionAtomicEdit(
      text(),
      elements.textareaRef.selectionStart ?? text().length,
      elements.textareaRef.selectionEnd ?? text().length,
      key,
    )
    if (!edit) return false
    writeDraftText(edit.text)
    setCaretPosition(edit.caret)
    resetMentionInteraction()
    queueMicrotask(() => elements.textareaRef?.setSelectionRange(edit.caret, edit.caret))
    return true
  }

  function applyAtomicMentionNavigation(direction: "left" | "right"): boolean {
    if (!elements.textareaRef) return false
    const start = elements.textareaRef.selectionStart ?? text().length
    const end = elements.textareaRef.selectionEnd ?? start
    if (start !== end) return false
    const caret = composerMentionAtomicNavigation(text(), start, direction)
    if (caret === null) return false
    setCaretPosition(caret)
    elements.textareaRef.setSelectionRange(caret, caret)
    return true
  }

  function selectMentionOption(option: ComposerMentionOption): void {
    if (option.disabled) return
    const query = activeMentionQuery()
    if (!query) return
    const inserted = applyComposerMentionOption(text(), query, option)
    writeDraftText(inserted.text)
    setCaretPosition(inserted.caret)
    resetMentionInteraction()
    elements.textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
    queueMicrotask(() => {
      elements.textareaRef?.focus()
      elements.textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
    })
  }

  function moveMentionHighlight(delta: number): void {
    const options = activeMentionOptions()
    if (options.length === 0) return
    const current = selectedMentionOption()
    const enabledOptions = options.filter((option) => !option.disabled)
    if (enabledOptions.length === 0) return
    const currentIndex = current ? enabledOptions.findIndex((option) => option.key === current.key) : 0
    const nextIndex = (currentIndex + delta + enabledOptions.length) % enabledOptions.length
    setHighlightedMentionKey(enabledOptions[nextIndex]!.key)
  }

  createEffect(() => {
    const key = normalizeComposerDraftKey(props.draftKey)
    const draft = key ? composerDraftText(key) : ""
    const currentText = untrack(text)
    if (loadedDraftKey === key && draft === currentText) return
    loadedDraftKey = key
    writeText(draft)
  })

  function submitErrorMessage(error: unknown): string {
    if (error instanceof DraftPersistenceError) return t("chat.draft_storage_failed")
    if (error instanceof ComposerCommandError) return formatComposerCommandError(error)
    if (error instanceof ComposerMentionDirectiveError) {
      if (error.code === "malformed_reference") return t("chat.mention.error_malformed_reference")
      if (error.code === "unknown_skill") return t("chat.mention.error_unknown_skill", { name: error.entity })
      if (error.code === "unknown_mission_skill") {
        return t("chat.mention.error_unknown_mission_skill", {
          missionSkill: t("mission_skill.label"),
          name: error.entity,
        })
      }
      if (error.code === "unknown_squad") return t("chat.mention.error_unknown_squad", { name: error.entity })
      return error.entity
    }
    if (error instanceof Error && error.message) return error.message
    return String(error)
  }

  return {
    busy, text, composerEnabled, composerContext, mentionMenuOpen, focused, updateCaretFromTextarea, writeDraftText,
    mentionCatalog, writeText, setCaretPosition, resetMentionInteraction, activeMentionQuery,
    moveMentionHighlight, selectedMentionOption, selectMentionOption, setDismissedMentionQueryKey,
    slashMenuOpen, activeSlashQuery, activeSlashOptions, selectedSlashOption, slashCatalogLoading,
    slashCatalogError, setHighlightedSlashKey, setDismissedSlashQueryKey, moveSlashHighlight,
    selectSlashOption, resetSlashInteraction, retrySlashCommands,
    applyAtomicMentionEdit, applyAtomicMentionNavigation, setFocused, setHighlightedMentionKey,
    savingRunControl, parallelismFailure, runControlState, activeSquadMentionQuery, squadMentionLoading,
    activeMentionOptions, mentionPresentation, hasMentionPresentation, setQuestionExpiry, setParallelism,
    syncMentionPresentationScroll, submitErrorMessage, elements,
  }
}
