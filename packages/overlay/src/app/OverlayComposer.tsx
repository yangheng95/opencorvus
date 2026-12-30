import { createMemo, Show } from "solid-js"
import { currentOpenCorvusPromptModel, currentOpenCorvusVariant } from "../services/task"
import type { createOverlayState } from "./overlay-state"
import {
  refreshWorkLedgerViews, panelComposerDraftKey, conversationSubmitActive, composerIntent, missionSubmitActive,
  setAcceptedComposerSubmissionRevision, missionLauncherSubmitting, expertSquadLauncherSubmitting,
  setExpertSquadLauncherSubmitting, sideChatSource,
} from "./composer-runtime"
import { openExpertSquadMarketForProject, forkWorkLedgerChat } from "./work-ledger-actions"
import {
  activeDirectory, resolveGlobalComposerProject, requestWorkspaceSelection,
  resolveGlobalComposerSubmissionContext, ownsWorkspaceSelection,
} from "../services/workspace"
import { runUserNavigation, runMainAsync } from "./diagnostics"
import { isApiAuthorityCurrent, assertApiAuthorityCurrent } from "../services/api"
import { handleComposerIntentChange, assertUserNavigationCurrent, openMissionSession } from "./navigation"
import { wakeMission } from "../services/mission"
import { rememberProjectComposerIntent } from "../services/project-composer-preferences"
import {
  compactConversationSession, conversationSourceExperience, createConversationSession,
  createGlobalConversationSession, selectConversationSession, startGlobalChat,
} from "../services/conversation-session"
import { resolveComposerIntentRoute, visibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { boardStore, activeTaskID, activeSessionID, setBoardStore } from "../store/board"
import { t } from "../utils/i18n"
import { requestSideChat, resetCenterWorkbenchToPrimaryPanel } from "./dock"
import { ChatComposer } from "../components/ChatComposer"
import { ComposerReferenceFeedback } from "../components/ComposerReferenceFeedback"
import { canComposeChat, panelMessage, panelSlashCommand, promptSessionMessage } from "../services/chat"
import { ComposerCommandError, loadServerSlashCommands, requireServerSlashCommand } from "../services/composer-command"
import { composerReferenceCatalogError } from "../services/composer-expert-squad-catalog"
import {
  retryComposerReferenceCatalog, searchComposerExpertSquads, searchComposerMarketExpertSquads,
  createComposerSquadSelection, installComposerMarketExpertSquad,
} from "./expert-catalog"
import { composerReferenceCatalogRequestKey, composerReferenceCatalogScopeKey } from "../services/expert-squad-scope"
import { optionalConversationSourceDirectory } from "../services/conversation"
import { composerDraftText, moveComposerDraft, workspaceComposerDraftKey } from "../services/composer-draft"
import { resolveComposerSubmitRoute } from "../services/composer-submit-route"
import { appStore } from "../store/app"
import { isMissionSessionSource } from "./work-ledger-stream"
import type { AppProps } from "../components/App"

export function createOverlayComposer(state: ReturnType<typeof createOverlayState>): AppProps["composer"] {
  const {
    readableSelectedItem, activeComposerContext, selectionReadError, stopOwner, composerStopAction,
    selectionUnavailable, selectedArchived, archivedComposerReason, composerUnavailableReason,
    composerExpertSquadCatalog, composerLaunchContext,
  } = state
  const selection = createComposerSquadSelection()
  const selectionError = () => {
    const result = selection()
    return result.status === "failed" ? result.error : undefined
  }
  const referenceError = createMemo(() => {
    const errors = [composerReferenceCatalogError(composerExpertSquadCatalog()), selectionError()]
    return [...new Set(errors.filter(Boolean))].join("\n")
  })
  const squadSearch = createMemo(() => {
    const search = composerExpertSquadCatalog().search
    const { status } = selection()
    // A ready picker labels absent retained entries as uninstalled. Only
    // expose that state after their membership has actually been settled.
    return search.status === "ready" && status !== "ready" ? { ...search, status } : search
  })
  const renderComposer: AppProps["composer"] = (onGoal, goalHud) => (
    <ChatComposer
      onGoal={onGoal()}
      goalHud={goalHud}
      onAcceptedSubmit={() => setAcceptedComposerSubmissionRevision((revision) => revision + 1)}
      onSideChat={
        sideChatSource()
          ? async (prompt, sourceDraft) => requestSideChat(undefined, prompt, sourceDraft)
          : undefined
      }
      onForkConversation={
        readableSelectedItem()?.kind === "chat" && !selectedArchived() && !selectionReadError()
          ? async (prompt, sourceDraft) => {
              const item = readableSelectedItem()
              if (!item || item.kind !== "chat" || item.archived !== undefined) {
                throw new ComposerCommandError({
                  code: "chat_required",
                  command: "fork",
                  message: "fork.error.chat_required",
                })
              }
              await runUserNavigation("composer.fork-chat", () =>
                forkWorkLedgerChat(item, {
                  initialDraft: prompt,
                  sourceDraft,
                }),
              )
            }
          : undefined
      }
      onCompactConversation={
        readableSelectedItem()?.kind === "chat" && !selectedArchived() && !selectionReadError()
          ? async () => {
              const item = readableSelectedItem()
              if (!item || item.kind !== "chat" || item.archived !== undefined) {
                throw new ComposerCommandError({
                  code: "failed",
                  command: "compact",
                  message: t("chat.compact.unavailable"),
                })
              }
              const model = appStore.composerModel.trim() || String(appStore.config?.model || "").trim()
              await compactConversationSession({
                sessionID: item.sessionID,
                directory: item.directory,
                model,
              })
            }
          : undefined
      }
      availability={
        !canComposeChat() || selectionUnavailable() || selectedArchived()
          ? "unavailable"
          : !activeTaskID() && !activeSessionID() && (missionLauncherSubmitting() || expertSquadLauncherSubmitting())
            ? "submitting"
            : "ready"
      }
      unavailableReason={composerUnavailableReason()}
      stopAction={composerStopAction()}
      stopping={stopOwner.pending()}
      draftKey={panelComposerDraftKey()}
      placeholder={
        archivedComposerReason() ??
        (missionSubmitActive()
          ? t("mission.launcher.placeholder")
          : conversationSubmitActive()
            ? composerIntent().productPillar === "work"
              ? t("work.launcher.placeholder")
              : t("coding_assistant.launcher.placeholder")
            : undefined)
      }
      textareaDataUI={
        missionSubmitActive()
          ? "mission-composer-input"
          : conversationSubmitActive()
            ? composerIntent().productPillar === "work"
              ? "work-composer-input"
              : "coding-assistant-composer-input"
            : undefined
      }
      sendDataUI={
        missionSubmitActive()
          ? "mission-composer-submit"
          : conversationSubmitActive()
            ? composerIntent().productPillar === "work"
              ? "work-composer-submit"
              : "coding-assistant-composer-submit"
            : undefined
      }
      skills={
        composerIntent().conversationTarget === "chat"
          ? composerExpertSquadCatalog().chatSkills
          : composerExpertSquadCatalog().skills
      }
      missionSkills={composerExpertSquadCatalog().missionSkills}
      referenceCatalogError={referenceError()}
      onReferenceCatalogRetry={retryComposerReferenceCatalog}
      expertSquads={composerExpertSquadCatalog().squads}
      expertSquadSelection={selection()}
      expertSquadSearch={squadSearch()}
      referenceCatalogKey={composerReferenceCatalogRequestKey(composerIntent().productPillar)}
      referenceCatalogScopeKey={composerReferenceCatalogScopeKey(composerIntent().productPillar)}
      onExpertSquadQuery={searchComposerExpertSquads}
      onMarketExpertSquadQuery={searchComposerMarketExpertSquads}
      onInstallMarketExpertSquad={installComposerMarketExpertSquad}
      onInstallMoreExpertSquads={() =>
        void runUserNavigation("expert-squad.open-market", () => openExpertSquadMarketForProject())
      }
      activeExpertSquadPackage={composerExpertSquadCatalog().activePackage}
      conversationActive={Boolean(activeTaskID() || activeSessionID())}
      launchContext={composerLaunchContext()}
      conversationExperience={conversationSourceExperience()}
      composerIntent={composerIntent()}
      activeComposerContext={activeComposerContext()}
      sessionInbox={(() => {
        const sessionID = activeSessionID()
        const source = boardStore.selectedSource
        if (
          !sessionID ||
          source?.kind !== "session" ||
          source.id !== sessionID ||
          selectedArchived() ||
          selectionReadError()
        ) {
          return undefined
        }
        const directory = (optionalConversationSourceDirectory(source) ?? activeDirectory()).trim()
        return directory ? { sessionID, directory } : undefined
      })()}
      onComposerIntentChange={(intent) =>
        runUserNavigation("composer.mode-change", () => handleComposerIntentChange(intent))
      }
      resolveAttachmentDirectory={(selectionEpoch, authority) => {
        assertApiAuthorityCurrent(authority)
        const intent = { ...composerIntent() }
        const needsProject = !activeDirectory().trim()
        const sourceDraftKey = panelComposerDraftKey()
        const operation = resolveGlobalComposerProject({ kind: "attachment", selectionEpoch, authority })
        return {
          ...operation,
          promise: operation.promise.then((resolution) => {
            assertApiAuthorityCurrent(authority)
            assertUserNavigationCurrent(resolution.selectionEpoch)
            const { directory } = resolution
            if (needsProject)
              runMainAsync("composer.remember-attachment-project", () =>
                rememberProjectComposerIntent(directory, intent),
              )
            const targetDraftKey = panelComposerDraftKey()
            moveComposerDraft(sourceDraftKey, targetDraftKey)
            return resolution
          }),
        }
      }}
      onSubmit={async (text, attachments, webSearch, directives, submission, authority) => {
        assertApiAuthorityCurrent(authority)
        const sourceDraftKey = panelComposerDraftKey()
        submission.onScope(sourceDraftKey, boardStore.selectEpoch)
        const submittedIntent = { ...composerIntent() }
        const submittedWithoutProject = !activeDirectory().trim()
        const submitRoute = resolveComposerSubmitRoute(directives)
        const intentRoute = resolveComposerIntentRoute(submittedIntent, submitRoute.kind === "mission")
        const rememberCreatedProject = (directory: string) => {
          if (submittedWithoutProject) {
            runMainAsync("composer.remember-created-project", () => rememberProjectComposerIntent(directory, submittedIntent))
          }
        }
        const metadata = webSearch ? { web_search: true } : {}
        const slashCommand = directives.slashCommand
        const sendCommand = (command: NonNullable<typeof slashCommand>) => panelSlashCommand({
          command: command.name,
          arguments: command.arguments,
          quotationText: command.quotationText,
          foregroundBusy: composerStopAction()?.scope === "conversation",
          attachments,
          metadata,
          onDispatch: submission.onDispatch,
          authority,
          composerDraftKey: panelComposerDraftKey(),
          onAccepted: submission.onAccepted,
        })
        if (intentRoute.kind === "mission" && (submitRoute.kind === "mission" || missionSubmitActive())) {
          if (slashCommand) {
            throw new ComposerCommandError({
              code: "unavailable",
              command: slashCommand.name,
              message: `Slash command /${slashCommand.name} is not available in Mission mode.`,
            })
          }
          setExpertSquadLauncherSubmitting(true)
          try {
            const admission = await requestWorkspaceSelection("project-launch")
            assertApiAuthorityCurrent(authority)
            if (admission.kind === "unchanged") throw new DOMException("Mission submission cancelled", "AbortError")
            const selectionEpoch = admission.epoch
            submission.onScope(sourceDraftKey, selectionEpoch)
            let context: Awaited<ReturnType<typeof resolveGlobalComposerSubmissionContext>>
            try {
              context = await resolveGlobalComposerSubmissionContext(selectionEpoch, authority)
            } finally {
              if (isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch)) {
                moveComposerDraft(sourceDraftKey, panelComposerDraftKey())
                submission.onScope(panelComposerDraftKey(), selectionEpoch)
              }
            }
            const { directory, model, variant } = context
            if (!ownsWorkspaceSelection(selectionEpoch))
              throw new DOMException("Mission submission superseded", "AbortError")
            resetCenterWorkbenchToPrimaryPanel("mission", admission.retainedProjectFiles)
            const result = await wakeMission({
              authority,
              directory,
              text,
              attachments,
              model,
              variant,
              productPillar: intentRoute.productPillar,
              expertSquadIDs: submitRoute.kind === "mission" ? submitRoute.expertSquadIDs : undefined,
              composerDraftKey: panelComposerDraftKey(),
              onDispatch: submission.onDispatch,
              onAccepted: submission.onAccepted,
            })
            if (!isApiAuthorityCurrent(authority)) return result
            await openMissionSession(result, directory, selectionEpoch, authority)
            if (!isApiAuthorityCurrent(authority)) return result
            rememberCreatedProject(directory)
            refreshWorkLedgerViews()
            return result
          } finally {
            if (isApiAuthorityCurrent(authority)) setExpertSquadLauncherSubmitting(false)
          }
        }
        if (conversationSubmitActive()) {
          const model = appStore.composerModel || undefined
          const promptModel = currentOpenCorvusPromptModel()
          const variant = currentOpenCorvusVariant()
          const admission = await requestWorkspaceSelection("project-launch")
          assertApiAuthorityCurrent(authority)
          if (admission.kind === "unchanged")
            throw new DOMException("Conversation submission cancelled", "AbortError")
          const selectionEpoch = admission.epoch
          submission.onScope(sourceDraftKey, selectionEpoch)
          assertUserNavigationCurrent(selectionEpoch)
          const directory = activeDirectory().trim()
          const experience = intentRoute.kind === "conversation" ? intentRoute.experience : undefined
          if (!experience) throw new Error("Conversation submit resolved without a conversation experience")
          // Composer uploads are project-owned references. Global start only admits inline bytes.
          if (!directory && attachments.length) throw new Error(t("workspace.no_directory"))
          if (!directory && experience === "chat" && !slashCommand && !webSearch && !directives.queueLane) {
            const { session, messageID } = await startGlobalChat({
              authority, selectionEpoch, composerDraftKey: sourceDraftKey, text, model, variant,
              onDispatch: submission.onDispatch,
            })
            // Settle the launcher draft even if navigation or hydration later loses ownership.
            submission.onAccepted({ sessionID: session.id, messageID })
            if (!isApiAuthorityCurrent(authority)) return
            try {
              if (!ownsWorkspaceSelection(selectionEpoch)) return
              resetCenterWorkbenchToPrimaryPanel("chat", admission.retainedProjectFiles, session.directory)
              await selectConversationSession({
                authority,
                selectionEpoch,
                experience,
                sessionID: session.id,
                directory: session.directory,
                initialSession: session,
              })
              if (isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch)) {
                rememberCreatedProject(session.directory)
              }
            } finally {
              if (isApiAuthorityCurrent(authority)) refreshWorkLedgerViews()
            }
            return
          }
          resetCenterWorkbenchToPrimaryPanel("chat", admission.retainedProjectFiles)
          if (slashCommand && directory) {
            const catalog = await loadServerSlashCommands(directory, authority)
            assertApiAuthorityCurrent(authority)
            requireServerSlashCommand(catalog, slashCommand.name)
          }
          let createdSessionDirectory = directory
          const creation = {
            authority,
            selectionEpoch,
            experience,
            model,
            variant,
            composerDraftKey: sourceDraftKey,
            allowBackgroundCompletion: !slashCommand,
            onSessionCreated: (id: string, sessionDirectory?: string) => {
              if (sessionDirectory?.trim()) createdSessionDirectory = sessionDirectory.trim()
              submission.onScope(workspaceComposerDraftKey("", id, ""), selectionEpoch)
            },
          }
          const createdSessionID = directory
            ? await createConversationSession({ ...creation, directory })
            : await createGlobalConversationSession(creation)
          assertApiAuthorityCurrent(authority)
          const createdDirectory = createdSessionDirectory || activeDirectory().trim()
          const ownsCreatedSession = () => {
            const source = boardStore.selectedSource
            return isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch) &&
              source?.kind === "session" && source.id === createdSessionID &&
              !!createdDirectory && source.directory?.trim() === createdDirectory
          }
          if (!ownsCreatedSession() && (slashCommand || !createdDirectory)) {
            throw new DOMException("Conversation submission superseded", "AbortError")
          }
          if (ownsCreatedSession()) rememberCreatedProject(createdDirectory)
          const promptMetadata: Record<string, unknown> =
            metadata && typeof metadata === "object" && !Array.isArray(metadata) ? { ...metadata } : {}
          const promptProfile =
            typeof promptMetadata.promptProfile === "string" ? promptMetadata.promptProfile : undefined
          delete promptMetadata.promptProfile
          delete promptMetadata.target
          const result = slashCommand
            ? await sendCommand(slashCommand)
            : await promptSessionMessage({
                authority,
                sessionID: createdSessionID,
                directory: createdDirectory,
                text,
                attachments,
                metadata: promptMetadata,
                promptProfile,
                model: promptModel,
                variant,
                onDispatch: submission.onDispatch,
                onAccepted: submission.onAccepted,
                composerDraftKey: workspaceComposerDraftKey("", createdSessionID, ""),
                backgroundDispatch: !ownsCreatedSession(),
                commitOnNavigate: true,
              })
          if (!isApiAuthorityCurrent(authority)) return result
          if (
            ownsCreatedSession() &&
            boardStore.board?.kind === "session" &&
            boardStore.board.sessionID === createdSessionID
          ) {
            setBoardStore("board", "composerReferences", visibleComposerReferences(text))
          }
          refreshWorkLedgerViews()
          return result
        }
        const refreshMissionLedger = isMissionSessionSource()
        const result = slashCommand
          ? await sendCommand(slashCommand)
          : await panelMessage(text, attachments, metadata, submission.onDispatch, {
              authority,
              composerDraftKey: panelComposerDraftKey(),
              onAccepted: submission.onAccepted,
              queueLane: directives.queueLane,
            })
        if (!isApiAuthorityCurrent(authority)) return result
        if (refreshMissionLedger) refreshWorkLedgerViews()
        return result
      }}
    />
  )
  return (onGoal, goalHud) => (
    <>
      <Show when={selectionError()}>
        <div class="chat-composer-stack">
          <ComposerReferenceFeedback
            error={selectionError()}
            loading={squadSearch().status === "pending"}
            onRetry={() => retryComposerReferenceCatalog(
              squadSearch().query, visibleComposerReferences(composerDraftText(panelComposerDraftKey())).expertSquadIDs,
            )}
          />
        </div>
      </Show>
      {renderComposer(onGoal, goalHud)}
    </>
  )
}
