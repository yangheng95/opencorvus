import { Show } from "solid-js"
import type { createVcsCommitController, VcsCommitAction } from "../services/vcs-commit-controller"
import { isVcsBranchChange, VcsCommitMessageError } from "../services/meta"
import { formatErrorDetails, formatErrorSummary } from "../utils/error-details"
import { t } from "../utils/i18n"
import { isFormSubmitShortcut } from "../utils/keyboard"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

type Controller = ReturnType<typeof createVcsCommitController>

export function VcsCommitForm(props: {
  controller: Controller
  drawer?: boolean
  branchLabel: string
  inputRef?: (element: HTMLTextAreaElement) => void
}) {
  const git = props.controller
  const drawer = props.drawer
  let messageInputEl: HTMLTextAreaElement | undefined
  const pending = (action: VcsCommitAction) => git.pendingAction() === action
  const scopeLabel = () => t(git.scope() === "all" ? "git_review.commit_all" : "git_review.commit_staged")
  const failure = () => {
    const result = git.result()
    const push = git.pushResult()
    return result && "error" in result ? result.error : push?.ok === false ? push.error : undefined
  }
  const confirmAndRestoreFocus = (trigger: HTMLButtonElement) => {
    const hadFocus = document.activeElement === trigger
    git.confirm()
    if (!hadFocus) return
    queueMicrotask(() => {
      const active = document.activeElement
      if (active && active !== document.body && active.isConnected) return
      if (messageInputEl?.isConnected && !messageInputEl.disabled && messageInputEl.getClientRects().length > 0) {
        messageInputEl.focus({ preventScroll: true })
      }
    })
  }
  return (
    <>
      <Show when={git.branchChanged()}>
        <Feedback
          tone="warning"
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              disabled={!git.info()}
              aria-disabled={git.busy() || undefined}
              aria-busy={git.busy() || undefined}
              onClick={(event) => confirmAndRestoreFocus(event.currentTarget)}
            >
              {t("project_runtime.git_use_current_branch", { branch: props.branchLabel })}
            </Button>
          }
        >
          {t("project_runtime.git_branch_changed", { branch: props.branchLabel })}
        </Feedback>
      </Show>
      <Show when={git.scopeChanged() && !git.branchChanged() && git.scope()}>
        <Feedback
          tone="warning"
          data-ui="vcs-commit-scope-changed"
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="vcs-commit-confirm-scope"
              aria-disabled={git.busy() || undefined}
              aria-busy={git.busy() || undefined}
              onClick={(event) => confirmAndRestoreFocus(event.currentTarget)}
            >
              {t("git_review.confirm_scope_action", { scope: scopeLabel() })}
            </Button>
          }
        >
          {t("git_review.scope_changed_notice", { scope: scopeLabel() })}
        </Feedback>
      </Show>
      <Show when={git.scope() || git.message() || git.generating()}>
        <div class="changes-commit-drawer__header">
          <Show when={git.scope()}>
            <span class="changes-commit-drawer__title">{scopeLabel()}</span>
          </Show>
          <Button type="button" variant="ghost" tone="neutral" size="sm"
            data-ui={drawer ? "changes-commit-generate" : "project-runtime-regenerate-commit-message"}
            disabled={!git.generating() && (!git.staticReady() || !git.scope() || git.scopeChanged())}
            aria-disabled={(!git.generating() && git.busy()) || undefined}
            aria-busy={git.generating() || undefined}
            onClick={git.generate}>
            <Icon name={git.generating() ? "loading" : "refresh"} size="compact" />
            <span>{t(git.generating() ? "common.stop" : "diff.commit.generate")}</span>
          </Button>
        </div>
        <AutoGrowTextarea
          ref={(el) => {
            messageInputEl = el
            props.inputRef?.(el)
          }}
          class={drawer ? "changes-commit-drawer__input" : "project-runtime-commit-message"}
          data-ui={drawer ? "changes-commit-input" : "project-runtime-commit-message"}
          value={git.draft() ?? git.message()}
          placeholder={
            git.generating()
              ? t("project_runtime.commit_message_generating")
              : t("project_runtime.commit_message_placeholder")
          }
          aria-label={t("project_runtime.commit_message")}
          readOnly={git.generating() || git.busy()}
          onInput={(event) => git.edit(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (!isFormSubmitShortcut(event, true)) return
            event.preventDefault()
            if (git.canCommit()) void git.run("commit")
          }}
        />
      </Show>
      <div class={drawer ? "changes-commit-drawer__actions" : "project-runtime-git-dialog-actions"}>
        <Show when={git.scope()}>
          <Button
            type="button"
            variant={drawer ? "solid" : "ghost"}
            size={drawer ? "sm" : "md"}
            tone={drawer ? "accent" : "neutral"}
            class={drawer ? undefined : "project-runtime-git-dialog-action"}
            data-ui={drawer ? "changes-commit-submit" : "project-runtime-commit"}
            disabled={!git.staticCanCommit()}
            aria-disabled={(git.busy() || git.generating()) || undefined}
            aria-busy={pending("commit") || undefined}
            onClick={() => void git.run("commit")}
          >
            <Icon name="git-compare" size="medium" />
            <span>{pending("commit") ? t("common.loading") : t("project_runtime.commit")}</span>
            <Show when={!drawer}><kbd>Ctrl+Enter</kbd></Show>
          </Button>
          <Show when={git.info()?.hasRemote}>
            <Button
              type="button"
              variant="ghost"
              size={drawer ? "sm" : "md"}
              tone="neutral"
              class={drawer ? undefined : "project-runtime-git-dialog-action"}
              data-ui={drawer ? "changes-commit-push" : "project-runtime-commit-and-push"}
              disabled={!git.staticCanCommit()}
              aria-disabled={(git.busy() || git.generating()) || undefined}
              aria-busy={pending("commitAndPush") || undefined}
              onClick={() => void git.run("commitAndPush")}
            >
              <Icon name="upload" size="medium" />
              <span>{pending("commitAndPush") ? t("common.loading") : t("project_runtime.commit_and_push")}</span>
            </Button>
          </Show>
        </Show>
        <Show when={(!drawer || git.result()?.kind === "push_failed") && git.info()?.hasRemote && Boolean(git.info()?.commit)}>
          <Button
            type="button"
            variant="ghost"
            size={drawer ? "sm" : "md"}
            tone="neutral"
            class={drawer ? undefined : "project-runtime-git-dialog-action"}
            data-ui="project-runtime-push"
            disabled={!git.staticReady()}
            aria-disabled={(git.busy() || git.generating()) || undefined}
            aria-busy={pending("push") || undefined}
            onClick={() => void git.run("push")}
          >
            <Icon name="upload" size="medium" />
            <span>{pending("push") ? t("common.loading") : t("project_runtime.push")}</span>
          </Button>
        </Show>
      </div>
      <Show when={git.info() && !git.scope() && !git.scopeLoading() && (git.info()?.ahead ?? 0) === 0 && !git.result() && !git.pushResult()}>
        <div class="project-runtime-git-empty">
          {t(git.info()?.hasRemote ? "project_runtime.nothing_to_commit_or_push" : "project_runtime.nothing_to_commit")}
        </div>
      </Show>
      <Show when={git.result()} keyed>
        {(outcome) => {
          if (outcome.kind === "commit_failed") return (
            <Feedback tone="error" details={formatErrorDetails(outcome.error)}>{t("diff.commit.failed")}</Feedback>
          )
          if (outcome.kind === "push_failed") return (
            <Feedback tone="error" details={formatErrorDetails(outcome.error)}>
              {t("diff.commit.push_failed")} ({outcome.commit})
            </Feedback>
          )
          return <Feedback tone="success">
            {t(outcome.kind === "pushed" ? "project_runtime.commit_push_success" : "project_runtime.commit_success",
              { commit: outcome.commit })}
          </Feedback>
        }}
      </Show>
      <Show when={git.pushResult()} keyed>
        {(result) => !("error" in result) ? <Feedback tone="success">{t("project_runtime.push_success")}</Feedback> :
          <Feedback tone="error" details={formatErrorDetails(result.error)}>
            {t("project_runtime.git_action_failed", { error: formatErrorSummary(result.error) })}
          </Feedback>}
      </Show>
      <Show when={isVcsBranchChange(failure()) && !git.branchChanged()}>
        <Feedback tone="warning">{t("project_runtime.git_branch_changed_retry")}</Feedback>
      </Show>
      <Show when={git.generationError()} keyed>
        {(error) => {
          const noModel = error instanceof VcsCommitMessageError && error.code === "model_not_configured"
          const messageKey = noModel
            ? (git.message() ? "project_runtime.commit_message_model_required_retained" : "project_runtime.commit_message_model_required")
            : error instanceof VcsCommitMessageError
              ? "project_runtime.commit_message_generation_failed"
              : "project_runtime.commit_message_failed"
          return (
            <Feedback tone={noModel ? "info" : "warning"} details={noModel ? undefined : formatErrorDetails(error)}>
              {t(messageKey, { error: formatErrorSummary(error) })}
            </Feedback>
          )
        }}
      </Show>
    </>
  )
}
