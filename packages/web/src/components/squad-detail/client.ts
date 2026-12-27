import { fetchVerifiedArchive } from "../../lib/expert-squad-publication"
import { bindTabs } from "../../lib/tabs"
const detailRoot = document.querySelector<HTMLElement>("[data-detail-root]")
if (detailRoot) {
  bindTabs(detailRoot.querySelector<HTMLElement>(".detail-tabs")!)
  const digest = detailRoot.querySelector<HTMLElement>("[data-full-digest]")!
  const copyButton = detailRoot.querySelector<HTMLButtonElement>("[data-copy-digest]")!
  const copyStatus = detailRoot.querySelector<HTMLElement>("[data-copy-status]")!
  copyButton.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(digest.textContent?.trim() ?? "")
      copyStatus.textContent = detailRoot.dataset.copiedText ?? ""
    } catch {
      copyStatus.textContent = detailRoot.dataset.copyFailed ?? ""
    }
  })

  const downloadButton = detailRoot.querySelector<HTMLButtonElement>("[data-exact-download]")!
  const downloadStatus = detailRoot.querySelector<HTMLElement>("[data-download-status]")!
  downloadButton.addEventListener("click", async () => {
    if (downloadButton.disabled) return
    downloadButton.disabled = true
    downloadStatus.textContent = detailRoot.dataset.downloadPreparing ?? ""
    try {
      const { exactDownload, archiveBytes, archiveSha256, archiveFilename } = downloadButton.dataset
      if (!exactDownload || !archiveSha256 || !archiveFilename) throw new Error("Incomplete archive descriptor")
      const archive = await fetchVerifiedArchive({
        path: exactDownload,
        bytes: Number(archiveBytes),
        sha256: archiveSha256,
      })
      const objectURL = URL.createObjectURL(archive)
      const save = document.createElement("a")
      save.href = objectURL
      save.download = archiveFilename
      save.hidden = true
      document.body.append(save)
      save.click()
      save.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectURL), 60_000)
      downloadStatus.textContent = detailRoot.dataset.downloadReady ?? ""
    } catch {
      downloadStatus.textContent = detailRoot.dataset.downloadFailed ?? ""
    } finally {
      downloadButton.disabled = false
    }
  })

  // A custom-scheme navigation succeeds silently and fails silently. Say what was asked for, so a
  // machine without the desktop client does not read the button as broken.
  const installLink = detailRoot.querySelector<HTMLAnchorElement>("[data-install-handoff]")
  const installStatus = detailRoot.querySelector<HTMLElement>("[data-install-status]")
  if (installLink && installStatus) {
    installLink.addEventListener("click", () => {
      installStatus.textContent = detailRoot.dataset.installOpening ?? ""
    })
  }

  const demoDialog = detailRoot.querySelector<HTMLDialogElement>("[data-demo-dialog]")!
  const demoTrigger = detailRoot.querySelector<HTMLButtonElement>("[data-open-demo]")!
  demoTrigger.addEventListener("click", () => {
    demoDialog.showModal()
    demoDialog.scrollTop = 0
    demoDialog.querySelector<HTMLElement>("#demo-dialog-title")?.focus({ preventScroll: true })
  })
  detailRoot.querySelector<HTMLButtonElement>("[data-close-demo]")!.addEventListener("click", () => demoDialog.close())
  demoDialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    demoDialog.close()
  })
  demoDialog.addEventListener("close", () => demoTrigger.focus())
  demoDialog.addEventListener("click", (event) => {
    if (event.target === demoDialog) demoDialog.close()
  })

  const dialog = detailRoot.querySelector<HTMLDialogElement>("[data-install-dialog]")!
  const installTrigger = detailRoot.querySelector<HTMLButtonElement>("[data-open-install]")!
  installTrigger.addEventListener("click", () => dialog.showModal())
  detailRoot.querySelector<HTMLButtonElement>("[data-close-install]")!.addEventListener("click", () => dialog.close())
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    dialog.close()
  })
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    dialog.close()
  })
  dialog.addEventListener("close", () => installTrigger.focus())
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close()
  })
}
