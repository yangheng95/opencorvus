export function bindTabs(list: HTMLElement, onSelect?: (active: HTMLButtonElement) => void) {
  const tabs = [...list.querySelectorAll<HTMLButtonElement>(':scope > [role="tab"]')]
  function select(active: HTMLButtonElement) {
    for (const tab of tabs) {
      const selected = tab === active
      tab.setAttribute("aria-selected", String(selected))
      tab.tabIndex = selected ? 0 : -1
      const panel = document.getElementById(tab.getAttribute("aria-controls")!)!
      panel.hidden = !selected
      panel.dataset.active = String(selected)
    }
    onSelect?.(active)
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => select(tab))
    tab.addEventListener("keydown", (event) => {
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key]
      if (next === undefined) return
      event.preventDefault()
      const target = tabs[(next + tabs.length) % tabs.length]!
      select(target)
      target.focus()
    })
  })
  if (tabs.length) select(tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ?? tabs[0]!)
}
