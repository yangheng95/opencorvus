import { base64ToUint8 } from "@opencorvus-ai/transport-protocol"
import { downloadBlobWithOutcome, type DownloadBlobOutcome } from "../../../services/file-download"
import { bytesToArrayBuffer } from "../../../utils/binary"
import { t } from "../../../utils/i18n"
import { renderMarkdown } from "../../../utils/markdown"
import {
  type ExpertSquadDetail,
  type ExpertSquadMarketItem,
  type ExpertSquadInstallationScope,
} from "../../../services/expert-squad"
import { expertSquadCatalogDirectory } from "../../../services/expert-squad-scope"
import { type ExpertSquadSelectionIdentity, type CatalogFilter, type CatalogDiscoveryIssue } from "./model"

export function markdownHtml(value: string): string {
  if (!value.trim()) {
    return `<p class="empty-hint">${t("expert_squad.preview_empty")}</p>`
  }
  return renderMarkdown(value)
}

export function sourceLabel(squad: ExpertSquadSelectionIdentity): string {
  if (squad.source.kind === "built_in") return t("expert_squad.built_in")
  return squad.source.installation_scope === "project"
    ? t("expert_squad.package_project")
    : t("expert_squad.package_global")
}

export function hasBuiltinMarketSource(squad: ExpertSquadDetail, market: ExpertSquadMarketItem[]): boolean {
  if (squad.source.kind !== "installed_package") return false
  const namespace = squad.source.namespace
  return market.some((item) => item.id === squad.id && item.namespace === namespace)
}

export function canManageInstalledSquadPackage(
  squad: Pick<ExpertSquadDetail, "built_in" | "source">,
): boolean {
  return !squad.built_in && squad.source.kind === "installed_package"
}

export function hasAvailablePackageActions(
  squad: Pick<ExpertSquadDetail, "built_in" | "source" | "configuration">,
): boolean {
  return canManageInstalledSquadPackage(squad) || Boolean(squad.configuration)
}

export function installedPackageScope(squad: ExpertSquadDetail): ExpertSquadInstallationScope | "" {
  return squad.source.kind === "installed_package" ? squad.source.installation_scope : ""
}

export function generationTrace(squad: ExpertSquadDetail) {
  return squad.source.kind === "installed_package" ? squad.source.generation : undefined
}

export function generationMethodLabel(method: "sdk_authoring" | "heterogeneous_import"): string {
  return t(
    method === "sdk_authoring" ? "expert_squad.generation_method_authoring" : "expert_squad.generation_method_import",
  )
}

export function catalogDirectoryLabel(): string {
  const directory = expertSquadCatalogDirectory().trim()
  return directory ? directory : t("expert_squad.directory_unavailable")
}

export const catalogIssueLabels = {
  "location.scan": "expert_squad.catalog_issue.location",
  "namespace.scan": "expert_squad.catalog_issue.namespace",
  "package.identity": "expert_squad.catalog_issue.identity",
  "package.catalog": "expert_squad.catalog_issue.package",
  "identity.duplicate": "expert_squad.catalog_issue.duplicate",
} satisfies Record<CatalogDiscoveryIssue["phase"], string>

export function catalogFilterLabel(filter: CatalogFilter): string {
  if (filter === "active") return t("expert_squad.filter_active")
  if (filter === "package") return t("expert_squad.filter_package")
  if (filter === "built_in") return t("expert_squad.filter_built_in")
  return t("expert_squad.filter_all")
}

export async function saveBase64Archive(filename: string, archiveBase64: string): Promise<DownloadBlobOutcome> {
  const bytes = base64ToUint8(archiveBase64)
  const blob = new Blob([bytesToArrayBuffer(bytes)], { type: "application/zip" })
  return await downloadBlobWithOutcome(blob, filename)
}
