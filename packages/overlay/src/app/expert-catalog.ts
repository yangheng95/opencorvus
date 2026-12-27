import { createSignal } from "solid-js"
import {
  emptyComposerExpertSquadCatalog,
  type ComposerExpertSquadCatalogSnapshot,
  mergeComposerExpertSquadOptions,
  createGlobalComposerReferenceCatalogSnapshot,
  createComposerReferenceCatalogSnapshotFromSettled,
  composerReferenceCatalogError,
  failedComposerReferenceCatalogSnapshot,
  beginComposerExpertSquadSearch,
  updateComposerExpertSquadSearch,
} from "../services/composer-expert-squad-catalog"
import {
  type ExpertSquadCatalogScope,
  loadExpertSquadCatalog,
  inspectExpertSquad,
  searchExpertSquads,
  type ExpertSquadMarketIndexItem,
  installExpertSquadMarketPackage,
} from "../services/expert-squad"
import {
  type ComposerReferenceCatalogScopeState,
  composerReferenceCatalogRequestKey,
  composerReferenceCatalogScope,
} from "../services/expert-squad-scope"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { composerIntent } from "./composer-runtime"
import { loadGlobalComposerReferences, searchGlobalComposerExpertSquads } from "../services/global-composer-references"
import { loadMissionSkillCatalog } from "../services/mission-skill"
import { loadConversationCapability } from "../services/conversation-capability"
import { AppLog } from "../utils/log"
import { runtimeErrorMessage } from "./diagnostics"
import { searchProjectMarketExpertSquads } from "./work-ledger-actions"
import { t } from "../utils/i18n"

// ── Mount: Conversation ──

// ── Mount: WorkLedger ──

// ── Mount: ChatComposer ──

export const [composerExpertSquadCatalogSnapshot, setComposerExpertSquadCatalogSnapshot] = createSignal(
  emptyComposerExpertSquadCatalog(),
)

let expertSquadLoadSequence = 0

let expertSquadInFlight: { requestKey: string; promise: Promise<void> } | null = null

let expertSquadLoadedRequestKey = ""

let expertSquadSearchSequence = 0

export function retireExpertCatalogRequest() {
  expertSquadSearchSequence++
  expertSquadLoadSequence++
  expertSquadInFlight = null
  expertSquadLoadedRequestKey = ""
}

export async function refreshExpertSquads(
  scope: ExpertSquadCatalogScope | Extract<ComposerReferenceCatalogScopeState, { kind: "global" }>,
  requestKey: string,
  selectedExpertSquadIDs: readonly string[] = [],
): Promise<void> {
  const authority = captureApiAuthority()
  const owns = () =>
    isApiAuthorityCurrent(authority) &&
    requestKey === composerReferenceCatalogRequestKey(composerIntent().productPillar)
  if (requestKey === expertSquadLoadedRequestKey) return
  if (expertSquadInFlight?.requestKey === requestKey) return await expertSquadInFlight.promise
  const publish = (next: ComposerExpertSquadCatalogSnapshot) =>
    setComposerExpertSquadCatalogSnapshot((current) => ({
      ...next,
      squads: mergeComposerExpertSquadOptions(
        next.squads,
        current.requestKey === requestKey ? current.squads : [],
        selectedExpertSquadIDs,
      ),
    }))
  const sequence = ++expertSquadLoadSequence
  const promise = (async () => {
    try {
      if (scope.kind === "global") {
        const catalog = await loadGlobalComposerReferences(authority)
        if (sequence !== expertSquadLoadSequence || !owns()) return
        publish(createGlobalComposerReferenceCatalogSnapshot(requestKey, catalog))
        expertSquadLoadedRequestKey = requestKey
        return
      }
      const productPillar = composerIntent().productPillar
      const capabilityExperience = productPillar === "work" ? "work" : "chat"
      const catalogPromise = loadExpertSquadCatalog({ ...scope, authority })
      const activeInspectionPromise = catalogPromise.then((catalog) =>
        inspectExpertSquad({ directory: scope.directory, id: catalog.active.effective, authority }),
      )
      const [catalog, squads, missionSkillCatalog, chatCapability, activeInspection] = await Promise.allSettled([
        catalogPromise,
        searchExpertSquads({ directory: scope.directory, productPillar, authority }),
        loadMissionSkillCatalog({ ...scope, authority }),
        loadConversationCapability(scope.directory, capabilityExperience, authority),
        activeInspectionPromise,
      ])
      if (sequence !== expertSquadLoadSequence || !owns()) return
      publish(
        createComposerReferenceCatalogSnapshotFromSettled(requestKey, composerExpertSquadCatalogSnapshot(), {
          catalog,
          squads,
          missionSkills: missionSkillCatalog,
          chatCapability,
          activeInspection,
        }),
      )
      expertSquadLoadedRequestKey = requestKey
      const snapshot = composerExpertSquadCatalogSnapshot()
      const error = composerReferenceCatalogError(snapshot)
      if (!error) return
      AppLog.warn("composer-reference", "Reference catalog unavailable for composer", {
        error,
        requestKey,
      })
    } catch (error) {
      if (sequence !== expertSquadLoadSequence || !owns()) return
      expertSquadLoadedRequestKey = ""
      setComposerExpertSquadCatalogSnapshot(
        failedComposerReferenceCatalogSnapshot(requestKey, runtimeErrorMessage(error)),
      )
      AppLog.warn("composer-reference", "Reference catalog reconciliation failed", {
        error: runtimeErrorMessage(error),
        requestKey,
      })
    } finally {
      if (expertSquadInFlight?.promise === promise) expertSquadInFlight = null
    }
  })()
  expertSquadInFlight = { requestKey, promise }
  await promise
}

