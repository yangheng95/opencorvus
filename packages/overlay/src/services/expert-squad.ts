import { directoryScopedPath } from "./task-path"
import { createSignal } from "solid-js"
import type {
  ExpertSquadCatalogResponse,
  ExpertSquadConfigurationGetResponse,
  ExpertSquadConfigurationUpdateData,
  ExpertSquadConfigurationUpdateResponse,
  ExpertSquadImportFileData,
  ExpertSquadImportFileResponse,
  ExpertSquadImportFolderData,
  ExpertSquadImportFolderResponse,
  ExpertSquadInstallPayloadResponse,
  ExpertSquadMarketResponse,
  ExpertSquadMarketDetailResponse,
  ExpertSquadUpdateData,
  ExpertSquadUpdateResponse,
  ExpertSquadRepairBundledResponse,
  ExpertSquadSearchResponse,
  ExpertSquadInventoryStatusResponse,
  ExpertSquadDiagnosticsResponse,
  ExpertSquadInspectResponse,
  ExpertSquadSettingsDetailResponse,
} from "@opencorvus-ai/sdk"
import { appStore } from "../store/app"
import { ApiError, apiJson, serverSettledRequest } from "./api"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { patchSessionConfig, updateConfig, type SessionConfigResponse } from "./config"
import { ExpertSquadInvalidArchiveError } from "../utils/expert-squad-import-error"

export type ExpertSquadCatalog = ExpertSquadCatalogResponse
export type ExpertSquadCatalogPage = ExpertSquadSearchResponse & { active_effective?: string }
export type ExpertSquadInventoryStatus = ExpertSquadInventoryStatusResponse
export type ExpertSquadDiagnosticsPage = ExpertSquadDiagnosticsResponse
export type ExpertSquadInspection = ExpertSquadInspectResponse
export type ExpertSquadSettingsSurface = ExpertSquadSettingsDetailResponse
export type ExpertSquadDetail = ExpertSquadSettingsSurface["selected"]
export type ExpertSquadConfiguration = ExpertSquadConfigurationGetResponse
export type ExpertSquadConfigurationUpdates = NonNullable<ExpertSquadConfigurationUpdateData["body"]>["updates"]
export type ExpertSquadOption = ExpertSquadCatalogPage["entries"][number]
export type ExpertSquadCatalogScope = ExpertSquadCatalog["scope"] & { authority?: ApiAuthority }

export type ExpertSquadImportFolderInput = ExpertSquadImportFolderData["body"] & { directory: string; authority: ApiAuthority }

export type ExpertSquadImportFileInput = ExpertSquadImportFileData["body"] & { directory: string; authority: ApiAuthority }

export type ExpertSquadImportResult = ExpertSquadImportFolderResponse | ExpertSquadImportFileResponse


export type ExpertSquadMarketPage = ExpertSquadMarketResponse
export type ExpertSquadMarketIndexItem = ExpertSquadMarketPage["entries"][number]
export type ExpertSquadMarketItem = ExpertSquadMarketDetailResponse
export type ExpertSquadMarketInstallResult = ExpertSquadInstallPayloadResponse
export type ExpertSquadMarketInstallOutcome =
  | { kind: "receipt"; receipt: ExpertSquadMarketInstallResult }
  | { kind: "confirmed"; inspection: ExpertSquadInspection; receiptError: unknown }
  | { kind: "unconfirmed"; id: string; receiptError: unknown; inspectionError: unknown }
export type ExpertSquadUpdateSource = NonNullable<ExpertSquadUpdateData["body"]>["source"]
export type ExpertSquadUpdateResult = ExpertSquadUpdateResponse

export async function repairObsoleteBundledExpertSquads(directory: string, authority: ApiAuthority): Promise<ExpertSquadRepairBundledResponse> {
  return apiJson<ExpertSquadRepairBundledResponse>(
    directoryScopedPath("expert-squad/repair-bundled", directory, "repairObsoleteBundledExpertSquads"),
    serverSettledRequest({ method: "POST", body: JSON.stringify({}), authority }),
  )
}

const EXPERT_SQUAD_PUBLIC_MARKET_ORIGIN = "https://opencorvus.com"

