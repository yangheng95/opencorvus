import { currentEngineArtifactKinds } from "../../content/platform-facts.generated"
import { publicNumbers } from "../numbers"
import { architectureCopy, architectureDomains, architectureViews, highlightedArtifactKinds } from "./data"
import {
  preferredViewForDomain,
  componentSearchText,
  domainByID,
  itemSearchText,
  localize,
  recordLabels,
  viewByID,
} from "./lookup"
import type { ArchDomain, ArchLocale, ArchitectureSelection, LocalizedText } from "./types"

export const initialSelection: ArchitectureSelection = {
  view: "runtime",
  domain: "engine-spine",
  component: "",
  search: "",
}

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

export function architectureFacts(locale: ArchLocale) {
  const { count } = publicNumbers(locale === "zh" ? "zh-cn" : "root")
  return [
    architectureDomains.length,
    architectureDomains.reduce((total, d) => total + d.components.length, 0),
    currentEngineArtifactKinds.length,
    highlightedArtifactKinds.length,
  ].map((value) => count(value))
}

export function resolveArchitectureSelection(locale: ArchLocale, state: ArchitectureSelection, nextView?: string) {
  const search = nextView ? "" : state.search.trim().toLowerCase()
  const domains = architectureDomains.filter((domain) => itemSearchText(domain, locale).includes(search))
  const requested = viewByID(nextView ?? state.view)
  const activeID = nextView && !requested.sequence.includes(state.domain) ? requested.sequence[0] : state.domain
  const selected = domains.find((domain) => domain.id === activeID) ?? domains[0]
  const view = selected ? viewByID(preferredViewForDomain(selected.id, requested.id)) : requested
  const component = selected?.components.find((item) =>
    item.id === state.component && componentSearchText(item, locale).includes(search))
  return {
    domains, selected, component, view,
    state: { search, view: view.id, domain: selected?.id ?? "", component: component?.id ?? "" },
  }
}

