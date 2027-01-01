import { createSignal, createEffect, For, Show } from "solid-js"
import type { JSX } from "solid-js"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { DropdownMenu } from "./ui/DropdownMenu"
import { TextField } from "./ui/TextField"
import { isFormSubmitShortcut } from "../utils/keyboard"
import { formatNumber, localeTag, t, tc } from "../utils/i18n"
import { formatErrorDetails } from "../services/diagnostics"
import { Icon } from "./ui/Icon"
import { Feedback } from "./ui/Feedback"
import { Button } from "./ui/Button"
import { type ComposerDraftRevision, launcherDraftTransfer, otherLauncherDrafts, takeLauncherDraft } from "../services/composer-draft"
import { getHostTransport } from "../services/host-transport-runtime"
import { showComposerMessage, SUPPORTED_COMPOSER_FILE_ACCEPT } from "./ChatComposer.shared"

interface ComposerAttachmentLoadersProps {
  draftTarget?: string
  intent: ComposerIntent
  disabled: boolean
  attachmentsDisabled: boolean
  goalDisabled?: boolean
  referencesDisabled: boolean
  referencesReadOnly: boolean
  referenceCount: number
  referenceContextLabel?: string
  referenceActivePackageName?: string
  anchorRef?: (element: HTMLDivElement) => void
  triggerRef?: (element: HTMLButtonElement) => void
  parallelism: number | null
  questionExpiry: boolean | null
  runControlBusy: boolean
  parallelismFailure?: { cause: unknown }
  pickerTarget?: () => string
  onFiles: (files: readonly File[]) => void | Promise<void>
  onFolder: () => void | Promise<void>
  onOpenReferences: () => void
  onParallelismChange: (value: number) => void
  onQuestionExpiryChange: (enabled: boolean) => void
  onGoal?: () => void
}