export function expertSquadPublicPageURL(input: { locale: string; page: "market" | "publish" }): string {
  const localePath = input.locale.toLocaleLowerCase().startsWith("zh") ? "/zh-cn" : ""
  const pagePath = input.page === "market" ? "/market/" : "/expert-squads/publish/"
  return `${EXPERT_SQUAD_PUBLIC_MARKET_ORIGIN}${localePath}${pagePath}`
}

export function expertSquadPublicMarketURL(input: { namespace: string; id: string; locale: string }): string {
  const namespace = input.namespace.trim()
  const id = input.id.trim()
  if (!namespace || !id) throw new Error("expertSquadPublicMarketURL: namespace and id are required")
  return `${expertSquadPublicPageURL({ locale: input.locale, page: "market" })}${encodeURIComponent(namespace)}/${encodeURIComponent(id)}/`
}

export interface ExpertSquadExportResult {
  id: string
  filename: string
  archiveBase64: string
  fileCount: number
}

export type ExpertSquadInstallationScope = "project" | "global"
/** Canonical identifier for the built-in Base expert squad. */
const BASE_EXPERT_SQUAD_ID = "base" as const

export interface ExpertSquadUninstallResult {
  namespace: string
  id: string
  targetRoot: string
  installationScope: ExpertSquadInstallationScope
  replacementID: typeof BASE_EXPERT_SQUAD_ID
  replacedReferences: {
    global: number
    projects: number
    sessions: number
  }
}

export type ExpertSquadUninstallReceipt = ExpertSquadUninstallResult & { directory: string }

const [expertSquadCatalogRefreshTokenValue, setExpertSquadCatalogRefreshTokenValue] = createSignal(0)
const [expertSquadUninstallReceiptValue, setExpertSquadUninstallReceiptValue] =
  createSignal<ExpertSquadUninstallReceipt | null>(null)
let pendingExpertSquadCatalogLoad: { key: string; promise: Promise<ExpertSquadCatalog>; authority: ApiAuthority } | null = null

export function retireExpertSquadProjection(): void {
  pendingExpertSquadCatalogLoad = null
  setExpertSquadUninstallReceiptValue(null)
}

export function expertSquadCatalogRefreshToken(): number {
  return expertSquadCatalogRefreshTokenValue()
}

export function expertSquadUninstallReceipt(): ExpertSquadUninstallReceipt | null {
  return expertSquadUninstallReceiptValue()
}

export function clearExpertSquadUninstallReceipt(receipt: ExpertSquadUninstallReceipt): void {
  setExpertSquadUninstallReceiptValue((current) => (current === receipt ? null : current))
}

export function markExpertSquadCatalogStale(): void {
  pendingExpertSquadCatalogLoad = null
  setExpertSquadCatalogRefreshTokenValue((value) => value + 1)
}

export function expertSquadCatalogPath(scope: ExpertSquadCatalogScope): string {
  const directory = scope.directory.trim()
  if (!directory) throw new Error("loadExpertSquadCatalog: directory is required")
  const sessionID = scope.kind === "session" ? scope.sessionID.trim() : ""
  if (scope.kind === "session" && !sessionID) throw new Error("loadExpertSquadCatalog: sessionID is required")
  const params = new URLSearchParams({ directory })
  if (sessionID) params.set("sessionID", sessionID)
  return `expert-squad/catalog?${params.toString()}`
}

export async function loadExpertSquadCatalog(scope: ExpertSquadCatalogScope): Promise<ExpertSquadCatalog> {
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) {
    throw new Error("Cannot load expert squads while disconnected")
  }
  const path = expertSquadCatalogPath(scope)
  const key = `${authority.revision}:${path}`
  if (pendingExpertSquadCatalogLoad?.key === key && isApiAuthorityCurrent(pendingExpertSquadCatalogLoad.authority)) return await pendingExpertSquadCatalogLoad.promise
  const promise = apiJson<ExpertSquadCatalog>(path, { authority })
  pendingExpertSquadCatalogLoad = { key, promise, authority }
  try {
    return await promise
  } finally {
    if (pendingExpertSquadCatalogLoad?.promise === promise) pendingExpertSquadCatalogLoad = null
  }
}

