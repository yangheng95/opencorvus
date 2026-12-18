// ── ChatComposer Component ──
// Solid.js port of renderChatComposer / renderChatAttachments / chatForm submit
// and related attachment/keyboard logic
import type { ComposerExpertSquadPackage, ComposerExpertSquadSearch } from "../services/composer-expert-squad-catalog"

import {
  batch,
  createSignal,
  createMemo,
  createEffect,
  For,
  Show,
  onCleanup,
  onMount,
  on,
  untrack,
} from "solid-js"
import type { JSX } from "solid-js"
import { useDisclosure } from "../solid/disclosure"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Popover } from "./ui/Popover"
import { Tooltip } from "./ui/Tooltip"
import { settingsStore } from "../store/settings"
import { Slider } from "./ui/Slider"
import { localeTag, t } from "../utils/i18n"
import { expertSquadDescription } from "../utils/expert-squad-description"
import { missionSkillDescription } from "../utils/mission-skill-description"
import { nativeMessage } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { messageStore, setChatAttachments, type AcceptedSessionInput } from "../store/messages"
import { publishedCardTreeVersion } from "../store/card-tree"
import { hasSettledSessionReply } from "../services/tree-writer"
import { createComposerPrediction } from "../services/composer-prediction"
import { boardStore } from "../store/board"
import { createComposerUploadLifetime, type ComposerUploadToken } from "../services/composer-upload-lifetime"
import { ownsWorkspaceSelection, type ComposerProjectOperation } from "../services/workspace"
import type { ConversationExperience } from "../store/conversation-session"
import {
  canAcceptComposerAttachment,
  setComposerAttachmentInputEnabled,
} from "../services/composer-attachment-acceptance"
import {
  captureComposerFile,
  uploadComposerBytes,
  uploadComposerDirectoryReference,
} from "../services/attachment-upload"
import {
  ApiError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../services/api"
import { fileEditorReserved } from "../services/file-workbench"
import {
  type VisibleComposerReferences,
  visibleComposerReferences,
} from "@opencorvus-ai/transport-protocol"
import { Icon, type IconName } from "./ui/Icon"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { duplicateAttachmentLabel, FilePart } from "./FilePart"
import {
  clampComposerTextareaHeight,
  composerTextareaResizeBounds,
  nextComposerTextareaKeyboardHeight,
} from "./composer-resizer"
import {
  acceptComposerPrediction,
  captureComposerDraftRevision,
  clearComposerDraftRevision,
  type ComposerDraftRevision,
  composerDraftText,
  normalizeComposerDraftKey,
  otherLauncherDrafts,
  setComposerDraft,
  takeLauncherDraft,
} from "../services/composer-draft"
import type { ExpertSquadMarketIndexItem, ExpertSquadMarketInstallOutcome, ExpertSquadOption } from "../services/expert-squad"
import { currentUIScale } from "../utils/layout-tokens"
import { ComposerModelSelector } from "./ComposerModelSelector"
import { ComposerPermissionControl } from "./ComposerPermissionControl"
import { ComposerAttachmentName, ComposerAttachmentPreview } from "./ComposerAttachmentPreview"
import { FloatingStatusHud } from "./FloatingStatusHud"
import { QueueDock } from "./QueueDock"
import {
  busyEnterBehavior,
  entryEditableText,
  laneForBusyEnterBehavior,
  sessionInboxEdits,
  sessionInboxHasPending,
  sessionInboxView,
  setBusyEnterBehavior,
  type SessionInboxLane,
} from "../store/session-inbox"
import { appStore } from "../store/app"
import { currentProjectConfigRequestOptions, patchConfig } from "../services/config"
import {
  composerRunControlState,
  parallelismConfigPatch,
  unattendedConfigPatch,
} from "../services/composer-run-controls"
import { composerPrimaryAction } from "../services/composer-primary-action"
import { parseComposerCommand } from "../utils/composer-command"
import { refreshActiveComposerModelFromSession } from "../services/composer-model"
import { isComposerImeKeyboardEvent } from "../services/composer-keyboard"
import {
  applyComposerMentionOption,
  composerMentionAtomicCaret,
  composerMentionAtomicEdit,
  composerMentionAtomicNavigation,
  composerMentionAtomicSelection,
  composerMentionDirectiveRanges,
  ComposerMentionDirectiveError,
  composerMentionOptions,
  composerMentionPresentationSegments,
  composerMentionQueryKey,
  findComposerMentionQuery,
  resolveComposerMentionDirectives,
  type ComposerMentionCatalog,
  type ComposerMentionEntity,
  type ComposerMentionOption,
} from "../services/composer-mention"
import { ComposerMentionMenu } from "./ComposerMentionMenu"
import { ComposerReferenceSelector, type ComposerReferenceOrigin } from "./ComposerReferenceSelector"
import { pickDirectory } from "../services/workspace"
import { getHostTransport } from "../services/host-transport-runtime"
import { activeProjectDirectory } from "../services/project-directory"
import {
  composerAttachmentCapacity,
  composerAttachmentCounts,
  type ComposerAttachmentKind,
} from "../services/composer-attachment-capacity"
import {
  COMPOSER_FILE_ATTACHMENT_LIMIT,
  COMPOSER_FOLDER_ATTACHMENT_LIMIT,
  DIRECTORY_REFERENCE_MIME,
} from "@opencorvus-ai/transport-protocol"
import type { ComposerIntent, ProductPillar } from "@opencorvus-ai/transport-protocol"
import type { WorkLedgerKind } from "../services/work-ledger"

// ── Types ──

import { composerQuotation, setComposerQuotation } from "../services/composer-draft"
import { quotedPrompt } from "../services/quotation"
import { QuotationChip } from "./QuotationChip"

export interface ChatAttachment {
  kind: ComposerAttachmentKind
  sha: string
  mime: string
  url: string
  filename: string
  size: number
}

function sameAttachmentReferences(left: readonly ChatAttachment[], right: readonly ChatAttachment[]): boolean {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index]!
    return item.kind === other.kind && item.sha === other.sha && item.mime === other.mime &&
      item.url === other.url && item.filename === other.filename && item.size === other.size
  })
}

export type { ExpertSquadOption } from "../services/expert-squad"

type ComposerLaunchMode = "work" | "code" | "mission"

interface ComposerLaunchModeOption {
  value: ComposerLaunchMode
  label: string
  description: string
  icon: "work" | "terminal" | "mission"
  featured?: boolean
  badge?: string
  hint?: string
}

export interface ComposerSkillOption {
  name: string
  description?: string
}

export interface ComposerSubmitDirectives {
  expertSquadIDs: string[]
  missionSkillNames: string[]
  queueLane?: SessionInboxLane
}

export interface ComposerSubmissionCallbacks {
  onScope: (draftKey: string, selectionEpoch: number) => void
  onDispatch: () => void
  onAccepted: (input?: AcceptedSessionInput) => void
}

const COMPOSER_STOP_COPY = {
  task: { label: "chat.stop_task", description: "chat.stop_task_description" },
  mission: { label: "chat.stop_mission", description: "chat.stop_mission_description" },
  conversation: { label: "chat.stop_conversation", description: "chat.stop_conversation_description" },
} as const

export type ComposerStopAction = {
  scope: keyof typeof COMPOSER_STOP_COPY
  run: () => void
}

export interface ChatComposerProps {
  /**
   * Availability derived by the existing connection and launcher owners.
   */
  availability: "ready" | "submitting" | "unavailable"
  unavailableReason?: string
  /** The same exact operation owns the Stop control and its explanation. */
  stopAction?: ComposerStopAction
  /**
   * Whether the busy request is being stopped (transitional state).
   */
  stopping?: boolean
  /** Called when the user submits a message. */
  onSubmit: (
    text: string,
    attachments: ChatAttachment[],
    webSearch: boolean,
    directives: ComposerSubmitDirectives,
    submission: ComposerSubmissionCallbacks,
    authority: ApiAuthority,
  ) => void | Promise<void>
  /** A real accepted input still owned by this displayed composer. */
  onAcceptedSubmit: () => void
  /** Resolve and activate the Project that owns a real attachment upload. */
  resolveAttachmentDirectory: (selectionEpoch: number, authority: ApiAuthority) => ComposerProjectOperation
  onSideChat?: (prompt: string, sourceDraft: ComposerDraftRevision | undefined) => Promise<void>
  onForkConversation?: (prompt: string, sourceDraft: ComposerDraftRevision | undefined) => Promise<void>
  onGoal: () => void
  goalHud?: () => JSX.Element
  formID?: string
  textareaID?: string
  sendID?: string
  stopID?: string
  textareaDataUI?: string
  sendDataUI?: string
  /** Stable task/mission scoped key used to save and restore draft text. */
  draftKey?: string
  /** Optional single prompt hint for scoped composers such as Mission launch. */
  placeholder?: string
  skills: ComposerSkillOption[]
  missionSkills: ComposerSkillOption[]
  referenceCatalogError?: string
  onReferenceCatalogRetry?: (query: string, selectedExpertSquadIDs: readonly string[]) => void
  expertSquads: ExpertSquadOption[]
  expertSquadSearch: ComposerExpertSquadSearch
  referenceCatalogKey: string
  referenceCatalogScopeKey: string
  onMarketExpertSquadQuery?: (query: string) => Promise<readonly ExpertSquadMarketIndexItem[]>
  onInstallMarketExpertSquad?: (item: ExpertSquadMarketIndexItem) => Promise<ExpertSquadMarketInstallOutcome>
  onExpertSquadQuery?: (query: string, selectedExpertSquadIDs: readonly string[]) => void
  onInstallMoreExpertSquads?: () => void
  activeExpertSquadPackage: ComposerExpertSquadPackage | null
  conversationActive: boolean
  launchContext: { origin: ComposerReferenceOrigin; references: VisibleComposerReferences }
  conversationExperience?: ConversationExperience
  composerIntent: ComposerIntent
  activeComposerContext?: { kind: WorkLedgerKind; productPillar?: ProductPillar }
  onComposerIntentChange: (intent: ComposerIntent) => void
  /** Active interactive Session supporting durable QueueDock & busy queue/steer lanes. */
  sessionInbox?: { sessionID: string; directory: string }
}

function composerDialogErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body
    if (error.status === 409 && body && typeof body === "object" &&
      "name" in body && body.name === "AttachmentMediaTypeConflictError" && "data" in body) {
      const data = body.data
      if (data && typeof data === "object" &&
        "publishedMime" in data && typeof data.publishedMime === "string" &&
        "requestedMime" in data && typeof data.requestedMime === "string") {
        return t("chat.attach_media_type_conflict", {
          publishedMime: data.publishedMime,
          requestedMime: data.requestedMime,
        })
      }
    }
    return error.summary
  }
  return error instanceof Error ? error.message : String(error)
}

function showComposerMessage(
  owner: string,
  message: string,
  options: { title?: string; kind?: string; okLabel?: string; details?: string } = {},
): void {
  void nativeMessage(message, options).catch((error) => {
    reportError({
      id: `chat-composer:${owner}`,
      title: t("common.error"),
      message: composerDialogErrorMessage(error),
      details: formatErrorDetails(error),
    })
  })
}

// ── Constants ──

const REQUEST_PERFORMANCE_WARNING_BYTES = 50 * 1024
const UTF8_ENCODER = new TextEncoder()

// ── Helpers ──

const PASTE_EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/plain": "txt",
}

const SUPPORTED_COMPOSER_FILE_ACCEPT = [
  "image/*",
  "audio/*",
  "video/*",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "application/json",
  "application/xml",
  "text/xml",
  "application/zip",
  "application/gzip",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".c",
  ".cpp",
  ".cs",
  ".css",
  ".csv",
  ".doc",
  ".docx",
  ".env",
  ".gif",
  ".go",
  ".gz",
  ".heic",
  ".heif",
  ".hpp",
  ".html",
  ".java",
  ".jpeg",
  ".jpg",
  ".js",
  ".json",
  ".jsonc",
  ".jsx",
  ".kt",
  ".log",
  ".md",
  ".markdown",
  ".pdf",
  ".png",
  ".ppt",
  ".pptx",
  ".ps1",
  ".py",
  ".rs",
  ".rtf",
  ".sh",
  ".sql",
  ".svg",
  ".tar",
  ".tgz",
  ".toml",
  ".ts",
  ".tsx",
  ".tsv",
  ".txt",
  ".webp",
  ".xls",
  ".xlsx",
  ".xml",
  ".yaml",
  ".yml",
  ".zip",
].join(",")

interface ComposerAttachmentLoadersProps {
  draftTarget?: string
  disabled: boolean
  parallelism: number | null
  unattended: boolean | null
  runControlBusy: boolean
  parallelismFailure?: { cause: unknown }
  onFiles: (files: readonly File[]) => void | Promise<void>
  onFolder: () => void | Promise<void>
  onParallelismChange: (value: number) => void
  onUnattendedChange: (enabled: boolean) => void
  onGoal: () => void
}

