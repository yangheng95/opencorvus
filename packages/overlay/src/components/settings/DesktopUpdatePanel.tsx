import { Feedback } from "../ui/Feedback"
import { Show, createMemo, onMount } from "solid-js"
import { Button } from "../ui/Button"
import { LinkButton } from "../ui/LinkButton"
import { releaseNotesUrl } from "../../services/documentation"
import {
  checkDesktopUpdate,
  createDesktopUpdateAction,
  desktopUpdateCheck,
  desktopUpdateChecking,
  desktopUpdateDownloading,
  desktopUpdateError,
  desktopUpdateInfo,
  desktopUpdateInstalling,
  desktopUpdateProgressLabel,
  desktopUpdateSupported,
  formatDesktopUpdateBytes,
} from "../../services/desktop-update"
import { localeTag, t } from "../../utils/i18n"
import { OVERLAY_VERSION } from "../../utils/version"
import { SettingsGroup, SettingsRow, SettingsSurface } from "./layout"

export default function DesktopUpdatePanel() {
  const handleUpdateAction = createDesktopUpdateAction()
  const readyToInstall = createMemo(() => desktopUpdateInfo()?.downloadedBytes !== undefined)
  const progressDescription = createMemo(() => desktopUpdateProgressLabel())
  const updateBusy = () => desktopUpdateChecking() || desktopUpdateDownloading() || desktopUpdateInstalling()

  onMount(() => {
    if (desktopUpdateSupported() && desktopUpdateCheck().status === "idle") void checkDesktopUpdate()
  })

  return (
    <SettingsGroup class="about-update-group" title={t("about.update_title")} description={t("about.update_description")}>
      <Show when={desktopUpdateSupported()} fallback={<Feedback>{t("about.update_desktop_only")}</Feedback>}>
        <SettingsSurface>
          <SettingsRow
            desc={desktopUpdateCheck().checkedAt ? t("about.update_checked_at", {
              time: new Date(desktopUpdateCheck().checkedAt!).toLocaleString(localeTag()),
            }) : undefined}
            align="center"
            title={t("about.update_current_version")}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-disabled={updateBusy() || undefined}
                aria-busy={desktopUpdateChecking() || undefined}
                onClick={() => {
                  if (!updateBusy()) void checkDesktopUpdate()
                }}
              >
                {desktopUpdateChecking() ? t("about.update_checking") : t("about.update_check")}
              </Button>
            }
          >
            {desktopUpdateInfo()?.currentVersion || OVERLAY_VERSION}
          </SettingsRow>
        </SettingsSurface>

        <Show when={desktopUpdateError()}>{(message) => <Feedback tone="error">{message()}</Feedback>}</Show>

        <Show when={desktopUpdateDownloading()}>
          <Feedback tone="info" title={t("about.update_downloading")}>
            {progressDescription()}
          </Feedback>
        </Show>

        <Show when={!desktopUpdateChecking() && !desktopUpdateDownloading() && desktopUpdateInfo()}>
          {(info) => (
            <Show when={info().available} fallback={<Show when={desktopUpdateCheck().status === "latest" && !desktopUpdateError()}>
              <Feedback tone="success">{t("about.update_latest")}</Feedback>
            </Show>}>
              <Feedback
                tone="info"
                title={t("about.update_available", { version: info().version || "" })}
                actions={
                  <Button
                    type="button"
                    variant="solid"
                    size="sm"
                    tone="accent"
                    aria-disabled={updateBusy() || undefined}
                    aria-busy={desktopUpdateInstalling() || undefined}
                    onClick={() => void handleUpdateAction()}
                  >
                    {readyToInstall() ? t("about.update_restart") : t("about.update_download")}
                  </Button>
                }
              >
                {readyToInstall()
                  ? t("about.update_ready", { size: formatDesktopUpdateBytes(info().downloadedBytes || 0) })
                  : t("about.update_available_description")}{" "}
                <Show when={info().version}>
                  {(version) => (
                    <LinkButton
                      variant="ghost"
                      size="sm"
                      tone="accent"
                      href={releaseNotesUrl(version(), localeTag())}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t("releases.read")}
                    </LinkButton>
                  )}
                </Show>
              </Feedback>
            </Show>
          )}
        </Show>
      </Show>
    </SettingsGroup>
  )
}