export function retryComposerReferenceCatalog(query: string, selectedExpertSquadIDs: readonly string[]): void {
  expertSquadLoadedRequestKey = ""
  void searchComposerExpertSquads(query, selectedExpertSquadIDs)
}

/**
 * The Squad Market, reachable from the box the operator is already typing in.
 *
 * Installing writes into the current Project, which is the only scope this
 * composer can speak for: a global reference catalog has no directory to
 * install into, so the market simply is not offered there rather than
 * installing somewhere the operator did not choose.
 */
export async function searchComposerMarketExpertSquads(query: string): Promise<readonly ExpertSquadMarketIndexItem[]> {
  const scope = composerReferenceCatalogScope()
  if (scope.kind !== "project" && scope.kind !== "session") return []
  return searchProjectMarketExpertSquads(scope.directory, query, composerIntent().productPillar)
}

export async function installComposerMarketExpertSquad(item: ExpertSquadMarketIndexItem) {
  const scope = composerReferenceCatalogScope()
  if (scope.kind !== "project" && scope.kind !== "session")
    throw new Error(t("chat.references.market_install_scope_unavailable"))
  return installExpertSquadMarketPackage(scope.directory, item, "project")
}

export async function searchComposerExpertSquads(
  query: string,
  selectedExpertSquadIDs: readonly string[] = [],
  cursor?: string,
): Promise<void> {
  const authority = captureApiAuthority()
  const productPillar = composerIntent().productPillar
  const requestKey = composerReferenceCatalogRequestKey(composerIntent().productPillar)
  const scope = composerReferenceCatalogScope()
  if (scope.kind === "pending" || scope.kind === "unavailable") return
  if (cursor) {
    const current = composerExpertSquadCatalogSnapshot()
    const pending = beginComposerExpertSquadSearch(current, requestKey, query, cursor)
    if (pending === current) return
    setComposerExpertSquadCatalogSnapshot(pending)
  }
  const sequence = ++expertSquadSearchSequence
  const owns = () =>
    sequence === expertSquadSearchSequence &&
    isApiAuthorityCurrent(authority) &&
    requestKey === composerReferenceCatalogRequestKey(composerIntent().productPillar)
  try {
    if (!cursor) {
      await refreshExpertSquads(scope, requestKey, selectedExpertSquadIDs)
      if (!owns()) return
      setComposerExpertSquadCatalogSnapshot((current) => beginComposerExpertSquadSearch(current, requestKey, query))
    }
    const input = { query, cursor, productPillar, authority, limit: 20 }
    const page = scope.kind === "global"
      ? await searchGlobalComposerExpertSquads(input)
      : await searchExpertSquads({ ...input, directory: scope.directory })
    if (!owns()) return
    setComposerExpertSquadCatalogSnapshot((current) =>
      updateComposerExpertSquadSearch(
        current,
        requestKey,
        query,
        { status: "fulfilled", value: page },
        selectedExpertSquadIDs, cursor,
      ),
    )
  } catch (error) {
    if (!owns()) return
    const message = `expert squad search: ${runtimeErrorMessage(error)}`
    setComposerExpertSquadCatalogSnapshot((current) =>
      updateComposerExpertSquadSearch(
        current,
        requestKey,
        query,
        { status: "rejected", reason: error },
        selectedExpertSquadIDs, cursor,
      ),
    )
    AppLog.warn("composer-reference", "Expert Squad search failed", { error: message, requestKey })
  }
}