export async function loadExpertSquadSettings(
  directory: string,
  id: string,
  installationScope: ExpertSquadInstallationScope | "built_in",
  namespace?: string,
  authority = captureApiAuthority(),
): Promise<ExpertSquadSettingsSurface> {
  if (!appStore.connected) throw new Error("Cannot load expert squad settings while disconnected")
  const params = new URLSearchParams({ directory: directory.trim() })
  if (!params.get("directory")) throw new Error("loadExpertSquadSettings: directory is required")
  params.set("id", id.trim())
  params.set("installationScope", installationScope)
  if (namespace) params.set("namespace", namespace)
  const path = `expert-squad/settings/detail?${params.toString()}`
  return await apiJson<ExpertSquadSettingsSurface>(path, { authority })
}

export async function inspectExpertSquad(input: {
  authority?: ApiAuthority
  directory: string
  id: string
  installationScope?: ExpertSquadInstallationScope | "built_in"
  namespace?: string
  workflowCursor?: string
}): Promise<ExpertSquadInspection> {
  const params = new URLSearchParams({ directory: input.directory.trim(), id: input.id.trim() })
  if (!params.get("directory")) throw new Error("inspectExpertSquad: directory is required")
  if (input.installationScope) params.set("installationScope", input.installationScope)
  if (input.namespace) params.set("namespace", input.namespace)
  if (input.workflowCursor) params.set("workflowCursor", input.workflowCursor)
  return await apiJson<ExpertSquadInspection>(`expert-squad/inspect?${params.toString()}`, { authority: input.authority })
}

export async function searchExpertSquads(input: {
  authority?: ApiAuthority
  directory: string
  view?: "effective" | "installations"
  query?: string
  productPillar?: "code" | "work"
  cursor?: string
  limit?: number
}): Promise<ExpertSquadCatalogPage> {
  const params = new URLSearchParams({
    directory: input.directory.trim(),
    view: input.view ?? "effective",
    query: input.query?.trim() ?? "",
    limit: String(input.limit ?? 20),
  })
  if (!params.get("directory")) throw new Error("searchExpertSquads: directory is required")
  if (input.productPillar) params.set("productPillar", input.productPillar)
  if (input.cursor) params.set("cursor", input.cursor)
  return await apiJson<ExpertSquadCatalogPage>(`expert-squad/search?${params.toString()}`, { authority: input.authority })
}

export async function loadExpertSquadInventoryStatus(directory: string, authority = captureApiAuthority()): Promise<ExpertSquadInventoryStatus> {
  const path = directoryScopedPath("expert-squad/inventory-status", directory, "loadExpertSquadInventoryStatus")
  return await apiJson<ExpertSquadInventoryStatus>(path, { authority })
}

export async function loadExpertSquadDiagnostics(
  directory: string,
  input: { cursor?: string; limit?: number; authority?: ApiAuthority } = {},
): Promise<ExpertSquadDiagnosticsPage> {
  const params = new URLSearchParams({ directory: directory.trim(), limit: String(input.limit ?? 20) })
  if (!params.get("directory")) throw new Error("loadExpertSquadDiagnostics: directory is required")
  if (input.cursor) params.set("cursor", input.cursor)
  return await apiJson<ExpertSquadDiagnosticsPage>(`expert-squad/diagnostics?${params.toString()}`, { authority: input.authority })
}

export async function loadExpertSquadConfiguration(
  directory: string,
  id: string,
  installationScope: ExpertSquadInstallationScope,
  authority = captureApiAuthority(),
): Promise<ExpertSquadConfiguration> {
  const path = directoryScopedPath("expert-squad/configuration", directory, "loadExpertSquadConfiguration")
  return (await apiJson(
    `${path}&id=${encodeURIComponent(id)}&installationScope=${encodeURIComponent(installationScope)}`,
    { authority },
  )) as ExpertSquadConfiguration
}

export async function updateExpertSquadConfiguration(
  directory: string,
  id: string,
  installationScope: ExpertSquadInstallationScope,
  updates: ExpertSquadConfigurationUpdates,
  authority = captureApiAuthority(),
): Promise<ExpertSquadConfigurationUpdateResponse> {
  return (await apiJson(
    directoryScopedPath("expert-squad/configuration", directory, "updateExpertSquadConfiguration"),
    {
      authority,
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, installationScope, updates }),
    },
  )) as ExpertSquadConfigurationUpdateResponse
}

