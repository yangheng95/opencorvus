import { createSignal } from "solid-js"
import { openConfigDialog } from "./config-dialog-control"
import { apiJson, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import {
  markExpertSquadCatalogStale,
  type ExpertSquadImportResult,
  type ExpertSquadInstallationScope,
} from "./expert-squad"
import { getHostTransport } from "./host-transport-runtime"
import { showOverlayWindow } from "./window"
import {
  parseExpertSquadInstallHandoff,
  sameExpertSquadInstallHandoff,
  type ExpertSquadInstallHandoff,
} from "./expert-squad-install-handoff-contract"

export {
  downloadExpertSquadInstallArchive,
  parseExpertSquadInstallHandoff,
  type ExpertSquadInstallHandoff,
} from "./expert-squad-install-handoff-contract"

export const EXPERT_SQUAD_INSTALL_HANDOFF_EVENT = "opencorvus:expert-squad-install"

export async function importExactExpertSquadHandoff(input: {
  handoff: ExpertSquadInstallHandoff
  authority: ApiAuthority
  directory: string
  archiveBase64: string
  filename: string
  installationScope: ExpertSquadInstallationScope
}): Promise<ExpertSquadImportResult> {
  const params = new URLSearchParams({ directory: input.directory.trim() })
  if (!params.get("directory")) throw new Error("Exact Expert Squad install requires a project directory")
  const result = (await apiJson(`expert-squad/import-exact-file?${params.toString()}`, {
    authority: input.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      archiveBase64: input.archiveBase64,
      filename: input.filename,
      installationScope: input.installationScope,
      expectedNamespace: input.handoff.namespace,
      expectedID: input.handoff.id,
      expectedVersion: input.handoff.version,
      expectedPackageDigest: input.handoff.packageDigest,
    }),
  })) as ExpertSquadImportResult
  if (isApiAuthorityCurrent(input.authority)) markExpertSquadCatalogStale()
  return result
}

const [expertSquadInstallHandoffValue, setExpertSquadInstallHandoffValue] =
  createSignal<ExpertSquadInstallHandoff | null>(null)

export function expertSquadInstallHandoff(): ExpertSquadInstallHandoff | null {
  return expertSquadInstallHandoffValue()
}

export function clearExpertSquadInstallHandoff(expected: ExpertSquadInstallHandoff): void {
  setExpertSquadInstallHandoffValue((current) => (current === expected ? null : current))
}

async function acceptExpertSquadInstallHandoff(raw: string, present: () => Promise<void>): Promise<void> {
  const parsed = parseExpertSquadInstallHandoff(raw)
  const current = expertSquadInstallHandoffValue()
  if (current && sameExpertSquadInstallHandoff(current, parsed)) return
  setExpertSquadInstallHandoffValue(parsed)
  try {
    await present()
  } catch (error) {
    clearExpertSquadInstallHandoff(parsed)
    throw error
  }
}

function reportExpertSquadInstallHandoffError(error: unknown): void {
  console.error("[expert-squad-install-handoff] rejected", error)
}

async function presentInstallHandoff() {
  await showOverlayWindow()
  await openConfigDialog("expert-squad-install")
}

export function installExpertSquadInstallHandoffBridge(
  host = getHostTransport(),
  present = presentInstallHandoff,
): () => void {
  if (!host.capabilities.nativeCommands["expertSquadInstallHandoff.current"] ||
      !host.capabilities.nativeCommands["expertSquadInstallHandoff.acknowledge"]) return () => undefined

  let disposed = false
  let unlisten: (() => void) | undefined
  let reconciliation: Promise<void> | undefined
  let reconciliationRequested = false

  const reconcilePendingHandoff = async (): Promise<void> => {
    while (!disposed) {
      reconciliationRequested = false
      const pending = await host.native({ kind: "expertSquadInstallHandoff.current" })
      if (pending === null || disposed) return
      if (typeof pending !== "string" || !pending.trim()) throw new Error("Invalid native install handoff")

      await acceptExpertSquadInstallHandoff(pending, present)
      if (disposed) return

      const acknowledged = await host.native({ kind: "expertSquadInstallHandoff.acknowledge", raw: pending })
      if (typeof acknowledged !== "boolean") throw new Error("Invalid native install handoff acknowledgement")
      if (acknowledged && !reconciliationRequested) return
    }
  }

  const requestReconciliation = (): void => {
    if (disposed) return
    if (reconciliation) {
      reconciliationRequested = true
      return
    }
    reconciliation = reconcilePendingHandoff()
      .catch(reportExpertSquadInstallHandoffError)
      .finally(() => {
        reconciliation = undefined
        if (reconciliationRequested && !disposed) requestReconciliation()
      })
  }

  if (!host.listen) throw new Error("Install handoff listener unavailable")
  void host.listen<string>(EXPERT_SQUAD_INSTALL_HANDOFF_EVENT, () => {
    requestReconciliation()
  }).then((registeredUnlisten) => {
    if (disposed) {
      registeredUnlisten()
      return
    }
    unlisten = registeredUnlisten
    requestReconciliation()
  }, reportExpertSquadInstallHandoffError)

  return () => {
    disposed = true
    unlisten?.()
    unlisten = undefined
  }
}
