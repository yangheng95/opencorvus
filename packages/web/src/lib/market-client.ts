import { publicNumbers } from "./numbers"
import {
  PublicationExpired,
  PublicationSuperseded,
  fetchVerifiedExpertSquadBundle,
  resolveVerifiedExpertSquadBundle,
} from "./expert-squad-publication"

export function initializeMarketplace() {
  const marketRoot = document.querySelector<HTMLElement>("[data-market-root]")
  if (marketRoot) {
    const search = marketRoot.querySelector<HTMLInputElement>("#market-search")!
    const filters = Array.from(marketRoot.querySelectorAll<HTMLButtonElement>("[data-market-filter]"))
    const records = Array.from(marketRoot.querySelectorAll<HTMLElement>("[data-market-record]"))
    const status = marketRoot.querySelector<HTMLElement>("[data-market-status]")!
    const empty = marketRoot.querySelector<HTMLElement>("[data-market-empty]")!
    const { count } = publicNumbers(document.documentElement.lang.toLowerCase() === "zh-cn" ? "zh-cn" : "root")
    let activeFilter = "all"

    const refresh = () => {
      const query = search.value.trim().toLowerCase()
      let visible = 0
      for (const record of records) {
        const pillars = record.dataset.pillars?.split(" ") ?? []
        const pillarMatch =
          activeFilter === "all" || (activeFilter === "multi" ? pillars.length > 1 : pillars.includes(activeFilter))
        const searchMatch = !query || record.dataset.search?.includes(query)
        record.hidden = !(pillarMatch && searchMatch)
        if (!record.hidden) visible += 1
      }
      status.textContent =
        visible > 0
          ? `${count(visible)} ${visible === 1 ? status.dataset.countSingular : status.dataset.countSuffix}`
          : (status.dataset.emptyStatus ?? "")
      empty.hidden = visible > 0
    }

    search.addEventListener("input", refresh)
    for (const filter of filters) {
      filter.addEventListener("click", () => {
        activeFilter = filter.dataset.marketFilter ?? "all"
        for (const candidate of filters) candidate.setAttribute("aria-pressed", String(candidate === filter))
        refresh()
      })
    }
    refresh()
    search.disabled = false
    for (const filter of filters) filter.disabled = false
    marketRoot.querySelector<HTMLElement>("[data-market-enhancement]")!.hidden = true
  }
  const distributionRoot = document.querySelector<HTMLElement>("[data-distribution-download]")
  if (distributionRoot) void initializeDownload(distributionRoot)
}

export class StorageUnavailable extends Error {}

export function versionStorage(getStorage: () => Storage = () => window.localStorage) {
  function access<T>(operation: (storage: Storage) => T): T {
    try {
      return operation(getStorage())
    } catch {
      throw new StorageUnavailable()
    }
  }
  return {
    getItem: (key: string) => access((storage) => storage.getItem(key)),
    setItem: (key: string, value: string) => access((storage) => storage.setItem(key, value)),
  }
}

async function initializeDownload(root: HTMLElement) {
  const action = root.querySelector<HTMLButtonElement>("[data-distribution-action]")!
  const status = root.querySelector<HTMLElement>("[data-distribution-status]")!
  const data = root.dataset
  const refreshRequired = (error: unknown) => error instanceof PublicationExpired || error instanceof PublicationSuperseded
  const failure = (error: unknown) => {
    status.textContent =
      refreshRequired(error)
        ? data.expired!
        : error instanceof StorageUnavailable
          ? data.storage!
          : data.unavailable!
  }
  try {
    if (data.current !== "true") throw new PublicationExpired()
    status.textContent = data.preparing!
    const storage = versionStorage()
    const bundle = await resolveVerifiedExpertSquadBundle({
      pointerUrl: data.pointer!,
      expectedCatalog: { path: data.catalogPath!, sha256: data.catalogSha256!, bytes: Number(data.catalogBytes) },
      expectedResources: JSON.parse(data.resources!),
      trustedKeys: JSON.parse(data.trustedKeys!),
      storage,
    })
    const label = action.textContent
    action.addEventListener("click", async () => {
      if (action.disabled) return
      action.disabled = true
      status.textContent = data.verifying!
      try {
        const blob = await fetchVerifiedExpertSquadBundle(bundle, fetch, storage)
        const url = URL.createObjectURL(blob)
        try {
          const link = document.createElement("a")
          link.href = url
          link.download = "all-expert-squads.zip"
          link.click()
        } finally {
          window.setTimeout(() => URL.revokeObjectURL(url), 60000)
        }
        action.textContent = label
        status.textContent = data.ready!
      } catch (error) {
        failure(error)
        if (refreshRequired(error)) return
        action.textContent = data.retry!
      }
      action.disabled = false
    })
    status.textContent = data.ready!
    action.disabled = false
  } catch (error) {
    failure(error)
  }
}