export async function setProjectExpertSquadActive(
  expertSquadID: string,
  directory: string,
  options: { isCurrentDirectory?: (directory: string) => boolean; authority?: ApiAuthority } = {},
): ReturnType<typeof updateConfig> {
  const authority = options.authority ?? captureApiAuthority()
  const saved = await updateConfig(
    (current) => {
      const promptProfile =
        current.prompt_profile && typeof current.prompt_profile === "object" && !Array.isArray(current.prompt_profile)
          ? { ...current.prompt_profile }
          : {}
      current.prompt_profile = {
        ...promptProfile,
        active: expertSquadID,
      }
    },
    { directory, isCurrentDirectory: options.isCurrentDirectory, authority },
  )
  if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()
  return saved
}

export async function setSessionExpertSquadActive(
  sessionID: string,
  expertSquadID: string,
  directory: string,
  authority = captureApiAuthority(),
): Promise<SessionConfigResponse> {
  const saved = await patchSessionConfig({ sessionID, directory, authority, diff: { prompt_profile: { active: expertSquadID } } })
  if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()
  return saved
}

export async function clearSessionExpertSquadOverride(
  sessionID: string,
  directory: string,
  authority = captureApiAuthority(),
): Promise<SessionConfigResponse> {
  const saved = await patchSessionConfig({ sessionID, directory, authority, diff: { prompt_profile: null } })
  if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()
  return saved
}

export async function importExpertSquadFolder(input: ExpertSquadImportFolderInput): Promise<ExpertSquadImportResult> {
  const { authority } = input
  const sourceDirectory = input.sourceDirectory.trim()
  if (!sourceDirectory) throw new Error("importExpertSquadFolder: sourceDirectory is required")
  try {
    const result = (await apiJson(
      directoryScopedPath("expert-squad/import-folder", input.directory, "importExpertSquadFolder"),
      serverSettledRequest({
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceDirectory,
          expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
          installationScope: input.installationScope,
        }),
      }),
    )) as ExpertSquadImportResult
    if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()
    return result
  } catch (error) {
    if (isApiAuthorityCurrent(authority) && (!(error instanceof ApiError) || error.status >= 500)) {
      markExpertSquadCatalogStale()
    }
    throw error
  }
}

export async function importExpertSquadArchive(input: ExpertSquadImportFileInput): Promise<ExpertSquadImportResult> {
  const { authority } = input
  const archiveBase64 = input.archiveBase64.trim()
  if (!archiveBase64) {
    throw new ExpertSquadInvalidArchiveError(
      input.filename ? `Archive "${input.filename}" is empty (0 bytes)` : "Selected archive file is empty (0 bytes)",
    )
  }
  try {
    const result = (await apiJson(
      directoryScopedPath("expert-squad/import-file", input.directory, "importExpertSquadArchive"),
      serverSettledRequest({
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          archiveBase64,
          filename: input.filename,
          expectedCurrentPackageDigest: input.expectedCurrentPackageDigest,
          installationScope: input.installationScope,
        }),
      }),
    )) as ExpertSquadImportResult
    if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()
    return result
  } catch (error) {
    if (isApiAuthorityCurrent(authority) && (!(error instanceof ApiError) || error.status >= 500)) {
      markExpertSquadCatalogStale()
    }
    throw error
  }
}

export async function loadExpertSquadMarket(
  directory: string,
  input: {
    authority?: ApiAuthority
    query?: string
    availability?: "all" | "available" | "installed"
    productPillar?: "code" | "work"
    cursor?: string
    limit?: number
  } = {},
): Promise<ExpertSquadMarketPage> {
  const params = new URLSearchParams({
    directory: directory.trim(),
    query: input.query?.trim() ?? "",
    availability: input.availability ?? "all",
    limit: String(input.limit ?? 20),
  })
  if (input.productPillar) params.set("productPillar", input.productPillar)
  if (input.cursor) params.set("cursor", input.cursor)
  const path = `expert-squad/market?${params.toString()}`
  return await apiJson<ExpertSquadMarketPage>(path, { authority: input.authority })
}

export async function loadExpertSquadMarketDetail(directory: string, id: string, authority = captureApiAuthority()): Promise<ExpertSquadMarketItem> {
  const params = new URLSearchParams({ directory: directory.trim(), id: id.trim() })
  return await apiJson<ExpertSquadMarketItem>(`expert-squad/market/detail?${params.toString()}`, { authority })
}

