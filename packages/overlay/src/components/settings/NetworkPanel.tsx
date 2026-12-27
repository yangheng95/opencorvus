import { Show } from "solid-js"
import { appStore } from "../../store/app"
import { t } from "../../utils/i18n"
import { formatErrorDetails } from "../../utils/error-details"
import { workLedgerProject } from "../../services/work-ledger"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { TextField } from "../ui/TextField"
import { Switch } from "../ui/Switch"
import { Feedback } from "../ui/Feedback"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { ServerConnectionSettingsGroup } from "./ServerConnectionSettingsGroup"
import { SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import { SettingsProjectScope } from "./SettingsProjectScope"
import { createNetworkPanel } from "./NetworkPanel.controller"

export default function NetworkPanel() {
  const controller = createNetworkPanel()
  const {
    REDACTED, llmProvider, setLlmProvider, webResearch, setWebResearch, url, setUrl, username, setUsername,
    password, setPassword, passwordConfigured, testing, commit, error, testResult, saving, deleting, busy,
    proxyConfigured, proxyDirty, directory, projectPicker, reloadingProxy, proxyFormReady, proxyLoadIssue,
    reloadProxyConfiguration, editDraft, handleProxyKeyDown, proxyTestFeedback, saveProxy, deleteProxy,
    testProxy,
  } = controller

  return (
    <SettingsPanel class="general-panel network-panel">
      <ServerConnectionSettingsGroup />
      <SettingsGroup
        title={t("network.proxy.title")}
        description={directory() ? (
          <Show when={directory()} keyed>
            {(currentDirectory) => (
              <SettingsProjectScope
                directory={currentDirectory}
                customName={workLedgerProject(currentDirectory)?.title}
                labelKey="network.proxy.project_scope"
                triggerRef={(element) => (controller.projectScopeTrigger = element)}
              />
            )}
          </Show>
        ) : undefined}
      >
        <Show
          when={proxyFormReady()}
          fallback={
            <Show when={directory()} fallback={
              <SettingsRow
                desc={t("network.proxy.project_required")}
                align="center"
                actions={<SettingsProjectFolderButton picker={projectPicker} />}
              />
            }>
              <Show
                when={!projectPicker.choosing() && (proxyLoadIssue() || !appStore.connected || reloadingProxy())}
                fallback={<Feedback tone="info">{t("network.proxy.configuration_loading")}</Feedback>}
              >
                <Feedback
                  tone="error"
                  details={formatErrorDetails(proxyLoadIssue()?.cause)}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      aria-disabled={reloadingProxy() || !appStore.connected || undefined}
                      aria-busy={reloadingProxy() || undefined}
                      onClick={(event) => void reloadProxyConfiguration(event.currentTarget)}
                    >
                      {reloadingProxy() ? t("common.retrying") : t("common.retry")}
                    </Button>
                  }
                >
                  {t("network.proxy.configuration_failed")}
                </Feedback>
              </Show>
            </Show>
          }
        >
          <SettingsRow
            title={<label for="network-proxy-llm-provider">{t("network.proxy.llm_provider_label")}</label>}
            desc={t("network.proxy.llm_provider_hint")}
            align="center"
            interactive
            actions={
              <Switch
                inputID="network-proxy-llm-provider"
                checked={llmProvider()}
                disabled={busy()}
                onChange={(checked) => {
                  setLlmProvider(checked)
                  editDraft()
                }}
              />
            }
          />

          <SettingsRow
            title={<label for="network-proxy-web-research">{t("network.proxy.web_research_label")}</label>}
            desc={t("network.proxy.web_research_hint")}
            align="center"
            interactive
            actions={
              <Switch
                inputID="network-proxy-web-research"
                checked={webResearch()}
                disabled={busy()}
                onChange={(checked) => {
                  setWebResearch(checked)
                  editDraft()
                }}
              />
            }
          />

          <SettingsRow>
            <TextField.Root as="label" invalid={error()?.field === "url"}>
              <TextField.Label>{t("network.proxy.url_label")}</TextField.Label>
              <TextField.Input
                ref={(el) => {
                  controller.urlInput = el
                }}
                type="url"
                data-ui="network-proxy-url"
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                readOnly={busy()}
                value={url()}
                placeholder="http://127.0.0.1:7890"
                onInput={(e) => {
                  setUrl(e.currentTarget.value)
                  editDraft()
                }}
                onKeyDown={handleProxyKeyDown}
              />
              <Show when={error()?.field === "url"}>
                <TextField.ErrorMessage role="alert">{t(error()!.key)}</TextField.ErrorMessage>
              </Show>
            </TextField.Root>
          </SettingsRow>

          <SettingsRow>
            <TextField.Root as="label" invalid={error()?.field === "username"}>
              <TextField.Label>{t("network.proxy.username_label")}</TextField.Label>
              <TextField.Input
                ref={(el) => {
                  controller.usernameInput = el
                }}
                type="text"
                data-ui="network-proxy-username"
                spellcheck={false}
                autocapitalize="off"
                readOnly={busy()}
                value={username()}
                autocomplete="username"
                onInput={(e) => {
                  setUsername(e.currentTarget.value)
                  editDraft()
                }}
                onKeyDown={handleProxyKeyDown}
              />
              <Show when={error()?.field === "username"}>
                <TextField.ErrorMessage role="alert">{t(error()!.key)}</TextField.ErrorMessage>
              </Show>
            </TextField.Root>
          </SettingsRow>

          <SettingsRow
            actions={
              <Show when={passwordConfigured()}>
                <Button type="button" variant="outline" size="sm" tone="neutral" disabled={busy()}
                  aria-label={t("common.clear") + " " + t("network.proxy.password_label")}
                  onClick={() => {
                    setPassword("")
                    editDraft()
                  }}>
                  {t("common.clear")}
                </Button>
              </Show>
            }
          >
            <TextField.Root as="label">
              <TextField.Label>{t("network.proxy.password_label")}</TextField.Label>
              <TextField.Input
                type="password"
                data-ui="network-proxy-password"
                spellcheck={false}
                readOnly={busy()}
                value={password() === REDACTED ? "" : password()}
                placeholder={passwordConfigured() ? t("channel.status.configured") : undefined}
                autocomplete="new-password"
                onInput={(e) => {
                  setPassword(e.currentTarget.value)
                  editDraft()
                }}
                onKeyDown={handleProxyKeyDown}
              />
            </TextField.Root>
          </SettingsRow>

          {error() && !error()?.field ? (
            <Feedback tone={error()?.warning ? "warning" : "error"} details={error()?.details}>
              {t(error()!.key)}
            </Feedback>
          ) : null}

          <Show when={commit() === "deleted" || commit() === "inherited" || commit() === "newer-draft"}>
            <Feedback tone={commit() === "deleted" ? "success" : "info"}>
              {t(commit() === "deleted"
                ? "network.proxy.deleted"
                : commit() === "inherited"
                  ? "network.proxy.inherited_after_clear"
                  : "network.proxy.newer_draft_unsaved")}
            </Feedback>
          </Show>

          {proxyTestFeedback() ? (
            <Feedback tone={testResult()!.ok ? "success" : "error"} details={proxyTestFeedback()!.details}>
              {proxyTestFeedback()!.message}
            </Feedback>
          ) : null}

          <SettingsRow
            align="center"
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  data-ui="network-proxy-test"
                  onClick={() => void testProxy()}
                  disabled={!url().trim()}
                  aria-disabled={busy() || undefined}
                  aria-busy={testing() || undefined}
                  title={t("network.proxy.test_button_title")}
                >
                  {testing() ? t("network.proxy.test_testing") : t("network.proxy.test_button")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="danger"
                  onClick={(event) => void deleteProxy(event.currentTarget)}
                  disabled={!proxyConfigured()}
                  aria-disabled={busy() || undefined}
                  aria-busy={deleting() || undefined}
                  title={t("network.proxy.delete_button_title")}
                  aria-label={t("network.proxy.delete_button_title")}
                  data-ui="network-proxy-delete"
                >
                  <Icon name="delete" decorative />
                  {deleting() ? t("network.proxy.deleting") : t("common.delete")}
                </Button>
                <Button
                  type="button"
                  variant="solid"
                  size="md"
                  tone="accent"
                  data-ui="network-proxy-save"
                  onClick={(event) => void saveProxy(event.currentTarget)}
                  disabled={!proxyDirty()}
                  aria-disabled={busy() || undefined}
                  aria-busy={saving() || undefined}
                >
                  {saving() ? t("common.saving") : commit() === "saved" ? t("common.saved") : t("common.save")}
                </Button>
              </>
            }
          />
        </Show>
      </SettingsGroup>
    </SettingsPanel>
  )
}