export function architectureSections(locale: ArchLocale, selection = resolveArchitectureSelection(locale, initialSelection)) {
  const copy = architectureCopy[locale]
  const { domains, selected, component, view, state } = selection
  const text = (value: LocalizedText | string) => escape(localize(value, locale))
  const empty = '<div class="oc-arch-empty">' + text(copy.noSearch) + "</div>"
  const color = (d: ArchDomain) => 'style="--domain-color:' + escape(d.color) + '"'
  const domainAttrs = (d: ArchDomain) => `data-domain-id="${escape(d.id)}" ${color(d)}`
  function button(group: string, id: string, active: boolean, body: string, attrs = "") {
    const current = group === "domain-button" ? "aria-current" : "aria-pressed"
    return `<button type="button" class="oc-arch-${group}" data-arch-control="${group}:${escape(id)}" ${current}="${active}" ${attrs}>${body}</button>`
  }
  const facts = architectureFacts(locale)
  const stats = copy.statLabels
    .map((label, i) => `<div class="oc-arch-stat"><strong>${facts[i]}</strong><span>${text(label)}</span></div>`)
    .join("")
  const tabs = architectureViews.map((v) => button("view-tab", v.id, v.id === view.id, text(v.title))).join("")
  const index = (d: ArchDomain) => `<span class="oc-arch-domain-index">${text(d.index)}</span>`
  const layer = (d: ArchDomain) => `<span class="oc-arch-layer-tag">${text(d.layer)}</span>`
  const list =
    domains
      .map((d) =>
        button(
          "domain-button",
          d.id,
          d.id === selected?.id,
          `<div class="oc-arch-domain-line">${index(d)}<span class="oc-arch-domain-name">${text(d.title)}</span></div><span class="oc-arch-domain-sub">${text(d.summary)}</span>`,
          domainAttrs(d) + ' data-match="true"',
        ),
      )
      .join("") || empty
  const flow = view.sequence
    .map(domainByID)
    .map((d) =>
      button(
        "flow-card",
        d.id,
        d.id === selected?.id,
        `${layer(d)}<b>${text(d.index)} ${text(d.title)}</b><small>${text(d.summary)}</small>`,
        domainAttrs(d),
      ),
    )
    .join("")
  const items = (values: string[]) => values.map((v) => `<li>${text(v)}</li>`).join("")
  const grid =
    domains
      .map((d) => {
        const active = d.id === selected?.id
        const header = `<div class="oc-arch-domain-card-header">${index(d)}<div>${layer(d)}<h3>${text(d.title)}</h3></div></div><p>${text(d.summary)}</p>`
        const chips = d.components
          .filter((c) => componentSearchText(c, locale).includes(state.search))
          .map((c) =>
            button(
              "component-chip",
              c.id,
              c.id === state.component,
              text(c.title),
              `data-component-id="${escape(c.id)}" ${color(d)}`,
            ),
          )
          .join("")
        return `<article class="oc-arch-domain-card" ${domainAttrs(d)} data-match="true" data-selected="${active}" data-focused="${view.sequence.includes(d.id)}">${button("domain-select", d.id, active, header, domainAttrs(d))}<div class="oc-arch-component-list">${chips}</div><ul class="oc-arch-records">${items(recordLabels(d, locale).slice(0, 3))}</ul></article>`
      })
      .join("") || empty
  const contracts = view.contracts
    .map(
      ([from, to, label]) =>
        `<div class="oc-arch-contract-row" ${color(domainByID(from))}><div class="oc-arch-contract-node">${text(domainByID(from).title)}</div><p>${text(label)}</p><div class="oc-arch-contract-node">${text(domainByID(to).title)}</div></div>`,
    )
    .join("")
  const sections = {
    "view-tabs": tabs,
    stats,
    "domain-count": publicNumbers(locale === "zh" ? "zh-cn" : "root").count(domains.length),
    "domain-list": list,
    "view-title": text(view.title),
    "view-summary": text(view.summary),
    flow,
    "domain-grid": grid,
    contracts,
  }
  if (!selected) return { ...sections, inspector: empty, evidence: empty }
  const translate = (v: LocalizedText) => localize(v, locale)
  const related = view.contracts
    .filter(([a, b]) => a === selected.id || b === selected.id)
    .map(
      ([a, b, label]) => `${translate(domainByID(a).title)} → ${translate(domainByID(b).title)} · ${translate(label)}`,
    )
  const path = [view.title, selected.title, ...(component ? [component.title] : [])].map(translate).join(" / ")
  const records = recordLabels(selected, locale)
  const sources = component?.sources ?? selected.sources
  function block(label: string, values: string[], code = false) {
    const body = code
      ? `<div class="oc-arch-code-list">${values.map((v) => `<code>${text(v)}</code>`).join("")}</div>`
      : `<ul>${items(values)}</ul>`
    return `<div class="oc-arch-detail-block"><h4>${text(label)}</h4>${body}</div>`
  }
  const durable = block(copy.durableRecords, records, true)
  const anchors = block(copy.sourcePaths, sources, true)
  const inspector = `<div class="oc-arch-inspector-inner" ${color(selected)}>
 <div class="oc-arch-inspector-kicker">${text(component ? copy.selectedComponent : copy.selectedDomain)}</div>
 <h3>${text(component?.title ?? selected.title)}</h3><p>${text(component?.responsibility ?? selected.summary)}</p>
 ${block(copy.selectionPath, [path])}
 ${component ? anchors + durable : durable + anchors + block(copy.responsibilities, selected.responsibilities.map(translate))}
 ${block(copy.boundaries, selected.boundaries.map(translate))}${block(copy.relatedContracts, related)}</div>`
  const evidenceItems = (label: string, values: string[]) =>
    values
      .map((v) => `<div class="oc-arch-evidence-item"><strong>${text(label)}</strong><span>${text(v)}</span></div>`)
      .join("")
  const evidence = evidenceItems(copy.selectionPath, [path]) +
      (component
        ? evidenceItems(copy.responsibilities, [translate(component.responsibility)]) +
          evidenceItems(copy.sourcePaths, sources) +
          evidenceItems(copy.durableRecords, records)
        : evidenceItems(copy.durableRecords, records) + evidenceItems(copy.sourcePaths, sources))
  return { ...sections, inspector, evidence }
}