export async function installExpertSquadMarketPackage(
  directory: string,
  item: Pick<ExpertSquadMarketIndexItem, "id" | "namespace">,
  installationScope: ExpertSquadInstallationScope,
  authority = captureApiAuthority(),
): Promise<ExpertSquadMarketInstallOutcome> {
  const id = item.id.trim()
  const namespace = item.namespace.trim()
  if (!id || !namespace) throw new Error("installExpertSquadMarketPackage: id and namespace are required")
  const requestPath = directoryScopedPath("expert-squad/install-payload", directory, "installExpertSquadMarketPackage")
  let outcome: ExpertSquadMarketInstallOutcome
  try {
    const receipt = await apiJson<ExpertSquadMarketInstallResult>(
      requestPath,
      serverSettledRequest({
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, installationScope }),
      }),
    )
    if (
      (receipt?.operation !== "installed" && receipt?.operation !== "unchanged") ||
      receipt.after?.id !== id ||
      receipt.after.namespace !== namespace ||
      receipt.after.installationScope !== installationScope
    ) {
      throw new Error("The market installation receipt has a different package identity")
    }
    outcome = { kind: "receipt", receipt }
  } catch (receiptError) {
    if (!isApiAuthorityCurrent(authority) || (receiptError instanceof ApiError && receiptError.status < 500)) {
      throw receiptError
    }
    try {
      const inspection = await inspectExpertSquad({ directory, id, namespace, installationScope, authority })
      if (
        inspection.id !== id ||
        inspection.source.kind !== "installed_package" ||
        inspection.source.namespace !== namespace ||
        inspection.source.installation_scope !== installationScope
      ) {
        throw new Error("The market installation check has a different package identity")
      }
      outcome = { kind: "confirmed", inspection, receiptError }
    } catch (inspectionError) {
      if (!isApiAuthorityCurrent(authority)) throw inspectionError
      outcome = { kind: "unconfirmed", id, receiptError, inspectionError }
    }
  }
  if (outcome.kind !== "unconfirmed" && isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()
  return outcome
}

export async function updateExpertSquadPackage(
  directory: string,
  expertSquadID: string,
  installationScope: ExpertSquadInstallationScope,
  source: ExpertSquadUpdateSource,
  expectedCurrentPackageDigest: string,
  authority = captureApiAuthority(),
): Promise<ExpertSquadUpdateResult> {
  const id = expertSquadID.trim()
  if (!id) throw new Error("updateExpertSquadPackage: expertSquadID is required")
  const result = (await apiJson(
    directoryScopedPath("expert-squad/update", directory, "updateExpertSquadPackage"),
    serverSettledRequest({
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, installationScope, source, expectedCurrentPackageDigest }),
    }),
  )) as ExpertSquadUpdateResult
  if (isApiAuthorityCurrent(authority)) markExpertSquadCatalogStale()
  return result
}

export async function uninstallExpertSquadPackage(
  directory: string,
  expertSquadID: string,
  installationScope: ExpertSquadInstallationScope,
  authority = captureApiAuthority(),
): Promise<ExpertSquadUninstallResult> {
  const id = expertSquadID.trim()
  if (!id) throw new Error("uninstallExpertSquadPackage: expertSquadID is required")
  const result = (await apiJson(
    directoryScopedPath("expert-squad/uninstall", directory, "uninstallExpertSquadPackage"),
    serverSettledRequest({
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, installationScope, replacementID: BASE_EXPERT_SQUAD_ID }),
    }),
  )) as ExpertSquadUninstallResult
  if (isApiAuthorityCurrent(authority)) {
    markExpertSquadCatalogStale()
    setExpertSquadUninstallReceiptValue({ ...result, directory: directory.trim() })
  }
  return result
}

export async function exportExpertSquadArchive(
  directory: string,
  expertSquadID: string,
  installationScope: ExpertSquadInstallationScope,
  authority = captureApiAuthority(),
): Promise<ExpertSquadExportResult> {
  const id = expertSquadID.trim()
  if (!id) throw new Error("exportExpertSquadArchive: expertSquadID is required")
  return (await apiJson(
    directoryScopedPath("expert-squad/export", directory, "exportExpertSquadArchive"),
    serverSettledRequest({
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, installationScope }),
    }),
  )) as ExpertSquadExportResult
}
