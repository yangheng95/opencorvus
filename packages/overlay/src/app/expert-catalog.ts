import { invalidateReferenceCatalog } from "../services/reference-catalog-refresh"
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { visibleComposerReferences, type ProductPillar } from "@opencorvus-ai/transport-protocol"
import type { ComposerSquadSelection } from "../components/ChatComposer.contract"
import { boardStore } from "../store/board"
import { captureComposerDraftRevision, composerDraftText } from "../services/composer-draft"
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
  type ExpertSquadOption,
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
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { composerIntent, panelComposerDraftKey } from "./composer-runtime"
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

// A full load (including Retry) establishes the inventory for all its search
// pages. Changing the visible query must not restart an exact selection read.
type ComposerCatalog = ComposerExpertSquadCatalogSnapshot & { inventory?: { revision: string } }

export const [composerExpertSquadCatalogSnapshot, setComposerExpertSquadCatalogSnapshot] = createSignal<ComposerCatalog>(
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
  const publish = (next: ComposerExpertSquadCatalogSnapshot, revision: string | undefined) =>
    setComposerExpertSquadCatalogSnapshot((current) => ({
      ...next,
      inventory: revision ? { revision } : undefined,
      squads: mergeComposerExpertSquadOptions(
        next.squads,
        revision && current.requestKey === requestKey && current.inventory?.revision === revision ? current.squads : [],
        selectedExpertSquadIDs,
      ),
    }))
  const sequence = ++expertSquadLoadSequence
  const promise = (async () => {
    try {
      if (scope.kind === "global") {
        const catalog = await loadGlobalComposerReferences(authority)
        if (sequence !== expertSquadLoadSequence || !owns()) return
        publish(createGlobalComposerReferenceCatalogSnapshot(requestKey, catalog), catalog.expert_squads.page.catalog_revision)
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
      const revision = squads.status === "fulfilled" ? squads.value.catalog_revision : undefined
      if (revision && catalog.status === "fulfilled" && revision !== catalog.value.launch_catalog_revision) {
        throw new Error(t("chat.references.catalog_unavailable"))
      }
      publish(
        createComposerReferenceCatalogSnapshotFromSettled(requestKey, composerExpertSquadCatalogSnapshot(), {
          catalog,
          squads,
          missionSkills: missionSkillCatalog,
          chatCapability,
          activeInspection,
        }),
        revision,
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

type SearchScope = Extract<ComposerReferenceCatalogScopeState, { kind: "global" | "project" | "session" }>

type SquadPageRequest = {
  authority: ApiAuthority
  productPillar: ProductPillar
  query: string
  cursor?: string
}

function searchSquadPage(scope: SearchScope, input: SquadPageRequest) {
  return scope.kind === "global"
    ? searchGlobalComposerExpertSquads(input)
    : searchExpertSquads({ ...input, directory: scope.directory })
}

async function findSelectedSquad(
  scope: SearchScope,
  input: SquadPageRequest,
  revision: string,
  owns: () => boolean,
): Promise<ExpertSquadOption | undefined> {
  let cursor: string | undefined
  let count = 0
  const cursors = new Set<string>()
  for (;;) {
    const page = await searchSquadPage(scope, { ...input, cursor })
    if (!owns()) throw new DOMException("Composer selection superseded", "AbortError")
    if (page.catalog_revision !== revision) throw new Error(t("chat.references.catalog_unavailable"))
    const match = page.entries.find((entry) => entry.id === input.query && entry.product_pillars.includes(input.productPillar))
    if (match) return match
    count += page.entries.length
    if (page.next_cursor === null && count === page.total_count) return undefined
    // A partial or non-advancing window cannot establish absence.
    if (!page.next_cursor || cursors.has(page.next_cursor) || !page.entries.length || count >= page.total_count) {
      throw new Error(t("chat.references.catalog_unavailable"))
    }
    cursor = page.next_cursor
    cursors.add(cursor)
  }
}

/** Resolve only the draft's missing identities, without moving the picker's search window. */
export function createComposerSquadSelection() {
  const [selection, setSelection] = createSignal<ComposerSquadSelection>({ status: "pending" })
  const inventory = createMemo(() => {
    const snapshot = composerExpertSquadCatalogSnapshot()
    if (snapshot.requestKey !== composerReferenceCatalogRequestKey(composerIntent().productPillar)) return undefined
    return snapshot.inventory ?? null
  })

  createEffect(() => {
    const draft = captureComposerDraftRevision(panelComposerDraftKey())
    const ids = draft ? visibleComposerReferences(draft.entry.text).expertSquadIDs : []
    if (!ids.length) {
      setSelection({ status: "ready", unavailableIDs: [] })
      return
    }
    const scope = composerReferenceCatalogScope()
    const source = inventory()
    if (scope.kind === "pending" || scope.kind === "unavailable" || source === undefined) {
      setSelection({ status: "pending" })
      return
    }
    const snapshot = untrack(composerExpertSquadCatalogSnapshot)
    if (!source) {
      setSelection({ status: "failed", error: composerReferenceCatalogError(snapshot) })
      return
    }
    const authority = captureApiAuthority()
    const productPillar = composerIntent().productPillar
    const epoch = boardStore.selectEpoch
    const loaded = new Set(snapshot.squads
      .filter((item) => item.product_pillars.includes(productPillar))
      .map((item) => item.id))
    const missing = ids.filter((id) => !loaded.has(id))
    if (!missing.length) {
      setSelection({ status: "ready", unavailableIDs: [] })
      return
    }

    // The effect tracks the complete authored revision, including edit-away
    // and edit-back. Retire its delivery on a draft, selection or scope change.
    let retired = false
    onCleanup(() => { retired = true })
    const owns = () => !retired && isApiAuthorityCurrent(authority) && boardStore.selectEpoch === epoch &&
      snapshot.requestKey === composerReferenceCatalogRequestKey(composerIntent().productPillar) && inventory() === source

    const resolve = async () => {
      const resolved: ExpertSquadOption[] = []
      const unavailableIDs: string[] = []
      for (const id of missing) {
        const match = await findSelectedSquad(scope, { authority, productPillar, query: id }, source.revision, owns)
        if (!owns()) return
        if (match) resolved.push(match)
        else unavailableIDs.push(id)
      }
      if (resolved.length) {
        setComposerExpertSquadCatalogSnapshot((current) => ({
          ...current,
          squads: mergeComposerExpertSquadOptions(current.squads, resolved, ids),
        }))
      }
      if (!owns()) return
      const result = { status: "ready", unavailableIDs } as const
      setSelection(result)
      return result
    }
    const promise = untrack(resolve).catch((error) => {
      if (owns()) setSelection({ status: "failed", error: runtimeErrorMessage(error) })
      return undefined
    })
    setSelection({ status: "pending", promise })
  })
  return selection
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
    const page = await searchSquadPage(scope, { query, cursor, productPillar, authority })
    if (!owns()) return
    const inventory = composerExpertSquadCatalogSnapshot().inventory
    if (inventory && inventory.revision !== page.catalog_revision) {
      invalidateReferenceCatalog()
      return
    }
    // A paste or selection may have completed while the picker request was in flight.
    const draftIDs = visibleComposerReferences(composerDraftText(panelComposerDraftKey())).expertSquadIDs
    setComposerExpertSquadCatalogSnapshot((current) =>
      updateComposerExpertSquadSearch(
        current,
        requestKey,
        query,
        { status: "fulfilled", value: page },
        [...selectedExpertSquadIDs, ...draftIDs], cursor,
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
