import { createSignal, onCleanup } from "solid-js"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { formatErrorSummary } from "../../utils/error-details"
import { browseDirectory } from "../../services/workspace"
import { primaryWorkspaceSurface } from "../../store/board.selection"
import { t } from "../../utils/i18n"
import { Button } from "../ui/Button"

export function createSettingsProjectFolderPicker(options: {
  directory: () => string
  projectScopeTrigger: () => HTMLElement | undefined
  active?: () => boolean
}) {
  const [choosing, setChoosing] = createSignal(false)
  let mounted = true
  onCleanup(() => {
    mounted = false
  })
  const isActive = () => mounted && (options.active?.() ?? true)

  async function choose(origin: HTMLButtonElement) {
    if (choosing() || options.directory() || !isActive()) return
    setChoosing(true)
    try {
      await browseDirectory({ openProjectHome: primaryWorkspaceSurface() === "conversation" })
    } catch (error) {
      if (!mounted) return
      reportError({
        id: "settings-project-folder",
        title: t("common.error"),
        message: formatErrorSummary(error),
        details: formatErrorDetails(error),
      })
    } finally {
      if (mounted) setChoosing(false)
    }
    if (!mounted) return
    if (document.activeElement !== origin && document.activeElement !== document.body) return
    const target = options.directory() ? options.projectScopeTrigger() : origin
    if (isActive() && target?.isConnected) target.focus({ preventScroll: true })
  }

  return { choosing, choose }
}

export function SettingsProjectFolderButton(props: {
  picker: ReturnType<typeof createSettingsProjectFolderPicker>
  primary?: boolean
}) {
  return (
    <Button
      type="button"
      variant={props.primary ? "solid" : "outline"}
      size="md"
      tone={props.primary ? "accent" : "neutral"}
      aria-disabled={props.picker.choosing() || undefined}
      aria-busy={props.picker.choosing() || undefined}
      onClick={(event) => void props.picker.choose(event.currentTarget)}
    >
      {t("workspace.no_directory")}
    </Button>
  )
}
