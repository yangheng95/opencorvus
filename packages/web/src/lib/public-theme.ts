export const publicTheme = {
  storageKey: "opencorvus.public-theme",
  light: { color: "#f9f8f8", opposite: "dark" },
  dark: { color: "#0a0a0a", opposite: "light" },
} as const

type Theme = "light" | "dark"

// Keep this function self-contained. Both layouts run it before first paint.
export function createPublicThemeController(
  read: () => string | null,
  write: (theme: Theme) => void,
  system: () => Theme,
  apply: (theme: Theme) => void,
) {
  let explicit: Theme | undefined
  let stored: Theme | undefined
  function sync() {
    try {
      const value = read()
      if (value === "light" || value === "dark") {
        if (value !== stored) explicit = undefined
        stored = value
      } else {
        stored = undefined
      }
    } catch {
      // An inaccessible store cannot revoke a previously observed preference.
    }
    apply(explicit ?? stored ?? system())
  }

  function choose(theme: Theme) {
    explicit = theme
    apply(theme)
    try {
      write(theme)
      stored = theme
      explicit = undefined
    } catch {
      // A stale stored value must not override the choice on this page.
    }
  }

  function storage(value: string | null) {
    if (value === "light" || value === "dark") {
      explicit = undefined
      stored = value
    } else {
      stored = undefined
    }
    apply(explicit ?? stored ?? system())
  }
  return { sync, choose, storage }
}

export function publicThemeBoot(theme: typeof publicTheme, createController: typeof createPublicThemeController) {
  const root = document.documentElement
  const system = window.matchMedia("(prefers-color-scheme: dark)")
  const color = document.createElement("meta")
  color.name = "theme-color"
  const controller = createController(
    () => localStorage.getItem(theme.storageKey),
    (value) => localStorage.setItem(theme.storageKey, value),
    () => system.matches ? "dark" : "light",
    (value) => {
      root.dataset.theme = value
      root.style.colorScheme = value
      color.content = theme[value].color
    },
  )
  controller.sync()
  document.head.append(color)
  system.addEventListener("change", controller.sync)
  window.addEventListener("storage", (event) => {
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return
    } catch {
      // The browser blocked access, so the originating store cannot be verified.
      return
    }
    if (event.key === theme.storageKey || event.key === null) controller.storage(event.newValue)
  })
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) controller.sync()
  })
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element && event.target.closest("[data-oc-theme-toggle]"))) return
    controller.choose(root.dataset.theme === "dark" ? theme.dark.opposite : theme.light.opposite)
  })
}