function ComposerAttachmentLoaders(props: ComposerAttachmentLoadersProps): JSX.Element {
  let fileInputRef: HTMLInputElement | undefined
  let parallelismThumb: HTMLElement | undefined
  const canPickFolder = getHostTransport().capabilities.nativeCommands["workspace.pickDir"]
  const [parallelismDraft, setParallelismDraft] = createSignal(props.parallelism ?? 1)
  const [otherDrafts, setOtherDrafts] = createSignal<ComposerDraftRevision[]>([])

  async function takeDraft(draft: ComposerDraftRevision) {
    const target = props.draftTarget
    if (target && await takeLauncherDraft(draft, target)) return
    showComposerMessage("draft-changed", t("chat.draft_move_changed"), { kind: "warning" })
  }

  createEffect(() => {
    const saved = props.parallelism
    if (!props.runControlBusy) setParallelismDraft(saved ?? 1)
  })

  function commitParallelism(value: number | undefined): void {
    if (props.runControlBusy || value === undefined || value === props.parallelism) return
    props.onParallelismChange(value)
  }

  function openFilePicker(): void {
    if (props.disabled) return
    fileInputRef?.click()
  }

  function openFolderPicker(): void {
    if (props.disabled || !canPickFolder) return
    void props.onFolder()
  }

  function handleFileSelection(event: Event): void {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ""
    if (files.length === 0) return
    void props.onFiles(files)
  }

  return (
    <div class="composer-attachment-loaders" data-ui="composer-attachment-loaders">
      <input
        ref={fileInputRef}
        class="composer-attachment-input"
        data-ui="composer-file-input"
        type="file"
        multiple
        accept={SUPPORTED_COMPOSER_FILE_ACCEPT}
        disabled={props.disabled}
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFileSelection}
      />
      <DropdownMenu.Root
        placement="top-start"
        gutter={6}
        fitViewport
        onOpenChange={(open) => setOtherDrafts(open && props.draftTarget ? otherLauncherDrafts(props.draftTarget) : [])}
      >
        <DropdownMenu.Trigger
          as={Button}
          variant="ghost"
          size="icon"
          tone="neutral"
          type="button"
          class="composer-attachment-loader-trigger"
          data-ui="composer-attachment-menu-trigger"
          disabled={props.disabled}
          title={t("chat.composer_more")}
          aria-label={t("chat.composer_more")}
        >
          <Icon name="plus" size="medium" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="composer-attachment-menu">
            <DropdownMenu.Item
              as="button"
              type="button"
              class="composer-attachment-menu-item"
              data-ui="composer-file-loader-trigger"
              onSelect={openFilePicker}
            >
              <Icon name="attach" size="medium" />
              <span>{t("chat.attachment_loader.file_title")}</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              as="button"
              type="button"
              class="composer-attachment-menu-item"
              data-ui="composer-folder-loader-trigger"
              disabled={props.disabled || !canPickFolder}
              title={canPickFolder ? undefined : t("chat.attachment_loader.folder_desktop_hint")}
              onSelect={openFolderPicker}
            >
              <Icon name="folder-open" size="medium" />
              <span>
                {t(
                  canPickFolder ? "chat.attachment_loader.folder_title" : "chat.attachment_loader.folder_desktop_title",
                )}
              </span>
            </DropdownMenu.Item>
            <Show when={otherDrafts().length > 0 && props.draftTarget}>
              <DropdownMenu.Sub gutter={6}>
                <DropdownMenu.SubTrigger class="composer-attachment-menu-item composer-attachment-menu-item--command">
                  <Icon name="restore" size="medium" />
                  <span>{t("chat.draft_move_here")}</span>
                  <Icon name="chevron" class="composer-runtime-menu-chevron" />
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent class="composer-draft-menu">
                    <For each={otherDrafts()}>
                      {(draft) => (
                        <DropdownMenu.Item class="composer-draft-menu-item" onSelect={() => void takeDraft(draft)}>
                          <span>{draft.entry.text.trim() || draft.entry.quotation?.text}</span>
                          <time>{new Date(draft.entry.updated).toLocaleString(localeTag(), {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}</time>
                        </DropdownMenu.Item>
                      )}
                    </For>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            </Show>
            <DropdownMenu.Separator />
            <DropdownMenu.Item
              as="button"
              type="button"
              class="composer-attachment-menu-item composer-attachment-menu-item--command"
              data-ui="composer-goal-trigger"
              onSelect={props.onGoal}
            >
              <Icon name="goals" size="medium" />
              <span>{t("continuous_goal.title")}</span>
              <span class="composer-attachment-menu-command">/goal</span>
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Sub
              gutter={6}
              onOpenChange={(open) => {
                if (open && !props.runControlBusy) setParallelismDraft(props.parallelism ?? 1)
              }}
            >
              <DropdownMenu.SubTrigger
                class="composer-attachment-menu-item composer-runtime-menu-item"
                data-ui="composer-parallelism-control"
                disabled={props.parallelism === null}
                aria-disabled={props.runControlBusy || undefined}
                textValue={t("chat.parallelism")}
                title={t("chat.parallelism_hint")}
              >
                <Icon class="composer-runtime-menu-icon" name="workflow" size="medium" />
                <span>{t("chat.parallelism")}</span>
                <output class="composer-runtime-menu-value" aria-live="polite">
                  {props.parallelism ?? "—"}
                </output>
                <Icon class="composer-runtime-menu-chevron" name="chevron" />
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent
                  class="composer-parallelism-menu"
                  onFocus={(event) => {
                    if (event.target === event.currentTarget) parallelismThumb?.focus()
                  }}
                >
                  <div
                    class="composer-parallelism-content"
                    onKeyDown={(event) => {
                      if (event.key === "Tab") event.stopPropagation()
                    }}
                  >
                    <Show when={props.parallelism !== null}>
                      <Slider.Root
                        class="composer-parallelism-slider"
                        value={[parallelismDraft()]}
                        minValue={1}
                        maxValue={(props.parallelism ?? 1) * 2}
                        step={1}
                        aria-busy={props.runControlBusy}
                        getValueLabel={({ values }) => String(values[0] ?? props.parallelism)}
                        onChange={(values) => {
                          if (!props.runControlBusy) setParallelismDraft(values[0] ?? props.parallelism ?? 1)
                        }}
                        onChangeEnd={(values) => commitParallelism(values[0])}
                      >
                        <div class="composer-parallelism-slider-header">
                          <Slider.Label>{t("chat.parallelism")}</Slider.Label>
                          <Slider.ValueLabel class="composer-runtime-menu-value" />
                        </div>
                        <Slider.Track>
                          <Slider.Fill />
                          <Slider.Thumb
                            ref={(element) => { parallelismThumb = element }}
                            aria-disabled={props.runControlBusy || undefined}
                            onKeyUp={() => commitParallelism(parallelismDraft())}
                          >
                            <Slider.Input />
                          </Slider.Thumb>
                        </Slider.Track>
                        <p>{t("chat.parallelism_hint")}</p>
                      </Slider.Root>
                    </Show>
                    <Show when={props.parallelismFailure}>
                      {(failure) => (
                        <Feedback
                          tone="error"
                          title={t("chat.run_control_save_failed")}
                          details={formatErrorDetails(failure().cause)}
                        >
                          {t("chat.run_control_save_failed_inline")}
                        </Feedback>
                      )}
                    </Show>
                  </div>
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
            <DropdownMenu.CheckboxItem
              class="composer-attachment-menu-item composer-runtime-menu-item"
              data-ui="composer-unattended-control"
              checked={props.unattended === true}
              disabled={props.unattended === null || props.runControlBusy}
              onChange={props.onUnattendedChange}
              textValue={t("chat.unattended")}
              title={t("chat.unattended_hint")}
            >
              <Icon class="composer-runtime-menu-icon" name="avatar-assistant" size="medium" />
              <span>{t("chat.unattended")}</span>
            </DropdownMenu.CheckboxItem>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}

function chooseAttachmentFilename(original: string | undefined, mime: string): string {
  // Display identity belongs to the original file; the server owns staging names.
  if (original) return original
  const ext = PASTE_EXT_BY_MIME[mime] ?? (mime.split("/")[1] ?? "bin").replace(/[^A-Za-z0-9]/g, "")
  // Stamp lets the operator distinguish multiple pastes within one
  // composer session at a glance — sha-style handles all blur together.
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").replace(/\..+/, "")
  return `pasted-${stamp}.${ext || "bin"}`
}

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength
}

// ── Component ──

export function ChatComposer(props: ChatComposerProps) {
  const busy = () => props.stopAction !== undefined
  const parkedInbox = createMemo(() => {
    const target = props.sessionInbox
    if (!target) return
    const view = sessionInboxView(target.sessionID)
    if (view?.parked && (view.nextTurn.length || view.nextStep.length)) return view
  })
  // A new submission also resumes a parked queue. Edits retained for copying
  // after an item left the queue are independent of the current pending items.
  const parkedEditPending = createMemo(() => {
    const view = parkedInbox()
    if (!view) return false
    return sessionInboxEdits(view.sessionID).some((edit) => {
      const entry = view.nextTurn.find((item) => item.id === edit.id) ?? view.nextStep.find((item) => item.id === edit.id)
      return entry && entryEditableText(entry) !== edit.text
    })
  })
  const busyQueueModeActive = createMemo(() => Boolean(props.sessionInbox && busy()))
  const activeBusyLane = createMemo<SessionInboxLane>(() => laneForBusyEnterBehavior(busyEnterBehavior(), false))
  let pendingSubmitLane: SessionInboxLane | undefined
  const composerEnabled = createMemo(() => props.availability === "ready")
  let textareaRef!: HTMLTextAreaElement
  let mentionPresentationRef: HTMLDivElement | undefined
  let formRef!: HTMLFormElement
  let toolbarRef!: HTMLDivElement
  let overflowTrigger: HTMLButtonElement | undefined
  let overflowContent: HTMLDivElement | undefined
  const [toolbarLayout, setToolbarLayout] = createSignal<"full" | "icons" | "overflow">("full")
  const [overflowOpen, setOverflowOpen] = createSignal(false)
  const references = useDisclosure()
  const permissions = useDisclosure()
  const models = useDisclosure()
  const [toolbarWidth, setToolbarWidth] = createSignal(0)

  const measureToolbar = () => {
    if (!toolbarRef) return
    const width = toolbarRef.getBoundingClientRect().width / currentUIScale()
    if (width > 0) setToolbarWidth(width)
  }
  createEffect(() => {
    const width = toolbarWidth()
    if (!width || overflowOpen()) return
    // Moving the controls into the overflow panel destroys their popovers.
    // Keep the current anchor until dismissal, even during a transient resize.
    const folded = toolbarLayout() === "overflow"
    const keepInline = !folded && (references.open() || permissions.open() || models.open())
    const next = width < 400 && !keepInline ? "overflow" : width < 480 ? "icons" : "full"
    const relocated = (next === "overflow") !== folded
    const restoreFocus =
      relocated && (toolbarRef.contains(document.activeElement) || overflowContent?.contains(document.activeElement))
    setToolbarLayout(next)
    if (restoreFocus)
      queueMicrotask(() => {
        const target =
          next === "overflow"
            ? overflowTrigger
            : toolbarRef.querySelector<HTMLButtonElement>(".composer-toolbar-options button")
        if (target?.isConnected) target.focus()
      })
  })
  onMount(() => {
    const observer = new ResizeObserver(measureToolbar)
    observer.observe(toolbarRef)
    measureToolbar()
    onCleanup(() => observer.disconnect())
  })
  createEffect(() => {
    settingsStore.zoom
    measureToolbar()
  })

  const [text, setText] = createSignal("")
  let loadedDraftKey: string | null = null
  // The message store is the single source for staged attachments. Every
  // manual file/folder/image add, remove and clear operation uses it.
  const attachments = () => messageStore.chatAttachments as ChatAttachment[]
  const attachmentDisplayLabel = (attachment: ChatAttachment, position: number) =>
    duplicateAttachmentLabel(attachments(), position) ?? attachment.filename
  const attachmentParts = createMemo(() => attachments().map((att, index) => ({
    type: "file" as const, ...att, displayLabel: attachmentDisplayLabel(att, index),
  })))
  const setAttachments = (next: ChatAttachment[] | ((prev: ChatAttachment[]) => ChatAttachment[])) => {
    const nextValue =
      typeof next === "function" ? (next as (prev: ChatAttachment[]) => ChatAttachment[])(attachments()) : next
    if (!sameAttachmentReferences(nextValue, attachments())) {
      const draft = composerDraftText(props.draftKey)
      if (draft) setComposerDraft(props.draftKey, draft)
    }
    setChatAttachments(nextValue)
  }
  const [dragover, setDragover] = createSignal(false)
  const [focused, setFocused] = createSignal(false)
  const [caretPosition, setCaretPosition] = createSignal(0)
  const [dismissedMentionQueryKey, setDismissedMentionQueryKey] = createSignal("")
  const [highlightedMentionKey, setHighlightedMentionKey] = createSignal("")
  const [submissionError, setSubmissionError] = createSignal<{
    cause: unknown
    outcome: "preparation_failed" | "receipt_unconfirmed" | "accepted"
    acceptedInput?: AcceptedSessionInput
  }>()
  createEffect(() => {
    const failure = submissionError()
    if (failure?.outcome !== "accepted" || !failure.acceptedInput) return
    publishedCardTreeVersion()
    if (hasSettledSessionReply(failure.acceptedInput)) setSubmissionError(undefined)
  })
  createEffect(
    on(
      () => props.draftKey,
      () => setSubmissionError(undefined),
    ),
  )
  const [submitting, setSubmitting] = createSignal(false)
  let submissionGeneration = 0
  onCleanup(() => { submissionGeneration += 1 })
  createEffect(
    on(
      () => captureApiAuthority().revision,
      () => {
        submissionGeneration += 1
        setSubmitting(false)
        setSubmissionError(undefined)
      },
    ),
  )
  const uploads = createComposerUploadLifetime()
  const uploadingCount = uploads.count
  onCleanup(uploads.dispose)
  const modelAvailable = createMemo(() => Boolean(appStore.composerModel.trim()) || !boardStore.selectedSource)
  const localCommand = createMemo(() => {
    const command = parseComposerCommand(text())
    if (command.kind === "goal") return command
    if (command.kind === "side" && props.onSideChat && !composerQuotation(props.draftKey) && attachments().length === 0)
      return command
    if (
      command.kind === "fork" &&
      props.onForkConversation &&
      !composerQuotation(props.draftKey) &&
      attachments().length === 0
    )
      return command
    return undefined
  })
  const attachmentCounts = createMemo(() => composerAttachmentCounts(attachments()))
  const [savingRunControl, setSavingRunControl] = createSignal<"parallelism" | "unattended" | null>(null)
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
  const [textareaResizeHeight, setTextareaResizeHeight] = createSignal<number | null>(null)
  const runControlState = createMemo(() => composerRunControlState(appStore.config))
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
        description: skill.description,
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
  createEffect<string>((previousQuery) => {
    const mention = activeSquadMentionQuery()
    if (!mention) return ""
    const query = mention.query
    const key = JSON.stringify([props.referenceCatalogKey, query])
    if (key !== previousQuery) {
      const selectedExpertSquadIDs = composerMentionDirectiveRanges(text())
        .filter((directive) => directive.kind === "squad")
        .map((directive) => directive.value)
      props.onExpertSquadQuery?.(query, selectedExpertSquadIDs)
    }
    return key
  }, "")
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
  const [composing, setComposing] = createSignal(false)
  const prediction = createComposerPrediction({
    target: () => props.activeComposerContext?.kind === "chat" ? props.sessionInbox : undefined,
    draftKey: () => props.draftKey ?? "",
    busy,
    available: () => composerEnabled() && !submitting() && !stopping() && !fileEditorReserved() &&
      !submissionError() && !composing() && !mentionMenuOpen() && !text() && !attachments().length &&
      !uploadingCount() && !composerQuotation(props.draftKey),
  })

  function takePrediction() {
    const value = prediction.text()
    const owner = prediction.current()
    const key = props.draftKey
    if (!owner || !value || !key || textareaRef.value || !focused()) return false
    prediction.dismiss()
    void acceptComposerPrediction(key, value, () => owner === prediction.current() && !textareaRef.value)
      .then((accepted) => {
        if (!accepted || props.draftKey !== key || text() !== value || !textareaRef?.isConnected) return
        textareaRef.setSelectionRange(value.length, value.length)
        updateCaretFromTextarea()
      })
    return true
  }

  async function saveRunControl(owner: "parallelism" | "unattended", diff: Record<string, unknown>) {
    if (savingRunControl()) return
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

  function setUnattended(enabled: boolean) {
    const current = runControlState().unattended
    if (current === null || current === enabled) return
    void saveRunControl("unattended", unattendedConfigPatch(enabled))
  }

  function setParallelism(value: number) {
    const current = runControlState().parallelism
    if (current === null || current === value) return
    void saveRunControl("parallelism", parallelismConfigPatch(value))
  }
  let resizeSession: { pointerID: number; startY: number; startHeight: number } | undefined

  const composerContext = createMemo(() => props.conversationActive
    ? props.activeComposerContext
    : { kind: props.composerIntent.conversationTarget, productPillar: props.composerIntent.productPillar })
  const hasDraft = createMemo(() => {
    if (text().trim()) return true
    const kind = composerContext()?.kind
    return (kind === "chat" || kind === "task") && attachments().length > 0
  })
  const showLargeRequestWarning = createMemo(() => utf8ByteLength(text()) > REQUEST_PERFORMANCE_WARNING_BYTES)
  const stopping = () => props.stopping === true

  createEffect(() => {
    setComposerAttachmentInputEnabled(composerEnabled())
  })
  onCleanup(() => setComposerAttachmentInputEnabled(false))

  function writeText(next: string): void {
    setText(next)
    if (textareaRef && textareaRef.value !== next) textareaRef.value = next
    queueMicrotask(syncMentionPresentationScroll)
  }

  function syncMentionPresentationScroll(): void {
    if (!textareaRef || !mentionPresentationRef) return
    mentionPresentationRef.scrollTop = textareaRef.scrollTop
    mentionPresentationRef.scrollLeft = textareaRef.scrollLeft
  }

  function writeDraftText(next: string): void {
    if (fileEditorReserved()) return
    const key = normalizeComposerDraftKey(props.draftKey)
    if (key) setComposerDraft(key, next)
    writeText(next)
  }

  function resetMentionInteraction(): void {
    setDismissedMentionQueryKey("")
    setHighlightedMentionKey("")
  }

  function updateCaretFromTextarea(): void {
    if (!textareaRef) {
      setCaretPosition(text().length)
      return
    }
    const start = textareaRef.selectionStart ?? text().length
    const end = textareaRef.selectionEnd ?? start
    if (start !== end) {
      const selection = composerMentionAtomicSelection(text(), start, end)
      if (selection.start !== start || selection.end !== end) {
        textareaRef.setSelectionRange(selection.start, selection.end)
      }
      setCaretPosition(selection.start)
      return
    }
    const atomicCaret = composerMentionAtomicCaret(text(), start, "nearest")
    if (atomicCaret !== start) textareaRef.setSelectionRange(atomicCaret, atomicCaret)
    setCaretPosition(atomicCaret)
  }

  function applyAtomicMentionEdit(key: "Backspace" | "Delete"): boolean {
    if (!textareaRef) return false
    const edit = composerMentionAtomicEdit(
      text(),
      textareaRef.selectionStart ?? text().length,
      textareaRef.selectionEnd ?? text().length,
      key,
    )
    if (!edit) return false
    writeDraftText(edit.text)
    setCaretPosition(edit.caret)
    resetMentionInteraction()
    queueMicrotask(() => textareaRef?.setSelectionRange(edit.caret, edit.caret))
    return true
  }

  function applyAtomicMentionNavigation(direction: "left" | "right"): boolean {
    if (!textareaRef) return false
    const start = textareaRef.selectionStart ?? text().length
    const end = textareaRef.selectionEnd ?? start
    if (start !== end) return false
    const caret = composerMentionAtomicNavigation(text(), start, direction)
    if (caret === null) return false
    setCaretPosition(caret)
    textareaRef.setSelectionRange(caret, caret)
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
    textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
    queueMicrotask(() => {
      textareaRef?.focus()
      textareaRef?.setSelectionRange(inserted.caret, inserted.caret)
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

  // ── Auto-grow textarea ──
  // Content-driven height (capped, then scroll) is owned by the shared
  // <AutoGrowTextarea> primitive. The drag handle below still sets
  // `--chat-textarea-height` as a min-height floor on the wrap, so manual
  // resize remains a hard floor while the primitive handles content height.

  onMount(() => {
    if (!textareaRef) return
    // Park the caret at the start of the input. Click-focus uses the click
    // position, so this only matters for keyboard-driven focus.
    try {
      textareaRef.setSelectionRange(0, 0)
    } catch {
      /* ignore — selection APIs throw on detached elements in some hosts */
    }
  })

  // ── Attachment handling ──

  async function addAttachment(file: File, displayName?: string) {
    const authority = captureApiAuthority()
    if (fileEditorReserved()) return
    if (!canAcceptComposerAttachment()) return
    if (!file) return
    if (composerAttachmentCapacity(attachments(), "file") === 0) {
      showComposerMessage(
        "attachment-file-limit",
        t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
      return
    }
    const sourceName = displayName || file.name
    const mime = file.type || "application/octet-stream"
    const filename = chooseAttachmentFilename(sourceName, mime)
    let token: ComposerUploadToken | undefined
    try {
      const originEpoch = boardStore.selectEpoch
      const capturedInput = captureComposerFile(file)
      const operation = props.resolveAttachmentDirectory(originEpoch, authority)
      token = uploads.register(operation, authority)
      const [captured, resolution] = await Promise.all([capturedInput, operation.promise])
      if (!uploads.isCurrent(token)) throw new DOMException("Attachment input superseded", "AbortError")
      const { directory } = resolution
      const reference = await uploadComposerBytes({ ...captured, filename, directory, authority })
      await uploads.waitForEarlierUploads(token)
      if (!uploads.isCurrent(token)) return
      if (composerAttachmentCapacity(attachments(), "file") === 0) {
        showComposerMessage(
          "attachment-file-limit",
          t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
          {
            title: t("chat.attachment_limit.title"),
            kind: "warning",
          },
        )
        return
      }
      setAttachments((prev) => [...prev, { ...reference, kind: "file" }])
    } catch (err) {
      if (!isApiAuthorityCurrent(authority)) return
      if (err instanceof DOMException && err.name === "AbortError") return
      if (token && (!uploads.has(token) || !ownsWorkspaceSelection(token.operation.selectionEpoch()))) return
      console.warn("[ChatComposer] attachment upload failed for", sourceName, err)
      showComposerMessage(
        "attachment-upload-failed",
        t("chat.attach_upload_failed", { name: sourceName, error: composerDialogErrorMessage(err) }),
        {
          title: t("chat.attach_upload_failed_title"),
          kind: "error",
          details: formatErrorDetails(err),
        },
      )
    } finally {
      if (token) uploads.finish(token)
    }
  }

  function removeAttachment(index: number, origin: HTMLButtonElement) {
    const restoreFocus = document.activeElement === origin
    const epoch = boardStore.selectEpoch
    const authority = captureApiAuthority()
    const draftKey = normalizeComposerDraftKey(props.draftKey)
    const strip = origin.closest(".chat-attachments")
    setAttachments((prev) => prev.filter((_, i) => i !== index))
    if (!restoreFocus) return
    queueMicrotask(() => {
      if (!isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== epoch ||
        normalizeComposerDraftKey(props.draftKey) !== draftKey) return
      if (document.activeElement !== origin && document.activeElement !== document.body) return
      const controls = strip?.isConnected
        ? strip.querySelectorAll<HTMLButtonElement>('[data-ui="chat-attachment-remove"]')
        : undefined
      const target = controls?.[Math.min(index, controls.length - 1)] ?? textareaRef
      if (target?.isConnected && !target.disabled && target.getClientRects().length &&
        !target.closest("[inert], [hidden]")) target.focus({ preventScroll: true })
    })
  }

  async function addFiles(files: readonly File[]): Promise<void> {
    const capacity = composerAttachmentCapacity(attachments(), "file")
    const accepted = files.slice(0, capacity)
    if (files.length > accepted.length) {
      showComposerMessage(
        "attachment-file-limit",
        t("chat.attachment_limit.files", { count: COMPOSER_FILE_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
    }
    // Start every transient clipboard read before any Project activation or upload can suspend the batch.
    await Promise.all(accepted.map((file) => addAttachment(file)))
  }

  async function addFolder(): Promise<void> {
    const authority = captureApiAuthority()
    if (fileEditorReserved()) return
    if (composerAttachmentCapacity(attachments(), "folder") === 0) {
      showComposerMessage(
        "attachment-folder-limit",
        t("chat.attachment_limit.folders", { count: COMPOSER_FOLDER_ATTACHMENT_LIMIT }),
        {
          title: t("chat.attachment_limit.title"),
          kind: "warning",
        },
      )
      return
    }
    const pickerEpoch = boardStore.selectEpoch
    const pickerDirectory = activeProjectDirectory()
    let token: ComposerUploadToken | undefined
    try {
      const selectedPath = await pickDirectory(pickerDirectory || undefined)
      if (!selectedPath || !ownsWorkspaceSelection(pickerEpoch) || !isApiAuthorityCurrent(authority)) return
      const operation = props.resolveAttachmentDirectory(pickerEpoch, authority)
      token = uploads.register(operation, authority)
      const { directory } = await operation.promise
      if (!uploads.isCurrent(token)) throw new DOMException("Directory attachment superseded", "AbortError")
      const reference = await uploadComposerDirectoryReference(selectedPath, directory, authority)
      await uploads.waitForEarlierUploads(token)
      if (!uploads.isCurrent(token)) return
      if (composerAttachmentCapacity(attachments(), "folder") === 0) {
        showComposerMessage(
          "attachment-folder-limit",
          t("chat.attachment_limit.folders", { count: COMPOSER_FOLDER_ATTACHMENT_LIMIT }),
          {
            title: t("chat.attachment_limit.title"),
            kind: "warning",
          },
        )
        return
      }
      setAttachments((prev) => [...prev, { ...reference, kind: "folder", mime: DIRECTORY_REFERENCE_MIME }])
    } catch (err) {
      if (!isApiAuthorityCurrent(authority)) return
      if (err instanceof DOMException && err.name === "AbortError") return
      if (token && (!uploads.has(token) || !ownsWorkspaceSelection(token.operation.selectionEpoch()))) return
      showComposerMessage(
        "attachment-folder-failed",
        t("chat.attach_folder_failed", { error: composerDialogErrorMessage(err) }),
        {
          title: t("chat.attach_upload_failed_title"),
          kind: "error",
          details: formatErrorDetails(err),
        },
      )
    } finally {
      if (token) uploads.finish(token)
    }
  }

  // ── Submit ──

  function submitErrorMessage(error: unknown): string {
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

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (fileEditorReserved()) return
    if (submitting()) return
    if (uploadingCount() > 0) return
    if (!composerEnabled()) return
    if (parkedEditPending() && !localCommand()) return
    if (!modelAvailable() && !localCommand()) return
    if (!hasDraft()) return
    const authoredText = text()
    const trimmed = authoredText.trim()
    const sentAttachments = attachments().map((attachment) => ({ ...attachment }))
    const submittedDraftKey = props.draftKey
    const authority = captureApiAuthority()
    const generation = ++submissionGeneration
    const owns = () => generation === submissionGeneration && isApiAuthorityCurrent(authority)
    const quote = composerQuotation(submittedDraftKey)
    const quotation = quote ? { ...quote } : undefined
    let scope = { key: normalizeComposerDraftKey(submittedDraftKey), epoch: boardStore.selectEpoch }
    let dispatched = false
    let accepted = false
    let acceptedInput: AcceptedSessionInput | undefined
    let revision: ComposerDraftRevision | undefined
    const ownsScope = () => owns() && normalizeComposerDraftKey(props.draftKey) === scope.key && boardStore.selectEpoch === scope.epoch
    setSubmissionError(undefined)
    setSubmitting(true)
    try {
      const command = localCommand()
      if (command?.kind === "goal") {
        writeDraftText(command.text)
        textareaRef?.focus()
        props.onGoal()
        return
      }
      if (command?.kind === "side" && props.onSideChat) {
        await props.onSideChat(command.text, captureComposerDraftRevision(submittedDraftKey))
        return
      }
      if (command?.kind === "fork" && props.onForkConversation) {
        await props.onForkConversation(command.text, captureComposerDraftRevision(submittedDraftKey))
        return
      }
      const directives = resolveComposerMentionDirectives(trimmed, mentionCatalog())
      const requestedLane = pendingSubmitLane
      pendingSubmitLane = undefined
      const queueLane: SessionInboxLane | undefined =
        props.sessionInbox && (busy() || stopping() || sessionInboxHasPending(props.sessionInbox.sessionID))
          ? requestedLane ?? (busy() ? activeBusyLane() : "next_turn")
          : undefined
      const submission: ComposerSubmissionCallbacks = {
        onScope: (key, epoch) => {
          if (!owns()) throw new DOMException("Composer submission retired", "AbortError")
          scope = { key: normalizeComposerDraftKey(key), epoch }
        },
        onDispatch: () => {
          if (!owns() || normalizeComposerDraftKey(props.draftKey) !== scope.key)
            throw new DOMException("Composer submission source superseded", "AbortError")
          scope.epoch = boardStore.selectEpoch
          const currentQuotation = composerQuotation(scope.key)
          if (
            composerDraftText(scope.key) === authoredText &&
            currentQuotation?.text === quotation?.text &&
            currentQuotation?.sessionID === quotation?.sessionID &&
            currentQuotation?.messageID === quotation?.messageID &&
            sameAttachmentReferences(attachments(), sentAttachments)
          ) revision = captureComposerDraftRevision(scope.key)
          dispatched = true
        },
        onAccepted: (input) => {
          if (!dispatched || accepted) return
          accepted = true
          acceptedInput = input
          const current = ownsScope()
          if (current) {
            setSubmitting(false)
            props.onAcceptedSubmit()
          }
          if (!isApiAuthorityCurrent(authority) || !revision || revision.entry.text !== authoredText) return
          if (current && !sameAttachmentReferences(attachments(), sentAttachments)) return
          void clearComposerDraftRevision(revision).then((cleared) => {
            if (
              !cleared ||
              !current ||
              !ownsScope() ||
              composerDraftText(scope.key) ||
              composerQuotation(scope.key) ||
              !sameAttachmentReferences(attachments(), sentAttachments)
            ) return
            writeText("")
            setCaretPosition(0)
            resetMentionInteraction()
            setAttachments([])
            if (textareaRef?.isConnected) {
              try { textareaRef.setSelectionRange(0, 0) } catch { /* detached native input */ }
            }
          })
        },
      }
      await props.onSubmit(
        quotedPrompt(trimmed, quotation),
        sentAttachments,
        false,
        {
          expertSquadIDs: directives.squadIDs,
          missionSkillNames: directives.missionSkillNames,
          queueLane,
        },
        submission,
        authority,
      )
      if (!dispatched) throw new Error("Composer submission completed without crossing the dispatch boundary")
    } catch (error) {
      if (!ownsScope()) return
      if (error instanceof DOMException && error.name === "AbortError") return
      console.error("[ChatComposer] submit failed", error)
      setSubmissionError({
        cause: error,
        acceptedInput,
        outcome: accepted ? "accepted" : dispatched ? "receipt_unconfirmed" : "preparation_failed",
      })
    } finally {
      if (owns()) setSubmitting(false)
    }
  }

  // ── Keyboard: Enter to send, Shift+Enter for newline ──

  function handleKeyDown(e: KeyboardEvent) {
    if (isComposerImeKeyboardEvent(e)) return
    if (mentionMenuOpen()) {
      const query = activeMentionQuery()
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        moveMentionHighlight(e.key === "ArrowDown" ? 1 : -1)
        return
      }
      const confirmOption = selectedMentionOption()
      if ((e.key === "Enter" || e.key === "Tab") && confirmOption) {
        e.preventDefault()
        selectMentionOption(confirmOption)
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        if (query) setDismissedMentionQueryKey(composerMentionQueryKey(query))
        return
      }
    }
    if (!mentionMenuOpen() && !e.defaultPrevented && !e.repeat && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (e.key === "Tab" && takePrediction()) {
        e.preventDefault()
        return
      }
      if (e.key === "Escape" && prediction.text()) {
        e.preventDefault()
        e.stopPropagation()
        prediction.dismiss()
        return
      }
    }
    if ((e.key === "Backspace" || e.key === "Delete") && applyAtomicMentionEdit(e.key)) {
      e.preventDefault()
      return
    }
    if (
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
      applyAtomicMentionNavigation(e.key === "ArrowLeft" ? "left" : "right")
    ) {
      e.preventDefault()
      return
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      const hasPrimaryModifier = e.ctrlKey || e.metaKey
      if (hasPrimaryModifier && !busyQueueModeActive()) return
      e.preventDefault()
      if (!composerEnabled() || primaryAction() === "stop") return
      if (busyQueueModeActive()) {
        pendingSubmitLane = laneForBusyEnterBehavior(busyEnterBehavior(), hasPrimaryModifier)
      } else if (parkedInbox()) {
        pendingSubmitLane = "next_turn"
      } else {
        pendingSubmitLane = undefined
      }
      formRef?.requestSubmit()
    }
  }

  // ── Drag-and-drop ──

  function handleDragOver(e: DragEvent) {
    e.preventDefault()
    if (!canAcceptComposerAttachment()) {
      setDragover(false)
      return
    }
    setDragover(true)
  }

  function handleDragLeave(e: DragEvent) {
    if (!(formRef as HTMLElement).contains(e.relatedTarget as Node)) {
      setDragover(false)
    }
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault()
    setDragover(false)
    if (!canAcceptComposerAttachment()) return
    const files = e.dataTransfer?.files
    if (!files) return
    await addFiles(Array.from(files))
  }

  // ── Paste images ──

  async function handlePaste(e: ClipboardEvent) {
    const files = e.clipboardData?.files
    if (!files || !files.length) return
    e.preventDefault()
    if (!canAcceptComposerAttachment()) return
    await addFiles(Array.from(files))
  }

  // ── Composer resize ──

  function textareaResizeBounds() {
    return composerTextareaResizeBounds(currentUIScale())
  }

  function currentTextareaResizeHeight(): number {
    const bounds = textareaResizeBounds()
    const height = textareaResizeHeight()
    return clampComposerTextareaHeight(height ?? bounds.min, bounds)
  }

  function applyTextareaResizeHeight(height: number) {
    if (!formRef) return
    const nextHeight = clampComposerTextareaHeight(height, textareaResizeBounds())
    setTextareaResizeHeight(nextHeight)
    formRef.style.setProperty("--chat-textarea-height", `${nextHeight}px`)
  }

  function handleResizePointerDown(e: PointerEvent) {
    if (e.button !== 0 || !textareaRef) return
    const handle = e.currentTarget as HTMLElement
    resizeSession = {
      pointerID: e.pointerId,
      startY: e.clientY,
      startHeight: textareaRef.getBoundingClientRect().height,
    }
    handle.setPointerCapture(e.pointerId)
    e.preventDefault()
  }

  function handleResizePointerMove(e: PointerEvent) {
    if (!resizeSession || resizeSession.pointerID !== e.pointerId || !formRef) return
    applyTextareaResizeHeight(resizeSession.startHeight + resizeSession.startY - e.clientY)
  }

  function handleResizePointerEnd(e: PointerEvent) {
    if (!resizeSession || resizeSession.pointerID !== e.pointerId) return
    const handle = e.currentTarget as HTMLElement
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId)
    resizeSession = undefined
  }

  function handleResizeKeyDown(e: KeyboardEvent) {
    const nextHeight = nextComposerTextareaKeyboardHeight(currentTextareaResizeHeight(), e.key, textareaResizeBounds())
    if (nextHeight === undefined) return
    e.preventDefault()
    applyTextareaResizeHeight(nextHeight)
  }

  // ── Send/Stop button rendering (mirrors renderChatComposer SVG logic) ──

  const primaryAction = createMemo(() =>
    composerPrimaryAction({
      activeWork: busy(),
      hasDraft: hasDraft(),
    }),
  )
  const stopMode = createMemo(() => primaryAction() === "stop")
  const stopCopy = () => props.stopAction && COMPOSER_STOP_COPY[props.stopAction.scope]
  const stopLabel = () => {
    const copy = stopCopy()
    return copy && t(copy.label)
  }
  const stopDescription = () => {
    const copy = stopCopy()
    return copy ? t(copy.description) : ""
  }

  const sendDisabledReason = createMemo(() => {
    if (stopMode()) return stopping() ? "stopping" : undefined
    if (submitting() || props.availability === "submitting") return "submitting"
    if (uploadingCount() > 0) return "uploading"
    if (!composerEnabled()) return "unavailable"
    if (parkedEditPending() && !localCommand()) return "queue-edit"
    if (!modelAvailable() && !localCommand()) return "model-required"
    if (!hasDraft()) return "empty"
    return undefined
  })
  const sendDisabled = () => sendDisabledReason() !== undefined

  // Explain the same state that owns Send availability.
  const sendTitle = () => {
    if (stopMode()) return undefined
    const reason = sendDisabledReason()
    if (reason === "submitting") return t("chat.disabled_submitting")
    if (reason === "uploading") return t("chat.attachment_loader.uploading", { count: uploadingCount() })
    if (reason === "unavailable") return props.unavailableReason ?? t("chat.disabled_unavailable")
    if (reason === "queue-edit") return t("queue.finish_edit")
    if (reason === "model-required") return t("chat.disabled_model_required")
    if (reason === "empty") return t("chat.disabled_empty")
    if (localCommand()?.kind === "goal") return t("continuous_goal.open")
    if (busyQueueModeActive()) {
      return t(activeBusyLane() === "next_step" ? "chat.busy_send_steer_title" : "chat.busy_send_queue_title")
    }
    return t("chat.send_title")
  }
  const sendAriaLabel = () => {
    if (stopMode()) return stopLabel()
    if (localCommand()?.kind === "goal") return t("continuous_goal.open")
    if (busyQueueModeActive()) {
      return t(activeBusyLane() === "next_step" ? "chat.busy_send_steer_label" : "chat.busy_send_queue_label")
    }
    return t("chat.send_label")
  }
  const sendLabel = sendAriaLabel
  const launchModeOptions = createMemo<ComposerLaunchModeOption[]>(() => [
    {
      value: "work",
      label: t("chat.composer_mode_work"),
      description: t("chat.composer_mode_work_description"),
      icon: "work",
    },
    {
      value: "code",
      label: t("chat.composer_mode_code"),
      description: t("chat.composer_mode_code_description"),
      icon: "terminal",
    },
    {
      value: "mission",
      label: t("chat.composer_target_mission"),
      description: t("chat.composer_target_mission_description"),
      icon: "mission",
      featured: true,
      badge: t("chat.composer_mode_mission_badge"),
      hint: t("chat.composer_mode_mission_hint"),
    },
  ])
  const selectedLaunchMode = createMemo<ComposerLaunchMode>(() =>
    props.composerIntent.conversationTarget === "mission"
      ? "mission"
      : props.composerIntent.productPillar === "work"
        ? "work"
        : "code",
  )

  function selectLaunchMode(mode: ComposerLaunchMode): void {
    if (!composerEnabled() || busy()) return
    const next: ComposerIntent =
      mode === "mission"
        ? { productPillar: props.composerIntent.productPillar, conversationTarget: "mission" }
        : { productPillar: mode, conversationTarget: "chat" }
    if (
      next.productPillar === props.composerIntent.productPillar &&
      next.conversationTarget === props.composerIntent.conversationTarget
    ) {
      return
    }
    props.onComposerIntentChange(next)
  }

  function handleLaunchModeKeyDown(event: KeyboardEvent, index: number): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const options = launchModeOptions()
    let nextIndex: number | undefined
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % options.length
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + options.length) % options.length
    else if (event.key === "Home") nextIndex = 0
    else if (event.key === "End") nextIndex = options.length - 1
    if (nextIndex === undefined) return
    event.preventDefault()
    const targetOption = options[nextIndex]
    if (!targetOption) return
    selectLaunchMode(targetOption.value)
    const group = (event.currentTarget as HTMLElement | null)?.closest('[role="radiogroup"]')
    group?.querySelector<HTMLButtonElement>(`[data-mode="${targetOption.value}"]`)?.focus()
  }

  const toolbarContextLabel = () => {
    if (!props.conversationActive) return undefined
    const context = composerContext()
    if (!context) return undefined
    if (context.kind === "mission") return t("chat.composer_target_mission")
    if (context.kind === "task") return t("work_ledger.kind.task")
    return t(context.productPillar === "work" ? "chat.composer_mode_work" : "chat.composer_mode_code")
  }
  const toolbarContextIcon = (): IconName | undefined => {
    if (!props.conversationActive) return undefined
    const context = composerContext()
    if (!context) return undefined
    if (context.kind === "mission") return "mission"
    if (context.kind === "task") return "tasks"
    return context.productPillar === "work" ? "work" : "terminal"
  }
  const renderToolbarOptions = () => (
    <div class="composer-toolbar-options" data-presentation={toolbarLayout() === "overflow" ? "menu" : toolbarLayout()}>
      <ComposerReferenceSelector
        disclosure={references}
        text={props.conversationActive ? "" : text()}
        onTextChange={(next) => {
          writeDraftText(next)
          setCaretPosition(next.length)
          queueMicrotask(() => textareaRef?.setSelectionRange(next.length, next.length))
        }}
        skills={props.skills}
        missionSkills={props.missionSkills}
        expertSquads={props.expertSquads}
        expertSquadSearch={props.expertSquadSearch}
        referenceCatalogKey={props.referenceCatalogKey}
        referenceCatalogScopeKey={props.referenceCatalogScopeKey}
        catalogError={props.referenceCatalogError}
        onCatalogRetry={props.onReferenceCatalogRetry}
        onExpertSquadQuery={props.onExpertSquadQuery}
        onInstallMoreExpertSquads={props.onInstallMoreExpertSquads}
        onMarketExpertSquadQuery={props.onMarketExpertSquadQuery}
        onInstallMarketExpertSquad={props.onInstallMarketExpertSquad}
        launchReferences={props.conversationActive ? props.launchContext.references : visibleComposerReferences(text())}
        readOnly={Boolean(props.conversationActive)}
        activePackage={props.launchContext.origin === "task-request" ? props.activeExpertSquadPackage : null}
        referenceOrigin={props.launchContext.origin}
        contextLabel={toolbarContextLabel()}
        contextIcon={toolbarContextIcon()}
        disabled={!props.conversationActive && (!composerEnabled() || busy())}
      />
      <ComposerPermissionControl disclosure={permissions} disabled={!composerEnabled()} />
      <ComposerModelSelector disclosure={models} />
    </div>
  )

  return (
    <div class="chat-composer-stack">
      <Show when={appStore.composerModelIssue}>
        {(issue) => (
          <Feedback
            tone="warning"
            title={t("chat.model_config_failed_title")}
            details={formatErrorDetails(issue().error)}
            actions={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                disabled={issue().retrying}
                onClick={() => void refreshActiveComposerModelFromSession()}
              >
                {t(issue().retrying ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {t("chat.model_config_failed_inline")}
          </Feedback>
        )}
      </Show>
      <Show when={composerQuotation(props.draftKey)}>
        {(quote) => (
          <QuotationChip
            quotation={quote()}
            onRemove={() => {
              if (fileEditorReserved()) return
              setComposerQuotation(props.draftKey, undefined)
              if (textareaRef?.isConnected && !textareaRef.disabled && textareaRef.getClientRects().length &&
                !textareaRef.closest('[inert], [hidden], [aria-hidden="true"]')) textareaRef.focus({ preventScroll: true })
            }}
          />
        )}
      </Show>
      <Show when={submissionError()}>
        {(failure) => (
          <Feedback
            tone={failure().outcome === "preparation_failed" ? "error" : "warning"}
            title={t(
              failure().outcome === "accepted"
                ? "chat.send_accepted_title"
                : failure().outcome === "receipt_unconfirmed"
                  ? "chat.send_unconfirmed_title"
                  : "chat.send_failed_title",
            )}
            details={
              failure().cause instanceof ComposerMentionDirectiveError ? undefined : submitErrorMessage(failure().cause)
            }
            actions={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                onClick={() => setSubmissionError(undefined)}
              >
                {t("common.dismiss")}
              </Button>
            }
          >
            {failure().cause instanceof ComposerMentionDirectiveError
              ? submitErrorMessage(failure().cause)
              : t(
                  failure().outcome === "accepted"
                    ? "chat.send_accepted_inline"
                    : failure().outcome === "receipt_unconfirmed"
                      ? "chat.send_unconfirmed_inline"
                      : "chat.send_failed_inline",
                )}
          </Feedback>
        )}
      </Show>
      {/* Attachments strip */}
      <Show when={canAcceptComposerAttachment() && attachments().length > 0}>
        <div class="chat-attachments" id="chatAttachments">
          <For each={attachments()}>
            {(att, index) => (
              <div
                class="chat-attachment-item"
                role="group"
                title={attachmentDisplayLabel(att, index())}
                aria-label={attachmentDisplayLabel(att, index())}
              >
                <Show
                  when={att.kind === "file" && !att.mime.startsWith("image/")}
                  fallback={
                    <>
                      <Show
                        when={att.kind === "folder"}
                        fallback={
                          <FilePart
                            part={attachmentParts()[index()]!}
                            imageGroup={attachmentParts()}
                            presentation="composer-thumbnail"
                            displayLabel={attachmentDisplayLabel(att, index())}
                          />
                        }
                      >
                        <span class="chat-attachment-icon">
                          <Icon name="folder-open" size="medium" />
                        </span>
                      </Show>
                      <ComposerAttachmentName displayLabel={attachmentDisplayLabel(att, index())} siblings={attachments()} />
                    </>
                  }
                >
                  <ComposerAttachmentPreview attachment={att} displayLabel={attachmentDisplayLabel(att, index())} siblings={attachments()} />
                </Show>
                <Button
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  type="button"
                  data-ui="chat-attachment-remove"
                  data-chrome="icon-action"
                  aria-label={t("chat.attachment.remove", { name: attachmentDisplayLabel(att, index()) })}
                  onClick={(event) => removeAttachment(index(), event.currentTarget)}
                >
                  <Icon name="close" size="compact" />
                </Button>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={uploadingCount() > 0 || attachmentCounts().files > 0 || attachmentCounts().folders > 0}>
        <div class="composer-attachment-loader-count" role="status" aria-live="polite">
          <Show
            when={uploadingCount() > 0}
            fallback={t("chat.attachment_loader.count", {
              files: attachmentCounts().files,
              fileLimit: COMPOSER_FILE_ATTACHMENT_LIMIT,
              folders: attachmentCounts().folders,
              folderLimit: COMPOSER_FOLDER_ATTACHMENT_LIMIT,
            })}
          >
            {t("chat.attachment_loader.uploading", { count: uploadingCount() })}
          </Show>
        </div>
      </Show>

      <Show when={props.sessionInbox}>
        {(inbox) => (
          <QueueDock
            sessionID={inbox().sessionID}
            directory={inbox().directory}
            busy={busy()}
            parkedEditPending={parkedEditPending()}
            disabled={!composerEnabled()}
          />
        )}
      </Show>

      <Show when={!props.conversationActive}>
        <div
          class="composer-launch-modes"
          role="radiogroup"
          aria-label={t("chat.composer_mode_aria_label")}
          data-ui="composer-launch-modes"
          data-selected-mode={selectedLaunchMode()}
        >
          <For each={launchModeOptions()}>
            {(option, index) => {
              const selected = () => selectedLaunchMode() === option.value
              const missionNudge = () => Boolean(option.featured && !selected() && composerEnabled() && !busy())
              return (
                <Tooltip.Root openDelay={180} placement="top" gutter={8} fitViewport>
                  <Tooltip.Trigger
                    as="button"
                    type="button"
                    role="radio"
                    class="composer-launch-mode"
                    data-ui={`composer-mode-${option.value}`}
                    data-mode={option.value}
                    data-selected={selected() ? "true" : "false"}
                    data-nudge={missionNudge() ? "true" : undefined}
                    aria-checked={selected()}
                    tabIndex={selected() ? 0 : -1}
                    disabled={!composerEnabled() || busy()}
                    onClick={() => selectLaunchMode(option.value)}
                    onKeyDown={(event: KeyboardEvent) => handleLaunchModeKeyDown(event, index())}
                  >
                    <Show when={option.featured}>
                      <span class="composer-launch-mode__beacon" aria-hidden="true" />
                    </Show>
                    <span class="composer-launch-mode__icon" aria-hidden="true">
                      <Icon name={option.icon} size="compact" />
                    </span>
                    <span class="composer-launch-mode__label">{option.label}</span>
                    <Show when={option.badge}>
                      {(badge) => <span class="composer-launch-mode__badge">{badge()}</span>}
                    </Show>
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Content class="composer-launch-mode-tooltip">
                      <strong>{option.label}</strong>
                      <span>{option.hint ?? option.description}</span>
                    </Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip.Root>
              )
            }}
          </For>
        </div>
      </Show>

      <form
        ref={formRef}
        id={props.formID ?? "chatForm"}
        class="chat-input"
        data-dragover={dragover() ? "true" : undefined}
        onSubmit={handleSubmit}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div
          class="chat-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-controls={props.textareaID ?? "chatTextarea"}
          aria-label={t("chat.resize_handle")}
          aria-valuemin={Math.round(textareaResizeBounds().min)}
          aria-valuemax={Math.round(textareaResizeBounds().max)}
          aria-valuenow={currentTextareaResizeHeight()}
          tabIndex={0}
          title={t("chat.resize_handle")}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
          onKeyDown={handleResizeKeyDown}
        />

        {/* Compose row: textarea only; all actions live in the bottom toolbar. */}
        <div class="chat-compose-row">
          <div
            class="chat-textarea-wrap"
            data-prediction={prediction.text() ? "true" : undefined}
            data-has-mention={hasMentionPresentation() ? "true" : undefined}
            title={t("chat.tip")}
          >
            <Show when={hasMentionPresentation()}>
              <div
                ref={mentionPresentationRef}
                class="chat-mention-presentation"
                data-ui="chat-mention-presentation"
                aria-hidden="true"
              >
                <For each={mentionPresentation()}>
                  {(segment) => (
                    <Show when={segment.kind} fallback={segment.text}>
                      {(kind) => (
                        <span class="chat-mention-pill" data-mention-kind={kind()}>
                          {segment.text}
                        </span>
                      )}
                    </Show>
                  )}
                </For>
              </div>
            </Show>
            <Show when={prediction.text()}>
              {(value) => (
                <div class="chat-prediction" id="composer-prediction" aria-live="polite">
                  {value()} <kbd aria-hidden="true">Tab</kbd>
                  <span class="chat-prediction-hint">{t("chat.prediction_hint")}</span>
                </div>
              )}
            </Show>
            <AutoGrowTextarea
              surface="composer"
              ref={(el) => {
                textareaRef = el
              }}
              id={props.textareaID ?? "chatTextarea"}
              class="chat-textarea"
              rows={1}
              disabled={!composerEnabled() || fileEditorReserved()}
              placeholder={
                prediction.text() ? "" : props.availability === "submitting"
                  ? t("chat.placeholder_submitting")
                  : composerEnabled()
                    ? busyQueueModeActive()
                      ? t(
                          busyEnterBehavior() === "steer"
                            ? "chat.placeholder_busy_steer"
                            : "chat.placeholder_busy_queue",
                        )
                      : props.placeholder?.trim() || t("chat.placeholder")
                    : props.unavailableReason ?? t("chat.placeholder_disabled")
              }
              title={t("chat.tip")}
              value={text()}
              data-ui={props.textareaDataUI}
              aria-autocomplete={prediction.text() ? "inline" : "list"}
              aria-describedby={prediction.text() ? "composer-prediction" : undefined}
              aria-controls={mentionMenuOpen() ? "composerMentionListbox" : undefined}
              aria-expanded={mentionMenuOpen() ? "true" : "false"}
              onCompositionStart={() => {
                prediction.dismiss()
                setComposing(true)
              }}
              onCompositionEnd={() => setComposing(false)}
              onInput={(e) => {
                // Removing the preview changes the placeholder. AutoGrowTextarea must
                // see the new draft in that same update or it restores the old value.
                const { value, selectionStart } = e.currentTarget
                batch(() => {
                  prediction.dismiss()
                  writeDraftText(value)
                  setCaretPosition(selectionStart ?? value.length)
                  resetMentionInteraction()
                })
              }}
              onScroll={syncMentionPresentationScroll}
              onFocus={() => {
                setFocused(true)
                updateCaretFromTextarea()
              }}
              onBlur={() => setFocused(false)}
              onKeyDown={handleKeyDown}
              onKeyUp={updateCaretFromTextarea}
              onClick={updateCaretFromTextarea}
              onSelect={updateCaretFromTextarea}
              onPaste={handlePaste}
            />
            <Show when={mentionMenuOpen()}>
              <ComposerMentionMenu
                categories={mentionCatalog().categories}
                options={activeMentionOptions()}
                selectedKey={selectedMentionOption()?.key ?? ""}
                error={props.referenceCatalogError}
                loading={squadMentionLoading()}
                onRetry={props.onReferenceCatalogRetry ? () => props.onReferenceCatalogRetry?.(
                  activeSquadMentionQuery()?.query ?? "",
                  composerMentionDirectiveRanges(text())
                    .filter((directive) => directive.kind === "squad")
                    .map((directive) => directive.value),
                ) : undefined}
                onHighlight={(option) => setHighlightedMentionKey(option.key)}
                onSelect={selectMentionOption}
              />
            </Show>
          </div>
        </div>

        <Show when={showLargeRequestWarning()}>
          <div class="chat-input-warning" role="status" aria-live="polite">
            <Icon name="info-circle" />
            <span>{t("chat.large_input_warning")}</span>
          </div>
        </Show>

        {/* Compose meta. The drag/resize tip is now a
         * native title on the textarea — appears only on hover so the row
         * stays clean. */}
        <div ref={toolbarRef} class="chat-compose-meta" data-layout={toolbarLayout()}>
          <div class="chat-compose-meta-left">
            <ComposerAttachmentLoaders
              draftTarget={!busy() && !attachments().length && !text() ? props.draftKey : undefined}
              disabled={!canAcceptComposerAttachment() || uploadingCount() > 0}
              parallelism={runControlState().parallelism}
              unattended={runControlState().unattended}
              runControlBusy={savingRunControl() !== null || busy()}
              parallelismFailure={parallelismFailure()}
              onFiles={addFiles}
              onFolder={addFolder}
              onParallelismChange={setParallelism}
              onUnattendedChange={setUnattended}
              onGoal={props.onGoal}
            />
            <Show when={toolbarLayout() === "overflow"} fallback={renderToolbarOptions()}>
              <Popover.Root
                open={overflowOpen()}
                onOpenChange={(open) => {
                  if (!open) {
                    references.close()
                    permissions.close()
                    models.close()
                  }
                  setOverflowOpen(open)
                }}
                placement="top-start"
                gutter={8}
                fitViewport
              >
                <Popover.Trigger
                  as={Button}
                  ref={(element: HTMLButtonElement) => {
                    overflowTrigger = element
                  }}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  class="composer-overflow-trigger"
                  aria-label={t("chat.composer_more_controls")}
                  title={t("chat.composer_more_controls")}
                >
                  <Icon name="more-horizontal" size="medium" />
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    ref={(element) => {
                      overflowContent = element
                    }}
                    class="composer-toolbar-popover"
                  >
                    <strong class="composer-toolbar-popover-heading">{t("chat.composer_more_controls")}</strong>
                    {renderToolbarOptions()}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </Show>
          </div>
          <div class="chat-compose-meta-right">
            <Show when={busyQueueModeActive()}>
              <Tooltip.Root openDelay={160} placement="top" gutter={8} fitViewport>
                <Tooltip.Trigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="mini"
                  tone={busyEnterBehavior() === "steer" ? "accent" : "neutral"}
                  class="composer-busy-mode-toggle"
                  data-ui="composer-busy-mode-toggle"
                  data-behavior={busyEnterBehavior()}
                  aria-label={t(
                    busyEnterBehavior() === "steer"
                      ? "chat.busy_mode_steer_aria"
                      : "chat.busy_mode_queue_aria",
                  )}
                  onClick={() => setBusyEnterBehavior(busyEnterBehavior() === "queue" ? "steer" : "queue")}
                >
                  <Icon name={busyEnterBehavior() === "steer" ? "arrow-up-right" : "inbox"} size="compact" />
                  <span>
                    {t(busyEnterBehavior() === "steer" ? "chat.busy_mode_steer" : "chat.busy_mode_queue")}
                  </span>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content>
                    {t(
                      busyEnterBehavior() === "steer"
                        ? "chat.busy_mode_steer_hint"
                        : "chat.busy_mode_queue_hint",
                    )}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Show>
            <Show when={busy() && !stopMode()}>
              <Tooltip.Root openDelay={160} placement="top" gutter={8} fitViewport disabled={!stopDescription()}>
                <Tooltip.Trigger
                  as={Button}
                  id={props.stopID ?? "btnTaskInterrupt"}
                  variant="ghost"
                  size="icon"
                  tone="danger"
                  type="button"
                  data-ui="composer-active-stop"
                  data-busy="true"
                  disabled={stopping()}
                  aria-label={stopLabel()}
                  onClick={(event) => {
                    event.preventDefault()
                    props.stopAction?.run()
                  }}
                >
                  <span class="chat-send-icon" aria-hidden="true">
                    <Icon name="stop" size="medium" />
                  </span>
                  <span class="chat-send-label">{stopLabel()}</span>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content>{stopDescription()}</Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Show>
            {/* Send / Stop button */}
            <Tooltip.Root openDelay={160} placement="top" gutter={8} fitViewport disabled={!stopMode() || !stopDescription()}>
              <Tooltip.Trigger
                as={Button}
                id={stopMode() ? (props.stopID ?? "btnTaskInterrupt") : (props.sendID ?? "chatSend")}
                variant="solid"
                size="icon"
                tone={stopMode() ? "danger" : "neutral"}
                type={stopMode() ? "button" : "submit"}
                data-ui={props.sendDataUI}
                data-busy={stopMode() ? "true" : undefined}
                data-mode={primaryAction()}
                disabled={sendDisabled()}
                title={sendTitle()}
                aria-label={sendAriaLabel()}
                onClick={(e) => {
                  if (stopMode()) {
                    e.preventDefault()
                    props.stopAction?.run()
                  }
                }}
              >
                <span class="chat-send-icon" aria-hidden="true">
                  <Show when={stopMode()} fallback={<Icon name="arrow-up" size="medium" />}>
                    <Icon name="stop" size="medium" />
                  </Show>
                </span>
                <span class="chat-send-label">{sendLabel()}</span>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content>{stopDescription()}</Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </div>
        </div>
      </form>
      <FloatingStatusHud variant="composer" goalHud={props.goalHud} />
    </div>
  )
}
