import { architectureDomains } from "./data"
import { componentByID, componentSearchText, itemSearchText, preferredViewForDomain, viewByID } from "./lookup"
import { architectureSections, initialSelection } from "./render"

function initArchitectureExplorer(root: HTMLElement) {
  const locale = root.dataset.locale
  if (locale !== "en" && locale !== "zh") throw new Error("Invalid architecture locale")
  const state = { ...initialSelection }
  const search = root.querySelector<HTMLInputElement>("[data-arch-search]")!
  const render = () => {
    const focused = root.querySelector<HTMLButtonElement>("button:focus")?.dataset.archControl
    for (const [name, html] of Object.entries(architectureSections(locale, state))) {
      const section = root.querySelector<HTMLElement>(`[data-arch-${name}]`)!
      section.innerHTML = html
    }
    if (focused)
      root
        .querySelector<HTMLButtonElement>(`[data-arch-control="${CSS.escape(focused)}"]`)
        ?.focus({ preventScroll: true })
  }
  function selectDomain(id: string, component = "") {
    state.view = preferredViewForDomain(id, state.view)
    state.domain = id
    state.component = component
  }
  search.addEventListener("input", () => {
    state.search = search.value.trim().toLowerCase()
    if (state.search) {
      const domain = architectureDomains.find((d) => itemSearchText(d, locale).includes(state.search))
      if (domain)
        selectDomain(
          domain.id,
          domain.components.find(
            (c) => c.id === state.component && componentSearchText(c, locale).includes(state.search),
          )?.id,
        )
    }
    render()
  })
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return
    const [group, id] =
      event.target.closest<HTMLButtonElement>("[data-arch-control]")?.dataset.archControl?.split(":") ?? []
    if (!id) return
    if (group === "view-tab") {
      const view = viewByID(id)
      state.view = view.id
      if (!view.sequence.includes(state.domain)) selectDomain(view.sequence[0]!)
    } else if (group === "component-chip") selectDomain(componentByID(id).domain.id, id)
    else selectDomain(id)
    render()
  })
  search.disabled = false
}
for (const root of document.querySelectorAll<HTMLElement>("[data-oc-architecture-explorer]"))
  initArchitectureExplorer(root)
