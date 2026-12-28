import { PanelFeedback } from "./PanelFeedback"
import { Index, Show } from "solid-js"
import {
  canKeepMcpCredential, canKeepMcpProperty, mcpPropertyValueRequired, mcpCredentialHeaderError,
  validateMcpPropertyKeys, type McpPropertyKeyError,
} from "./mcp-add-draft"
import { t } from "../../../utils/i18n"
import { guardNativeFormEnter } from "../../../utils/keyboard"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import { type RemoteMcpCredentialType, type RemoteMcpTransport } from "../../../services/mcp"
import { Button } from "../../ui/Button"
import { TextField } from "../../ui/TextField"
import { Icon } from "../../ui/Icon"
import { SelectField } from "../../ui/SelectField"
import { handleInlineFormEscape } from "../inline-form-escape"
import { type McpModel } from "./mcp-controller"
import { type FormSelectOption } from "./model"

export function McpConnectionForm(input: { model: McpModel; editing: () => boolean; formLabel: () => string }) {
  const { editing, formLabel } = input
  const {
    refs, notice, setNotice, loading, mcpTypeOptions, mcpTransportOptions, mcpCredentialOptions, mcpAddFormID,
    mcpForm, setMcpForm, mcpDraftError, setMcpDraftError, mcpDuplicateNameError, mcpArgsError, mcpDraftValid,
    collapseMcpAddForm, dismissMcpAddForm, handleAddMcp,
  } = input.model
  const staticCredential = () => {
    const original = mcpForm().original
    return original?.type === "remote" && Boolean(original.credential)
  }
  const missingSecret = () => {
    const form = mcpForm()
    return staticCredential() && !form.credentialSecret.trim() && (Boolean(form.credentialSecret) || !canKeepMcpCredential(form))
  }
  const propertyLabel = () => t(mcpForm().type === "local" ? "project_runtime.local_environment_variables" : "mcp.credential.header")
  const propertyKeyErrors = () => validateMcpPropertyKeys(mcpForm())
  const credentialHeaderError = () => mcpCredentialHeaderError(mcpForm())
  let propertySectionRef: HTMLDivElement | undefined
  let addPropertyButtonRef: HTMLButtonElement | undefined
  function clearAddFormNotice() {
    if (notice()?.origin === "mcp-add") setNotice(undefined)
  }
  function changeProperty(index: number, field: "key" | "value", value: string) {
    clearAddFormNotice()
    setMcpForm("properties", mcpForm().properties.map((row, i) => index === i ? { ...row, [field]: value } : row))
  }
  function propertyKeyErrorMessage(error: McpPropertyKeyError, key: string): string {
    if (error === "missing-key") return t("dialog.input_required")
    if (error === "duplicate-key") {
      return mcpForm().type === "local"
        ? t("project_runtime.local_environment_duplicate_key", { key })
        : `${t("mcp.credential.header")} · ${key} · ${t("mcp.discovery.status.name_conflict")}`
    }
    return `${t("mcp.credential.header")}: ${key} · ${t("tool.invalid_arguments")}`
  }
  return (
    <form
      id={mcpAddFormID}
      aria-label={formLabel()}
      class="config-inline-form"
      data-ui="mcp-add-form"
      spellcheck={false}
      noValidate
      onKeyDown={(event) => {
        if (guardNativeFormEnter(event)) return
        handleInlineFormEscape(event, collapseMcpAddForm, loading())
      }}
      onSubmit={(event) => {
        event.preventDefault()
        void handleAddMcp()
      }}
    >
      <TextField.Root as="label" invalid={Boolean(mcpDuplicateNameError())}>
        <TextField.Label>{t("mcp.name")}</TextField.Label>
        {/* Fixed MCP server-name example. */}
        <TextField.Input
          ref={(node) => {
            refs.mcpAddNameInput = node
          }}
          type="text"
          data-ui="mcp-add-name"
          autocomplete="off"
          autocapitalize="off"
          readOnly={loading() || staticCredential()}
          value={mcpForm().name}
          placeholder="exa"
          onInput={(e) => {
            clearAddFormNotice()
            if (mcpDuplicateNameError()) setMcpDraftError(undefined)
            setMcpForm("name", e.currentTarget.value)
          }}
        />
        <Show when={mcpDuplicateNameError()}>
          {(error) => (
            <TextField.ErrorMessage role="alert">
              {t("mcp.duplicate_name_error", { name: displayMcpName(error().name) })}
            </TextField.ErrorMessage>
          )}
        </Show>
        <Show when={mcpForm().name.trim() && mcpForm().name !== mcpForm().name.trim()}>
          <TextField.Description>{t("mcp.name")} · <bdi>{mcpForm().name.trim()}</bdi></TextField.Description>
        </Show>
      </TextField.Root>
      <TextField.Root>
        <TextField.Label>{t("mcp.type")}</TextField.Label>
        <SelectField<FormSelectOption>
          value={mcpForm().type}
          options={mcpTypeOptions()}
          disabled={loading() || editing()}
          ariaLabel={t("mcp.type")}
          onChange={(value) => {
            setMcpDraftError(undefined)
            if (notice()?.origin === "mcp-add") setNotice(undefined)
            setMcpForm("type", value as "remote" | "local")
          }}
          optionData={(option) => ({ "data-value": option.value })}
        />
      </TextField.Root>
      <Show when={mcpForm().type === "remote"}>
        <TextField.Root>
          <TextField.Label>{t("mcp.transport")}</TextField.Label>
          <SelectField<FormSelectOption>
            value={mcpForm().transport}
            options={mcpTransportOptions()}
            disabled={loading()}
            ariaLabel={t("mcp.transport")}
            onChange={(value) => setMcpForm("transport", value as RemoteMcpTransport)}
            optionData={(option) => ({ "data-value": option.value })}
          />
        </TextField.Root>
        <TextField.Root as="label" invalid={mcpDraftError()?.field === "remote-url"}>
          <TextField.Label>{t("mcp.remote_url")}</TextField.Label>
          {/* Fixed remote MCP URL example. */}
          <TextField.Input
            ref={(node) => {
              refs.mcpRemoteUrlInput = node
            }}
            class="mcp-mono-input"
            data-ui="mcp-add-url"
            type="url"
            autocomplete="off"
            autocapitalize="off"
            readOnly={loading()}
            value={mcpForm().url}
            placeholder="https://example.com/mcp"
            onInput={(e) => {
              clearAddFormNotice()
              setMcpDraftError(undefined)
              setMcpForm("url", e.currentTarget.value)
            }}
          />
          <Show when={mcpDraftError()?.field === "remote-url"}>
            <TextField.ErrorMessage role="alert">{t("mcp.remote_url_invalid")}</TextField.ErrorMessage>
          </Show>
        </TextField.Root>
        <TextField.Root>
          <TextField.Label>{t("mcp.credential.type")}</TextField.Label>
          <SelectField<FormSelectOption>
            value={mcpForm().credentialType}
            options={mcpCredentialOptions()}
            disabled={loading() || editing()}
            ariaLabel={t("mcp.credential.type")}
            onChange={(value) => setMcpForm("credentialType", value as RemoteMcpCredentialType)}
            optionData={(option) => ({ "data-value": option.value })}
          />
        </TextField.Root>
        <Show when={mcpForm().credentialType === "query" || mcpForm().credentialType === "header"}>
          <TextField.Root as="label" invalid={Boolean(credentialHeaderError())}>
            <TextField.Label>{t("mcp.credential.name")}</TextField.Label>
            <TextField.Input
              class="mcp-mono-input"
              type="text"
              autocomplete="off"
              autocapitalize="off"
              readOnly={loading()}
              value={mcpForm().credentialName}
              placeholder={mcpForm().credentialType === "query" ? "token" : "X-API-Key"}
              onInput={(event) => setMcpForm("credentialName", event.currentTarget.value)}
            />
            <Show when={credentialHeaderError()}>
              {error => (
                <TextField.ErrorMessage role="alert">
                  {propertyKeyErrorMessage(error(), mcpForm().credentialName.trim())}
                </TextField.ErrorMessage>
              )}
            </Show>
          </TextField.Root>
        </Show>
        <Show when={mcpForm().credentialType !== "none"}>
          <TextField.Root as="label" invalid={missingSecret()}>
            <TextField.Label>{t("mcp.credential.secret")}</TextField.Label>
            <TextField.Input
              class="mcp-mono-input"
              type="password"
              readOnly={loading()}
              value={mcpForm().credentialSecret}
              autocomplete="off"
              placeholder={t(canKeepMcpCredential(mcpForm()) ? "channel.secret_stored_placeholder" : "mcp.credential.secret_placeholder")}
              onInput={(event) => setMcpForm("credentialSecret", event.currentTarget.value)}
            />
            <Show when={missingSecret()}>
              <TextField.ErrorMessage role="alert">{t("dialog.input_required")}</TextField.ErrorMessage>
            </Show>
            <Show when={canKeepMcpCredential(mcpForm())}>
              <TextField.Description>{t("channel.secret_stored_hint")}</TextField.Description>
            </Show>
          </TextField.Root>
        </Show>
      </Show>
      <Show when={mcpForm().type === "local"}>
        <TextField.Root as="label">
          <TextField.Label>{t("mcp.command")}</TextField.Label>
          {/* Fixed command example. */}
          <TextField.Input
            class="mcp-mono-input"
            data-ui="mcp-add-command"
            type="text"
            autocomplete="off"
            autocapitalize="off"
            readOnly={loading()}
            value={mcpForm().command}
            placeholder="npx"
            onInput={(e) => setMcpForm("command", e.currentTarget.value)}
          />
        </TextField.Root>
        <TextField.Root as="label" invalid={Boolean(mcpArgsError())}>
          <TextField.Label>{t("mcp.arguments")}</TextField.Label>
          {/* Fixed command-line argument example. */}
          <TextField.Input
            ref={(node) => {
              refs.mcpArgumentsInput = node
            }}
            class="mcp-mono-input"
            data-ui="mcp-add-args"
            type="text"
            autocomplete="off"
            autocapitalize="off"
            readOnly={loading()}
            value={mcpForm().args}
            placeholder="-y @modelcontextprotocol/server-filesystem C:\repo"
            onInput={(e) => {
              setMcpDraftError(undefined)
              setMcpForm("args", e.currentTarget.value)
            }}
          />
          <Show when={mcpArgsError()}>
            {(error) => (
              <TextField.ErrorMessage role="alert">
                {t("mcp.arguments_unclosed_quote", { quote: error().quote })}
              </TextField.ErrorMessage>
            )}
          </Show>
        </TextField.Root>
      </Show>
      <div
        class="project-runtime-local-environment-variable-section"
        ref={(node) => {
          propertySectionRef = node
        }}
      >
        <div class="project-runtime-local-environment-variable-head">
          <span>{propertyLabel()}</span>
          <Button
            ref={(node: HTMLButtonElement) => {
              addPropertyButtonRef = node
            }}
            type="button" size="sm" tone="neutral" variant="outline" disabled={loading()}
            data-ui="mcp-property-add"
            aria-label={`${t("provider.action.add")} · ${propertyLabel()}`}
            onClick={() => {
              clearAddFormNotice()
              setMcpForm("properties", [...mcpForm().properties, { key: "", value: "" }])
            }}>
            <Icon name="plus" size="compact" />{t("provider.action.add")}
          </Button>
        </div>
        <Index each={mcpForm().properties}>
          {(row, index) => {
            const keep = () => canKeepMcpProperty(mcpForm(), row())
            const required = () => mcpPropertyValueRequired(mcpForm(), row())
            const keyError = () => {
              const err = propertyKeyErrors().get(index)
              // Avoid flagging a freshly added blank row until it has input or another row conflicts
              if (err === "missing-key" && !row().storedKey && !row().key && !row().value) return undefined
              return err
            }
            const errorID = `${mcpAddFormID}-prop-err-${index}`
            return (
              <div class="mcp-property-row-group">
                <div class="project-runtime-local-environment-variable-row">
                  <TextField.Root as="label" invalid={Boolean(keyError())}>
                    <TextField.Label>
                      {t(mcpForm().type === "local" ? "project_runtime.local_environment_key" : "project_runtime.local_environment_name")}
                    </TextField.Label>
                    <TextField.Input
                      autocomplete="off"
                      autocapitalize="off"
                      readOnly={loading()}
                      aria-describedby={keyError() ? errorID : undefined}
                      value={row().key}
                      onInput={e => changeProperty(index, "key", e.currentTarget.value)}
                    />
                  </TextField.Root>
                  <TextField.Root as="label" invalid={required()}>
                    <TextField.Label>{t("project_runtime.local_environment_value")}</TextField.Label>
                    <TextField.Input type={row().storedKey || mcpForm().type === "remote" ? "password" : "text"}
                      autocomplete="off" readOnly={loading()} value={row().value}
                      placeholder={keep() ? t("channel.secret_stored_placeholder") : required() ? t("dialog.input_required") : ""}
                      onInput={e => changeProperty(index, "value", e.currentTarget.value)} />
                    <Show when={required()}>
                      <TextField.ErrorMessage role="alert">{t("dialog.input_required")}</TextField.ErrorMessage>
                    </Show>
                  </TextField.Root>
                  <Button type="button" variant="ghost" size="icon" tone="danger" disabled={loading()}
                    data-ui="mcp-property-delete"
                    aria-label={`${t("common.delete")} · ${row().key || propertyLabel()}`}
                    onClick={() => {
                      clearAddFormNotice()
                      const nextProperties = mcpForm().properties.filter((_, i) => i !== index)
                      setMcpForm("properties", nextProperties)
                      queueMicrotask(() => {
                        const buttons = propertySectionRef?.querySelectorAll<HTMLButtonElement>('[data-ui="mcp-property-delete"]:enabled')
                        const nextButton = buttons?.[Math.min(index, (buttons?.length ?? 1) - 1)]
                        if (nextButton?.isConnected) {
                          nextButton.focus({ preventScroll: true })
                          return
                        }
                        if (addPropertyButtonRef?.isConnected) addPropertyButtonRef.focus({ preventScroll: true })
                      })
                    }}>
                    <Icon name="delete" size="compact" />
                  </Button>
                </div>
                <Show when={keyError()}>
                  {(err) => (
                    <p id={errorID} class="mcp-property-row-error" role="alert">
                      {propertyKeyErrorMessage(err(), row().key.trim())}
                    </p>
                  )}
                </Show>
              </div>
            )
          }}
        </Index>
      </div>
      <PanelFeedback model={input.model} location="mcp-add" />
      <div class="dialog-actions compact">
        <Button
          type="button"
          variant="outline"
          size="md"
          tone="neutral"
          data-ui="mcp-add-cancel"
          disabled={loading()}
          onClick={dismissMcpAddForm}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="submit"
          variant="solid"
          size="md"
          tone="accent"
          data-ui="mcp-add-submit"
          disabled={!mcpDraftValid()}
          aria-disabled={loading() || undefined}
          aria-busy={loading() || undefined}
        >
          {t(editing() ? "common.save" : "mcp.add_action")}
        </Button>
      </div>
    </form>
  )
}
