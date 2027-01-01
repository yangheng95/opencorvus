import { Popover, focusPopoverContainer } from "../ui/Popover"
import { For, Show } from "solid-js"
import { t } from "../../utils/i18n"
import { guardNativeFormEnter, isFormSubmitShortcut } from "../../utils/keyboard"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { VcsCommitForm } from "../VcsCommitForm"
import { Dialog } from "../ui/Dialog"
import { Feedback } from "../ui/Feedback"
import { TextField } from "../ui/TextField"
import {
  type ProjectRuntimeStatusPanelProps,
  localEnvironmentFeedbackMessage,
  localEnvironmentFeedbackTone,
} from "./model"
import { createRuntimeShell } from "./runtime-shell"

function ProjectRuntimeStatusPanel(props: ProjectRuntimeStatusPanelProps) {
  const { controller, PanelShell } = createRuntimeShell(props)
  const {
    environmentAnchorShift, panelExpanded, git, localEnvironmentOpen, localEnvironmentFormID, runtimePanelOpen,
    localEnvironmentName, setLocalEnvironmentName, localEnvironmentVariables, localEnvironmentSetupScript,
    setLocalEnvironmentSetupScript, localEnvironmentPending, localEnvironmentBusy, localEnvironmentFeedback,
    setLocalEnvironmentFeedback, localEnvironmentFinished, gitTone, branchLabel, triggerTitle, setRuntimePanelOpen,
    localEnvironmentActionLabel, closeLocalEnvironmentEditor, addLocalEnvironmentVariable,
    updateLocalEnvironmentVariable, removeLocalEnvironmentVariable, saveLocalEnvironment, checkSavedLocalEnvironment,
    closeGitAction, focusGitAction, warmRuntimeProjections, bindings,
  } = controller

  return (
    <>
      <span class="project-runtime-trigger-anchor">
        <Popover.Root
          open={runtimePanelOpen()}
          onOpenChange={setRuntimePanelOpen}
          placement="bottom-end"
          gutter={8}
          shift={-environmentAnchorShift()}
          fitViewport
        >
          <Popover.Trigger
            as={Button}
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="chat-header-toolbar-toggle"
            data-ui="project-runtime-status-dropdown"
            ref={(element) => {
              bindings.runtimePanelTrigger = element
            }}
            data-vcs-tone={gitTone()}
            data-expanded={runtimePanelOpen() ? "" : undefined}
            title={triggerTitle()}
            aria-label={triggerTitle()}
            aria-haspopup="dialog"
            aria-controls={runtimePanelOpen() ? "projectRuntimeStatusPanel" : undefined}
            aria-expanded={runtimePanelOpen()}
            onPointerEnter={warmRuntimeProjections}
            onFocus={warmRuntimeProjections}
          >
            <Icon name="runtime-environment" size="medium" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              class="project-runtime-status-panel"
              id="projectRuntimeStatusPanel"
              data-expanded={String(panelExpanded())}
              aria-label={triggerTitle()}
              onOpenAutoFocus={focusPopoverContainer}
            >
              <PanelShell />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {props.trailingAction}
      </span>
      <Dialog
        id="projectRuntimeLocalEnvironmentDialog"
        open={localEnvironmentOpen()}
        title={localEnvironmentActionLabel()}
        overlayClass="project-runtime-local-environment-dialog-overlay"
        formClass="project-runtime-local-environment-dialog-form"
        backdropClose={!localEnvironmentBusy()}
        draggable={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (bindings.localEnvironmentNameInput?.isConnected) bindings.localEnvironmentNameInput.focus()
        }}
        returnFocusTarget={() => (props.anchorVisible ? bindings.runtimePanelTrigger : undefined)}
        onClose={() => closeLocalEnvironmentEditor()}
        footer={
          <>
            <Show when={localEnvironmentFeedback()} keyed>
              {(feedback) => (
                <Feedback
                  tone={localEnvironmentFeedbackTone(feedback)}
                  data-ui="project-runtime-local-environment-feedback"
                  details={"diagnostic" in feedback ? feedback.diagnostic : undefined}
                  actions={
                    "patch" in feedback || feedback.kind === "conflict" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        aria-disabled={localEnvironmentBusy() || undefined}
                        aria-busy={localEnvironmentPending() === "checking" || undefined}
                        ref={(element) => {
                          bindings.localEnvironmentCheckControl = element
                        }}
                        onClick={() => {
                          if (!localEnvironmentBusy()) void checkSavedLocalEnvironment()
                        }}
                      >
                        {t(
                          localEnvironmentPending() === "checking"
                            ? "project_runtime.local_environment_checking_saved_values"
                            : feedback.kind === "conflict"
                              ? "project_runtime.local_environment_merge_saved"
                              : "project_runtime.local_environment_check_saved_values",
                        )}
                      </Button>
                    ) : undefined
                  }
                >
                  {localEnvironmentFeedbackMessage(feedback)}
                </Feedback>
              )}
            </Show>
            <Show when={!localEnvironmentFinished()}>
              <Button
                type="button"
                variant="outline"
                size="md"
                tone="neutral"
                aria-disabled={localEnvironmentBusy() || undefined}
                onClick={closeLocalEnvironmentEditor}
              >
                {t("common.cancel")}
              </Button>
            </Show>
            <Button
              type={localEnvironmentFinished() ? "button" : "submit"}
              form={localEnvironmentFormID}
              variant="solid"
              size="md"
              tone="accent"
              data-ui="project-runtime-local-environment-save"
              ref={(element) => {
                bindings.localEnvironmentPrimaryControl = element
              }}
              aria-disabled={localEnvironmentBusy() || undefined}
              aria-busy={localEnvironmentPending() === "saving" || undefined}
              onClick={(event) => {
                if (localEnvironmentBusy()) {
                  event.preventDefault()
                  return
                }
                if (!localEnvironmentFinished()) return
                event.preventDefault()
                closeLocalEnvironmentEditor()
              }}
            >
              {t(
                localEnvironmentFinished()
                  ? "common.close"
                  : localEnvironmentPending() === "saving"
                    ? "common.saving"
                    : "common.save",
              )}
            </Button>
          </>
        }
      >
        <form
          id={localEnvironmentFormID}
          class="project-runtime-local-environment-dialog"
          data-ui="project-runtime-local-environment-dialog"
          noValidate
          onKeyDown={(event) => {
            guardNativeFormEnter(event)
          }}
          onSubmit={(event) => {
            event.preventDefault()
            void saveLocalEnvironment()
          }}
        >
          <p class="project-runtime-local-environment-description">
            {t("project_runtime.local_environment_description")}
          </p>
          <TextField.Root as="label">
            <TextField.Label>{t("project_runtime.local_environment_name")}</TextField.Label>
            <TextField.Input
              data-ui="project-runtime-local-environment-name"
              autocomplete="off"
              ref={(element) => {
                bindings.localEnvironmentNameInput = element
              }}
              value={localEnvironmentName()}
              placeholder={t("project_runtime.local_environment_default_name")}
              readOnly={localEnvironmentBusy()}
              onInput={(event) => {
                if (localEnvironmentBusy()) return
                setLocalEnvironmentName(event.currentTarget.value)
                setLocalEnvironmentFeedback(undefined)
              }}
            />
          </TextField.Root>
          <div class="project-runtime-local-environment-variable-section">
            <div class="project-runtime-local-environment-variable-head">
              <span class="oc-section-heading">{t("project_runtime.local_environment_variables")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="project-runtime-local-environment-add-variable"
                aria-disabled={localEnvironmentBusy() || undefined}
                onClick={() => {
                  if (!localEnvironmentBusy()) addLocalEnvironmentVariable()
                }}
              >
                <Icon name="plus" size="compact" />
                <span>{t("project_runtime.local_environment_add_variable")}</span>
              </Button>
            </div>
            <Show
              when={localEnvironmentVariables.length > 0}
              fallback={
                <div class="project-runtime-local-environment-empty">
                  {t("project_runtime.local_environment_variables_empty")}
                </div>
              }
            >
              <div class="project-runtime-local-environment-variable-list">
                <For each={localEnvironmentVariables}>
                  {(variable) => (
                    <div class="project-runtime-local-environment-variable-row">
                      <TextField.Root as="label">
                        <TextField.Label>{t("project_runtime.local_environment_key")}</TextField.Label>
                        <TextField.Input
                          data-ui="project-runtime-local-environment-key"
                          spellcheck={false}
                          autocomplete="off"
                          autocapitalize="off"
                          value={variable.key}
                          readOnly={localEnvironmentBusy()}
                          onInput={(event) =>
                            updateLocalEnvironmentVariable(variable.id, "key", event.currentTarget.value)
                          }
                        />
                      </TextField.Root>
                      <TextField.Root as="label">
                        <TextField.Label>{t("project_runtime.local_environment_value")}</TextField.Label>
                        <TextField.Input
                          data-ui="project-runtime-local-environment-value"
                          spellcheck={false}
                          autocomplete="off"
                          autocapitalize="off"
                          value={variable.value}
                          readOnly={localEnvironmentBusy()}
                          onInput={(event) =>
                            updateLocalEnvironmentVariable(variable.id, "value", event.currentTarget.value)
                          }
                        />
                      </TextField.Root>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        tone="danger"
                        data-ui="project-runtime-local-environment-remove-variable"
                        data-variable-id={String(variable.id)}
                        title={t("project_runtime.local_environment_remove_variable")}
                        aria-label={t("project_runtime.local_environment_remove_variable")}
                        aria-disabled={localEnvironmentBusy() || undefined}
                        onClick={() => {
                          if (!localEnvironmentBusy()) removeLocalEnvironmentVariable(variable.id)
                        }}
                      >
                        <Icon name="delete" size="compact" />
                      </Button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <TextField.Root as="label" variant="multiline">
            <TextField.Label>{t("project_runtime.local_environment_setup_script")}</TextField.Label>
            <TextField.TextArea
              data-ui="project-runtime-local-environment-setup-script"
              rows={5}
              spellcheck={false}
              autocomplete="off"
              autocapitalize="off"
              value={localEnvironmentSetupScript()}
              readOnly={localEnvironmentBusy()}
              onInput={(event) => {
                if (localEnvironmentBusy()) return
                setLocalEnvironmentSetupScript(event.currentTarget.value)
                setLocalEnvironmentFeedback(undefined)
              }}
              onKeyDown={(event) => {
                if (!isFormSubmitShortcut(event, true) || localEnvironmentBusy() || localEnvironmentFinished()) return
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }}
            />
            <TextField.Description>{t("project_runtime.local_environment_setup_script_hint")}</TextField.Description>
          </TextField.Root>
        </form>
      </Dialog>
      <Dialog
        id="projectRuntimeGitDialog"
        open={git.open()}
        title={
          <span class="project-runtime-git-dialog-title">
            <Icon name="git-branch" size="medium" />
            <span>{git.confirmation()?.expectedBranch || t("project_runtime.local")}</span>
          </span>
        }
        headerActions={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-ui="project-runtime-git-dialog-close"
            title={t("common.close")}
            aria-label={t("common.close")}
            onClick={() => closeGitAction()}
          >
            <Icon name="close" />
          </Button>
        }
        overlayClass="project-runtime-git-dialog-overlay"
        formClass="project-runtime-git-dialog-form"
        draggable={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusGitAction()
        }}
        returnFocusTarget={() => (props.anchorVisible ? bindings.runtimePanelTrigger : undefined)}
        onClose={() => closeGitAction()}
      >
        <div class="project-runtime-git-dialog-body" data-ui="project-runtime-git-dialog">
          <VcsCommitForm controller={git} branchLabel={branchLabel()} />
        </div>
      </Dialog>
    </>
  )
}

export function ProjectRuntimeToolbarActions(props: ProjectRuntimeStatusPanelProps) {
  return (
    <div class="project-runtime-toolbar-actions" data-ui="project-runtime-toolbar-actions">
      <ProjectRuntimeStatusPanel {...props} />
    </div>
  )
}
