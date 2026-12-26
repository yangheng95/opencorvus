import { componentByID } from "./lookup"
import { architectureSections, initialSelection, resolveArchitectureSelection } from "./render"

function initArchitectureExplorer(root: HTMLElement) {
  const locale = root.dataset.locale
  if (locale !== "en" && locale !== "zh") throw new Error("Invalid architecture locale")
  let state = initialSelection
  const search = root.querySelector<HTMLInputElement>("[data-arch-search]")!
  const render = (nextView?: string) => {
    const selection = resolveArchitectureSelection(locale, state, nextView)
    state = selection.state
    if (nextView) search.value = ""
    const focused = root.querySelector<HTMLButtonElement>("button:focus")?.dataset.archControl
    for (const [name, html] of Object.entries(architectureSections(locale, selection))) {
      const section = root.querySelector<HTMLElement>(`[data-arch-${name}]`)!
      section.innerHTML = html
    }
    if (focused)
      root
        .querySelector<HTMLButtonElement>(`[data-arch-control="${CSS.escape(focused)}"]`)
        ?.focus({ preventScroll: true })
  }
  search.addEventListener("input", () => {
    state = { ...state, search: search.value }
    render()
  })
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return
    const [group, id] =
      event.target.closest<HTMLButtonElement>("[data-arch-control]")?.dataset.archControl?.split(":") ?? []
    if (!id) return
    if (group === "view-tab") return render(id)
    const domain = group === "component-chip" ? componentByID(id).domain.id : id
    if (group === "flow-card") search.value = ""
    state = { ...state, domain, component: group === "component-chip" ? id : "", search: search.value }
    render()
  })
  search.disabled = false
}
for (const root of document.querySelectorAll<HTMLElement>("[data-oc-architecture-explorer]"))
  initArchitectureExplorer(root)