export function ComposerAttachmentLoaders(props: ComposerAttachmentLoadersProps): JSX.Element {
  let fileInputRef: HTMLInputElement | undefined
  let parallelismInput: HTMLInputElement | undefined
  let pendingActionAfterClose: (() => void) | undefined
  const canPickFolder = getHostTransport().capabilities.nativeCommands["workspace.pickDir"]
  const [parallelismDraft, setParallelismDraft] = createSignal("")
  const parallelismValue = () => Number(parallelismDraft())
  const validParallelism = () => Number.isSafeInteger(parallelismValue()) && parallelismValue() > 0
  const canSaveParallelism = () =>
    !props.runControlBusy && props.parallelism !== null && validParallelism() && parallelismValue() !== props.parallelism
  const [otherDrafts, setOtherDrafts] = createSignal<ComposerDraftRevision[]>([])
  const referenceCountText = () => new Intl.NumberFormat(localeTag()).format(props.referenceCount)
  const referenceReadOnlyBadge = () => props.referenceActivePackageName || props.referenceContextLabel
  const referenceMenuTitle = () => {
    if (!props.referencesReadOnly) return t("chat.references.trigger")
    const badge = referenceReadOnlyBadge()
    return badge ? `${t("chat.references.trigger")} — ${badge}` : t("chat.references.view")
  }

  async function takeDraft(draft: ComposerDraftRevision) {
    const target = props.draftTarget
    try {
      if (target && await takeLauncherDraft(draft, target, props.intent)) return
    } catch (cause) {
      showComposerMessage("draft-storage", t("chat.draft_storage_failed"), { kind: "warning", details: formatErrorDetails(cause) })
      return
    }
    showComposerMessage("draft-changed", t("chat.draft_move_changed"), { kind: "warning" })
  }

  createEffect(() => {
    const saved = props.parallelism
    if (!props.runControlBusy && !props.parallelismFailure) setParallelismDraft(String(saved ?? ""))
  })

  function commitParallelism(): void {
    if (canSaveParallelism()) props.onParallelismChange(parallelismValue())
  }

  let fileOwner: { target?: string } | undefined
  function openFilePicker(): void {
    if (props.attachmentsDisabled) return
    fileOwner = { target: props.pickerTarget?.() }
    fileInputRef?.click()
  }

  function openFolderPicker(): void {
    if (props.attachmentsDisabled || !canPickFolder) return
    void props.onFolder()
  }

  function handleFileSelection(event: Event): void {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ""
    const owner = fileOwner
    fileOwner = undefined
    if (!owner || !input.isConnected || !files.length || props.attachmentsDisabled || owner.target !== props.pickerTarget?.()) return
    void props.onFiles(files)
  }

  return (
    <div ref={props.anchorRef} class="composer-attachment-loaders" data-ui="composer-attachment-loaders">
      <input
        ref={fileInputRef}
        class="composer-attachment-input"
        data-ui="composer-file-input"
        type="file"
        multiple
        accept={SUPPORTED_COMPOSER_FILE_ACCEPT}
        disabled={props.attachmentsDisabled}
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFileSelection}
      />
      <DropdownMenu.Root
        placement="top-start"
        gutter={6}
        fitViewport
        onOpenChange={(open) => {
          if (open) pendingActionAfterClose = undefined
          setOtherDrafts(open && props.draftTarget ? otherLauncherDrafts(props.draftTarget) : [])
        }}
      >
        <DropdownMenu.Trigger
          as={Button}
          ref={props.triggerRef}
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
          <DropdownMenu.Content
            class="composer-attachment-menu"
            onCloseAutoFocus={(event) => {
              const action = pendingActionAfterClose
              if (!action) return
              pendingActionAfterClose = undefined
              event.preventDefault()
              action()
            }}
          >
            <DropdownMenu.Item
              as="button"
              type="button"
              class="composer-attachment-menu-item"
              data-ui="composer-file-loader-trigger"
              disabled={props.attachmentsDisabled}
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
              disabled={props.attachmentsDisabled || !canPickFolder}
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
            <DropdownMenu.Item
              as="button"
              type="button"
              class="composer-attachment-menu-item composer-attachment-menu-item--command"
              data-ui={props.referencesReadOnly ? "composer-reference-view-trigger" : "composer-reference-select-trigger"}
              aria-haspopup="dialog"
              disabled={props.referencesDisabled}
              title={referenceMenuTitle()}
              onSelect={() => {
                pendingActionAfterClose = props.onOpenReferences
              }}
            >
              <Icon
                name={props.referencesReadOnly && props.referenceActivePackageName ? "expert-squad" : "expert-squad-catalog"}
                size="medium"
              />
              <span>{t("chat.references.trigger")}</span>
              <Show
                when={!props.referencesReadOnly}
                fallback={
                  <Show when={referenceReadOnlyBadge()}>
                    {(badge) => <span class="composer-reference-menu-context">{badge()}</span>}
                  </Show>
                }
              >
                <Show when={props.referenceCount > 0}>
                  <span class="composer-reference-menu-count">{referenceCountText()}</span>
                </Show>
              </Show>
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
                      {(draft) => {
                        const transfer = launcherDraftTransfer(draft.entry)
                        return (
                          <DropdownMenu.Item class="composer-draft-menu-item" disabled={!transfer.movable}
                            onSelect={() => void takeDraft(draft)}>
                            <span>{transfer.preview || tc("queue.attachments_count", transfer.attachmentCount)}</span>
                            <Show when={transfer.movable && transfer.retained}>
                              <small>{tc("chat.draft_attachments_stay", transfer.attachmentCount)}</small>
                            </Show>
                            <time>{new Date(draft.entry.updated).toLocaleString(localeTag(), {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}</time>
                          </DropdownMenu.Item>
                        )
                      }}
                    </For>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            </Show>
            <Show when={props.onGoal}>
              {(openGoal) => (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="composer-attachment-menu-item composer-attachment-menu-item--command"
                    data-ui="composer-goal-trigger"
                    disabled={props.goalDisabled}
                    onSelect={() => {
                      pendingActionAfterClose = openGoal()
                    }}
                  >
                    <Icon name="goals" size="medium" />
                    <span>{t("continuous_goal.title")}</span>
                    <span class="composer-attachment-menu-command">/goal</span>
                  </DropdownMenu.Item>
                </>
              )}
            </Show>
            <DropdownMenu.Separator />
            <DropdownMenu.Sub
              gutter={6}
              onOpenChange={(open) => {
                if (open && !props.runControlBusy) setParallelismDraft(String(props.parallelism ?? ""))
              }}
            >
              <DropdownMenu.SubTrigger
                class="composer-attachment-menu-item composer-runtime-menu-item"
                data-ui="composer-parallelism-control"
                disabled={props.parallelism === null || props.runControlBusy}
                aria-disabled={props.runControlBusy || undefined}
                textValue={t("chat.parallelism")}
                title={t("chat.parallelism_hint")}
              >
                <Icon class="composer-runtime-menu-icon" name="workflow" size="medium" />
                <span>{t("chat.parallelism")}</span>
                <output class="composer-runtime-menu-value" aria-live="polite">
                  {props.parallelism !== null ? formatNumber(props.parallelism) : "—"}
                </output>
                <Icon class="composer-runtime-menu-chevron" name="chevron" />
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent
                  class="composer-parallelism-menu"
                  onFocus={(event) => {
                    if (event.target === event.currentTarget) parallelismInput?.select()
                  }}
                >
                  <div
                    class="composer-parallelism-content"
                    onKeyDown={(event) => {
                      if (event.key === "Tab") event.stopPropagation()
                    }}
                  >
                    <Show when={props.parallelism !== null}>
                      <TextField.Root size="sm" invalid={!validParallelism()} aria-busy={props.runControlBusy}>
                        <TextField.Label>{t("chat.parallelism")}</TextField.Label>
                        <div class="composer-parallelism-edit">
                          <TextField.Input
                            ref={parallelismInput}
                            aria-label={t("chat.parallelism")}
                            type="number"
                            min="1"
                            step="1"
                            value={parallelismDraft()}
                            readOnly={props.runControlBusy}
                            onInput={(event) => setParallelismDraft(event.currentTarget.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") return
                              event.stopPropagation()
                              if (!isFormSubmitShortcut(event, false)) return
                              event.preventDefault()
                              commitParallelism()
                            }}
                          />
                          <Button size="sm" variant="solid" tone="accent" disabled={!canSaveParallelism()} onClick={commitParallelism}>
                            {t("common.save")}
                          </Button>
                        </div>
                        <Show when={!validParallelism()}>
                          <TextField.ErrorMessage>{t("chat.parallelism_invalid")}</TextField.ErrorMessage>
                        </Show>
                        <TextField.Description>{t("chat.parallelism_hint")}</TextField.Description>
                      </TextField.Root>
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
              data-ui="composer-question-expiry-control"
              checked={props.questionExpiry === true}
              disabled={props.questionExpiry === null || props.runControlBusy}
              aria-disabled={props.runControlBusy || undefined}
              aria-busy={props.runControlBusy || undefined}
              onChange={(checked) => {
                if (!props.runControlBusy) props.onQuestionExpiryChange(checked)
              }}
              textValue={t("chat.question_expiry")}
              title={t("chat.question_expiry_hint")}
            >
              <Icon class="composer-runtime-menu-icon" name="avatar-assistant" size="medium" />
              <span>{t("chat.question_expiry")}</span>
              <Show when={props.questionExpiry}><Icon name="check" size="compact" /></Show>
            </DropdownMenu.CheckboxItem>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}
