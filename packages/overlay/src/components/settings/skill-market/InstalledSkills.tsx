import { PanelFeedback } from "./PanelFeedback"
import { Feedback } from "../../ui/Feedback"
import { createUniqueId, Show } from "solid-js"
import { t } from "../../../utils/i18n"
import { guardNativeFormEnter } from "../../../utils/keyboard"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { TextField } from "../../ui/TextField"
import { Icon } from "../../ui/Icon"
import { SelectField } from "../../ui/SelectField"
import { SettingsGroup } from "../layout"
import { handleInlineFormEscape } from "../inline-form-escape"
import { SettingsProjectFolderButton } from "../SettingsProjectFolderButton"
import { SettingsProjectScope } from "../SettingsProjectScope"
import { type SkillModel } from "./skill-controller"
import { type FormSelectOption } from "./model"
import { runPanelAction } from "./presentation"

import { InstalledSkillList } from "./InstalledSkillList"

export function InstalledSkills(input: { model: SkillModel }) {
  const sourceInputId = createUniqueId()
  const {
    refs,
    selectedDirectory,
    skillPanelActive,
    canPickSkillDirectory,
    skillSourceOptions,
    skillPolicyOptions,
    skillDragActive,
    setSkillDragActive,
    skillReadPending,
    skillReloadLabel,
    showAddSkill,
    openSkillInstallForm,
    skillInstallPending,
    skillForm,
    setSkillForm,
    skillUrlError,
    setSkillUrlError,
    clearSkillInstallNotice,
    closeSkillInstallForm,
    handleAddSkill,
    skillScope,
    importProjectSkill,
    handleBrowseFolder,
    handleReloadSkills,
    skillProjectPicker,
  } = input.model
  return (
    <Show
      when={skillPanelActive() && selectedDirectory()}
      fallback={
        <Show when={skillPanelActive()}>
          <SettingsGroup
            class="extension-settings-group"
            title={t("skill.installed_title")}
            onDragOver={(event) => {
              event.preventDefault()
              if (event.dataTransfer) event.dataTransfer.dropEffect = "none"
            }}
            onDrop={(event) => event.preventDefault()}
          >
            <Feedback tone="info" actions={<SettingsProjectFolderButton picker={skillProjectPicker} primary />}>
              {t("skill.workspace_required")}
            </Feedback>
          </SettingsGroup>
        </Show>
      }
    >
      <SettingsGroup
        class="extension-settings-group"
        data-skill-drop-active={skillDragActive() ? "true" : "false"}
        title={t("skill.installed_title")}
        actions={
          <div class="extension-settings-actions">
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              data-ui="tool-panel-action"
              title={t("skill.install")}
              aria-label={t("skill.install")}
              aria-expanded={showAddSkill()}
              aria-disabled={skillInstallPending() || undefined}
              ref={(element) => (refs.skillInstallTrigger = element)}
              onClick={() => {
                if (skillInstallPending()) return
                if (showAddSkill()) closeSkillInstallForm(true)
                else openSkillInstallForm()
              }}
            >
              <Icon name="plus" />
              <span class="tool-panel-action-label">{t("skill.install")}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="tool-panel-action"
              title={skillReloadLabel()}
              aria-label={skillReloadLabel()}
              aria-disabled={skillReadPending() || undefined}
              aria-busy={skillReadPending() || undefined}
              ref={(node) => {
                refs.skillReloadButton = node
              }}
              onClick={() => runPanelAction(t("common.reload"), handleReloadSkills)}
            >
              <Icon name="refresh" />
              <span class="tool-panel-action-label">{skillReloadLabel()}</span>
            </Button>
          </div>
        }
        onDragEnter={(event) => {
          event.preventDefault()
          setSkillDragActive(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
          if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
          setSkillDragActive(true)
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
          setSkillDragActive(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setSkillDragActive(false)
          void importProjectSkill(event)
        }}
      >
        <div class="extension-settings-body">
          <Show when={selectedDirectory()} keyed>
            {(directory) => (
              <SettingsProjectScope
                class="skill-project-scope"
                directory={directory}
                triggerRef={(element) => (refs.skillProjectScopeTrigger = element)}
              />
            )}
          </Show>
          <div class="skill-drop-zone" data-active={skillDragActive() ? "true" : "false"}>
            <span class="skill-drop-zone__icon" aria-hidden="true">
              <Icon name="upload" />
            </span>
            <span class="skill-drop-zone__copy">
              <strong>{t("skill.drop_title")}</strong>
              <span>{t("skill.drop_hint")}</span>
            </span>
            <Show when={skillScope()} keyed>
              {(owner) => {
                let fileInput!: HTMLInputElement
                const pick = (folder: boolean) => {
                  fileInput.webkitdirectory = folder
                  fileInput.accept = folder ? "" : ".md,.zip"
                  fileInput.click()
                }
                const onPick = (event: Event & { currentTarget: HTMLInputElement }) => {
                  const files = Array.from(event.currentTarget.files ?? [])
                  event.currentTarget.value = ""
                  if (files.length) void importProjectSkill(files, owner)
                }
                return (
                  <div class="skill-drop-zone__actions">
                    <input hidden type="file" ref={fileInput} onChange={onPick} />
                    <Button
                      type="button"
                      size="sm"
                      tone="neutral"
                      variant="outline"
                      disabled={input.model.loading()}
                      onClick={() => pick(false)}
                    >
                      {t("skill.choose_file")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      tone="neutral"
                      variant="outline"
                      disabled={input.model.loading()}
                      onClick={() => pick(true)}
                    >
                      {t("skill.choose_folder")}
                    </Button>
                  </div>
                )
              }}
            </Show>
          </div>
          <PanelFeedback model={input.model} location="skill-drop" />

          {/* Add Skill inline form */}
          <Show when={showAddSkill()}>
            <form
              class="config-inline-form"
              spellcheck={false}
              noValidate
              ref={(element) => (refs.skillInstallForm = element)}
              onKeyDown={(event) => {
                if (guardNativeFormEnter(event)) return
                handleInlineFormEscape(event, () => closeSkillInstallForm(true), skillInstallPending())
              }}
              onSubmit={(event) => {
                event.preventDefault()
                void handleAddSkill()
              }}
            >
              <TextField.Root>
                <TextField.Label>{t("skill.source_type")}</TextField.Label>
                <SelectField<FormSelectOption>
                  value={skillForm.type}
                  options={skillSourceOptions()}
                  disabled={skillInstallPending()}
                  ariaLabel={t("skill.source_type")}
                  onChange={(value) => {
                    if (value === "path" || value === "url" || value === "git") {
                      setSkillUrlError(false)
                      clearSkillInstallNotice()
                      setSkillForm("type", value)
                    }
                  }}
                  optionData={(option) => ({ "data-value": option.value })}
                />
              </TextField.Root>
              <TextField.Root invalid={skillForm.type === "url" && skillUrlError()}>
                <label for={sourceInputId}>
                  <TextField.Label>{t(`skill.source_field.${skillForm.type}.label`)}</TextField.Label>
                </label>
                <div class="oc-text-field__group">
                  <TextField.Input
                    id={sourceInputId}
                    ref={(element) => (refs.skillInstallValueInput = element)}
                    class="mcp-mono-input"
                    data-ui="skill-install-value"
                    type={skillForm.type === "url" ? "url" : "text"}
                    required
                    autocomplete="off"
                    autocapitalize="off"
                    value={skillForm.value}
                    readOnly={skillInstallPending()}
                    placeholder={t(`skill.source_field.${skillForm.type}.placeholder`)}
                    onInput={(e) => {
                      setSkillUrlError(false)
                      clearSkillInstallNotice()
                      setSkillForm("value", e.currentTarget.value)
                    }}
                  />
                  <Show when={skillForm.type === "path" && canPickSkillDirectory()}>
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      disabled={skillInstallPending()}
                      title={t("skill.browse_folder")}
                      aria-label={t("skill.browse_folder")}
                      onClick={handleBrowseFolder}
                    >
                      {t("skill.browse_folder")}
                    </Button>
                  </Show>
                </div>
                <TextField.Description>{t("skill.install_scope")}</TextField.Description>
                <Show when={skillForm.type === "url" && skillUrlError()}>
                  <TextField.ErrorMessage role="alert" data-ui="skill-install-url-error">
                    {t("skill.source_url_invalid")}
                  </TextField.ErrorMessage>
                </Show>
              </TextField.Root>
              <TextField.Root>
                <TextField.Label>{t("skill.policy")}</TextField.Label>
                <SelectField<FormSelectOption>
                  value={skillForm.policy}
                  options={skillPolicyOptions()}
                  disabled={skillInstallPending()}
                  ariaLabel={t("skill.policy")}
                  onChange={(value) => {
                    if (value === "allow" || value === "deny") setSkillForm("policy", value)
                  }}
                  optionData={(option) => ({ "data-value": option.value })}
                />
              </TextField.Root>
              <PanelFeedback model={input.model} location="skill-install" />
              <div class="dialog-actions compact">
                <Show when={skillInstallPending()}>
                  <Badge tone="accent" role="status">
                    {t("skill.installing")}
                  </Badge>
                </Show>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  title={t("common.cancel")}
                  aria-label={t("common.cancel")}
                  aria-disabled={skillInstallPending() || undefined}
                  onClick={() => {
                    if (!skillInstallPending()) closeSkillInstallForm(true)
                  }}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="submit"
                  variant="solid"
                  size="md"
                  tone="accent"
                  data-ui="skill-install-submit"
                  disabled={!skillForm.value.trim()}
                  aria-disabled={skillInstallPending() || undefined}
                  aria-busy={skillInstallPending() || undefined}
                >
                  {t("skill.install")}
                </Button>
              </div>
            </form>
          </Show>
          <InstalledSkillList model={input.model} />
        </div>
      </SettingsGroup>
    </Show>
  )
}
