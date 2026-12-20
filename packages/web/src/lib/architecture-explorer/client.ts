import { currentEngineArtifactKinds } from "../../content/platform-facts.generated"
import { architectureCopy, architectureDomains, architectureViews, highlightedArtifactKinds } from "./data"
import {
  componentByID,
  componentSearchText,
  domainByID,
  itemSearchText,
  localize,
  preferredViewForDomain,
  recordLabels,
  viewByID,
} from "./lookup"
import type { ArchComponent, ArchDomain, ArchLocale } from "./types"

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text.length > 0) el.textContent = text
  return el
}

function control(group: string, id: string, label = ""): HTMLButtonElement {
  const button = createElement("button", group, label)
  button.type = "button"
  // The same domain can appear in the index, flow and grid at once.
  button.dataset.archControl = `${group}:${id}`
  return button
}

function clear(el: HTMLElement): void {
  el.replaceChildren()
}

function requireElement<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector(selector)
  if (!el) throw new Error(`architecture explorer: missing element ${selector}`)
  return el as T
}

function initArchitectureExplorer(root: HTMLElement): void {
  const localeValue = root.dataset.locale
  if (localeValue !== "en" && localeValue !== "zh") throw new Error("architecture explorer: invalid locale")
  const locale: ArchLocale = localeValue
  const copy = architectureCopy[locale]
  const els = {
    search: requireElement<HTMLInputElement>(root, "[data-arch-search]"),
    tabs: requireElement<HTMLElement>(root, "[data-arch-view-tabs]"),
    stats: requireElement<HTMLElement>(root, "[data-arch-stats]"),
    domainCount: requireElement<HTMLElement>(root, "[data-arch-domain-count]"),
    domainList: requireElement<HTMLElement>(root, "[data-arch-domain-list]"),
    viewTitle: requireElement<HTMLElement>(root, "[data-arch-view-title]"),
    viewSummary: requireElement<HTMLElement>(root, "[data-arch-view-summary]"),
    flow: requireElement<HTMLElement>(root, "[data-arch-flow]"),
    grid: requireElement<HTMLElement>(root, "[data-arch-domain-grid]"),
    contracts: requireElement<HTMLElement>(root, "[data-arch-contracts]"),
    inspector: requireElement<HTMLElement>(root, "[data-arch-inspector]"),
    evidence: requireElement<HTMLElement>(root, "[data-arch-evidence]"),
  }

  let activeViewID = "runtime"
  let activeDomainID = "engine-spine"
  let activeComponentID = ""
  let search = ""

  els.search.placeholder = copy.searchPlaceholder
  els.search.addEventListener("input", () => {
    search = els.search.value.trim().toLowerCase()
    if (search.length > 0) {
      const firstMatch = architectureDomains.find((domain) => matches(domain))
      if (firstMatch) {
        activeViewID = preferredViewForDomain(firstMatch.id, activeViewID)
        activeDomainID = firstMatch.id
        if (activeComponentID) {
          const found = componentByID(activeComponentID)
          if (found.domain.id !== firstMatch.id || !componentMatches(found.component)) activeComponentID = ""
        }
      }
    }
    render()
  })

  function activeDomainIDs(): Set<string> {
    return new Set(viewByID(activeViewID).sequence)
  }

  function matches(domain: ArchDomain): boolean {
    return search.length === 0 || itemSearchText(domain, locale).includes(search)
  }

  function searchHasMatches(): boolean {
    return search.length === 0 || architectureDomains.some((domain) => matches(domain))
  }

  function componentMatches(component: ArchComponent): boolean {
    return !search || componentSearchText(component, locale).includes(search)
  }

  function relatedContracts(domainID: string): string[] {
    const view = viewByID(activeViewID)
    return view.contracts
      .filter(([fromID, toID]) => fromID === domainID || toID === domainID)
      .map(([fromID, toID, label]) => {
        const from = domainByID(fromID)
        const to = domainByID(toID)
        return `${localize(from.title, locale)} -> ${localize(to.title, locale)}: ${localize(label, locale)}`
      })
  }

  function selectionPath(domain: ArchDomain, component?: ArchComponent): string {
    const view = viewByID(activeViewID)
    const parts = [localize(view.title, locale), localize(domain.title, locale)]
    if (component) parts.push(localize(component.title, locale))
    return parts.join(" / ")
  }

  function setDomain(id: string): void {
    activeViewID = preferredViewForDomain(id, activeViewID)
    activeDomainID = id
    activeComponentID = ""
    render()
  }

  function setComponent(id: string): void {
    const found = componentByID(id)
    activeViewID = preferredViewForDomain(found.domain.id, activeViewID)
    activeDomainID = found.domain.id
    activeComponentID = id
    render()
  }

  function renderTabs(): void {
    clear(els.tabs)
    for (const view of architectureViews) {
      const button = control("oc-arch-view-tab", view.id, localize(view.title, locale))
      button.setAttribute("aria-pressed", view.id === activeViewID ? "true" : "false")
      button.addEventListener("click", () => {
        activeViewID = view.id
        const selectedView = viewByID(activeViewID)
        if (!selectedView.sequence.includes(activeDomainID)) {
          const firstDomainID = selectedView.sequence[0]
          if (!firstDomainID) throw new Error(`architecture explorer: empty sequence for view ${activeViewID}`)
          activeDomainID = firstDomainID
          activeComponentID = ""
        }
        render()
      })
      els.tabs.appendChild(button)
    }
  }

  function renderStats(): void {
    clear(els.stats)
    const values = [
      String(architectureDomains.length),
      String(architectureDomains.reduce((total, domain) => total + domain.components.length, 0)),
      String(currentEngineArtifactKinds.length),
      String(highlightedArtifactKinds.length),
    ]
    for (const [index, label] of copy.statLabels.entries()) {
      const card = createElement("div", "oc-arch-stat")
      const value = values[index]
      if (!value) throw new Error(`architecture explorer: missing stat value ${index}`)
      card.appendChild(createElement("strong", "", value))
      card.appendChild(createElement("span", "", label))
      els.stats.appendChild(card)
    }
    els.domainCount.textContent = `${architectureDomains.length}`
  }

  function renderDomainList(): void {
    clear(els.domainList)
    let visible = 0
    for (const domain of architectureDomains) {
      const isMatch = matches(domain)
      if (search.length > 0 && !isMatch) continue
      if (isMatch) visible += 1
      const button = control("oc-arch-domain-button", domain.id)
      button.dataset.domainId = domain.id
      button.style.setProperty("--domain-color", domain.color)
      button.dataset.match = isMatch ? "true" : "false"
      button.setAttribute("aria-current", domain.id === activeDomainID ? "true" : "false")
      button.addEventListener("click", () => setDomain(domain.id))

      const line = createElement("div", "oc-arch-domain-line")
      line.appendChild(createElement("span", "oc-arch-domain-index", domain.index))
      line.appendChild(createElement("span", "oc-arch-domain-name", localize(domain.title, locale)))
      button.appendChild(line)
      button.appendChild(createElement("span", "oc-arch-domain-sub", localize(domain.summary, locale)))
      els.domainList.appendChild(button)
    }
    if (visible === 0) els.domainList.appendChild(createElement("div", "oc-arch-empty", copy.noSearch))
  }

  function renderFlow(): void {
    const view = viewByID(activeViewID)
    els.viewTitle.textContent = localize(view.title, locale)
    els.viewSummary.textContent = localize(view.summary, locale)
    clear(els.flow)
    for (const domainID of view.sequence) {
      const domain = domainByID(domainID)
      const button = control("oc-arch-flow-card", domain.id)
      button.dataset.domainId = domain.id
      button.style.setProperty("--domain-color", domain.color)
      button.setAttribute("aria-pressed", domain.id === activeDomainID ? "true" : "false")
      button.addEventListener("click", () => setDomain(domain.id))
      button.appendChild(createElement("span", "oc-arch-layer-tag", localize(domain.layer, locale)))
      button.appendChild(createElement("b", "", `${domain.index} ${localize(domain.title, locale)}`))
      button.appendChild(createElement("small", "", localize(domain.summary, locale)))
      els.flow.appendChild(button)
    }
  }

  function renderDomainGrid(): void {
    clear(els.grid)
    const focused = activeDomainIDs()
    let visible = 0
    for (const domain of architectureDomains) {
      const isMatch = matches(domain)
      if (search.length > 0 && !isMatch) continue
      if (isMatch) visible += 1
      const card = createElement("article", "oc-arch-domain-card")
      card.dataset.domainId = domain.id
      card.style.setProperty("--domain-color", domain.color)
      card.dataset.match = isMatch ? "true" : "false"
      card.dataset.selected = domain.id === activeDomainID ? "true" : "false"
      if (!focused.has(domain.id)) card.style.opacity = search.length > 0 && isMatch ? "0.72" : "0.46"

      const select = control("oc-arch-domain-select", domain.id)
      select.dataset.domainId = domain.id
      select.style.setProperty("--domain-color", domain.color)
      select.setAttribute("aria-pressed", domain.id === activeDomainID ? "true" : "false")
      select.addEventListener("click", () => setDomain(domain.id))

      const header = createElement("div", "oc-arch-domain-card-header")
      header.appendChild(createElement("span", "oc-arch-domain-index", domain.index))
      const titleBlock = createElement("div")
      titleBlock.appendChild(createElement("span", "oc-arch-layer-tag", localize(domain.layer, locale)))
      titleBlock.appendChild(createElement("h3", "", localize(domain.title, locale)))
      header.appendChild(titleBlock)
      select.appendChild(header)
      select.appendChild(createElement("p", "", localize(domain.summary, locale)))
      card.appendChild(select)

      const chips = createElement("div", "oc-arch-component-list")
      for (const component of domain.components) {
        if (search.length > 0 && !componentMatches(component)) continue
        const chip = control("oc-arch-component-chip", component.id, localize(component.title, locale))
        chip.dataset.componentId = component.id
        chip.style.setProperty("--domain-color", domain.color)
        chip.setAttribute("aria-pressed", component.id === activeComponentID ? "true" : "false")
        chip.addEventListener("click", (event: MouseEvent) => {
          event.stopPropagation()
          setComponent(component.id)
        })
        chips.appendChild(chip)
      }
      card.appendChild(chips)

      const records = createElement("ul", "oc-arch-records")
      for (const record of recordLabels(domain, locale).slice(0, 3)) records.appendChild(createElement("li", "", record))
      card.appendChild(records)
      els.grid.appendChild(card)
    }
    if (visible === 0) els.grid.appendChild(createElement("div", "oc-arch-empty", copy.noSearch))
  }

  function renderContracts(): void {
    const view = viewByID(activeViewID)
    clear(els.contracts)
    for (const [fromID, toID, label] of view.contracts) {
      const from = domainByID(fromID)
      const to = domainByID(toID)
      const row = createElement("div", "oc-arch-contract-row")
      row.style.setProperty("--domain-color", from.color)
      row.appendChild(createElement("div", "oc-arch-contract-node", localize(from.title, locale)))
      row.appendChild(createElement("p", "", localize(label, locale)))
      row.appendChild(createElement("div", "oc-arch-contract-node", localize(to.title, locale)))
      els.contracts.appendChild(row)
    }
  }

  function renderInspector(): void {
    clear(els.inspector)
    if (!searchHasMatches()) {
      els.inspector.appendChild(createElement("div", "oc-arch-empty", copy.noSearch))
      return
    }
    const domain = domainByID(activeDomainID)
    const inner = createElement("div", "oc-arch-inspector-inner")
    inner.style.setProperty("--domain-color", domain.color)

    if (activeComponentID) {
      const found = componentByID(activeComponentID)
      inner.appendChild(createElement("div", "oc-arch-inspector-kicker", copy.selectedComponent))
      inner.appendChild(createElement("h3", "", localize(found.component.title, locale)))
      inner.appendChild(createElement("p", "", localize(found.component.responsibility, locale)))
      inner.appendChild(detailList(copy.selectionPath, [selectionPath(found.domain, found.component)], "text"))
      inner.appendChild(detailList(copy.sourcePaths, found.component.sources, "code"))
      inner.appendChild(detailList(copy.durableRecords, recordLabels(found.domain, locale), "code"))
      inner.appendChild(detailList(copy.boundaries, found.domain.boundaries.map((item) => localize(item, locale)), "text"))
      inner.appendChild(detailList(copy.relatedContracts, relatedContracts(found.domain.id), "text"))
    } else {
      inner.appendChild(createElement("div", "oc-arch-inspector-kicker", copy.selectedDomain))
      inner.appendChild(createElement("h3", "", localize(domain.title, locale)))
      inner.appendChild(createElement("p", "", localize(domain.summary, locale)))
      inner.appendChild(detailList(copy.selectionPath, [selectionPath(domain)], "text"))
      inner.appendChild(detailList(copy.durableRecords, recordLabels(domain, locale), "code"))
      inner.appendChild(detailList(copy.sourcePaths, domain.sources, "code"))
      inner.appendChild(detailList(copy.responsibilities, domain.responsibilities.map((item) => localize(item, locale)), "text"))
      inner.appendChild(detailList(copy.boundaries, domain.boundaries.map((item) => localize(item, locale)), "text"))
      inner.appendChild(detailList(copy.relatedContracts, relatedContracts(domain.id), "text"))
    }

    els.inspector.appendChild(inner)
  }

  function detailList(title: string, items: string[], mode: "code" | "text"): HTMLElement {
    const block = createElement("div", "oc-arch-detail-block")
    block.appendChild(createElement("h4", "", title))
    if (mode === "code") {
      const list = createElement("div", "oc-arch-code-list")
      for (const item of items) list.appendChild(createElement("code", "", item))
      block.appendChild(list)
    } else {
      const list = createElement("ul")
      for (const item of items) list.appendChild(createElement("li", "", item))
      block.appendChild(list)
    }
    return block
  }

  function renderEvidence(): void {
    clear(els.evidence)
    if (!searchHasMatches()) {
      els.evidence.appendChild(createElement("div", "oc-arch-empty", copy.noSearch))
      return
    }
    const domain = domainByID(activeDomainID)
    const evidenceItems = activeComponentID
      ? (() => {
          const found = componentByID(activeComponentID)
          return [
            { label: copy.selectionPath, value: selectionPath(found.domain, found.component) },
            { label: copy.responsibilities, value: localize(found.component.responsibility, locale) },
            ...found.component.sources.map((source) => ({ label: copy.sourcePaths, value: source })),
            ...recordLabels(found.domain, locale).map((record) => ({ label: copy.durableRecords, value: record })),
          ]
        })()
      : [
          { label: copy.selectionPath, value: selectionPath(domain) },
          ...recordLabels(domain, locale).map((record) => ({ label: copy.durableRecords, value: record })),
          ...domain.sources.map((source) => ({ label: copy.sourcePaths, value: source })),
        ]
    for (const item of evidenceItems) {
      const card = createElement("div", "oc-arch-evidence-item")
      card.appendChild(createElement("strong", "", item.label))
      card.appendChild(createElement("span", "", item.value))
      els.evidence.appendChild(card)
    }
  }

  function render(): void {
    const focused = root.querySelector<HTMLButtonElement>("button:focus")?.dataset.archControl
    renderTabs()
    renderDomainList()
    renderFlow()
    renderDomainGrid()
    renderContracts()
    renderInspector()
    renderEvidence()
    if (focused) {
      const replacement = root.querySelector<HTMLButtonElement>(`[data-arch-control="${CSS.escape(focused)}"]`)
      replacement?.focus({ preventScroll: true })
    }
  }

  renderStats()
  render()
}

for (const root of document.querySelectorAll<HTMLElement>("[data-oc-architecture-explorer]")) initArchitectureExplorer(root)
