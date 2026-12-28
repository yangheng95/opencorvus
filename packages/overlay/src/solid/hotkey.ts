// ── useHotkey ──
//
// Registers a global keyboard shortcut on `document` or `window` and
// cleans it up when the owning component unmounts. Replaces component-local
// `document/window.addEventListener("keydown", …) +
// onCleanup(() => removeEventListener(…))` blocks in:
//   CommandPalette (Cmd/Ctrl+K, window, capture)
//   ChangesPanel   (Escape closes goal picker, document)
//
// Scope: keydown-only global listeners. Local element handlers
// (textarea onKeyDown, button onKeyDown) stay as JSX props — those
// are idiomatic Solid and don't benefit from the abstraction.
//
// Primary shortcuts use Command on Apple hosts and Control elsewhere.

import { onCleanup } from "solid-js"
import { getHostTransport } from "../services/host-transport-runtime"
import { detectBrowserExtensionShortcutPlatform } from "../utils/browser-extension"
import { isImeKeyboardEvent } from "../utils/keyboard"

// A browser may be running on a different platform from the build machine.
const commandHost = getHostTransport().kind === "browser"
  ? detectBrowserExtensionShortcutPlatform() === "mac"
  : __OPENCORVUS_BUILD_PLATFORM__ === "darwin"

export function matchesPrimaryModifier(event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">) {
  return event.metaKey === commandHost && event.ctrlKey === !commandHost
}

export function primaryShortcut(key: string, { alt = false, shift = false, command = commandHost } = {}) {
  const label = key.toUpperCase()
  const modifiers = [...(alt ? ["Alt"] : []), ...(shift ? ["Shift"] : [])]
  return {
    key: key.toLowerCase(), ctrl: !command, meta: command, alt, shift,
    display: command
      ? `${alt ? "⌥" : ""}${shift ? "⇧" : ""}⌘${label}`
      : ["Ctrl", ...modifiers, label].join("+"),
    aria: [command ? "Meta" : "Control", ...modifiers, label].join("+"),
  }
}

export const COMMAND_PALETTE_SHORTCUT = primaryShortcut("k")
export const QUICK_OPEN_SHORTCUT = primaryShortcut("p")

export type HotkeySpec = {
  /** Key to match (e.key). Case-insensitive for single ASCII letters. */
  key: string
  /**
   * Require the host's primary modifier alone, or neither modifier when false.
   */
  cmdOrCtrl?: boolean
  /** Require exact metaKey state. Ignored when `cmdOrCtrl` is set. */
  meta?: boolean
  /** Require exact ctrlKey state. Ignored when `cmdOrCtrl` is set. */
  ctrl?: boolean
  /** Require exact altKey state. */
  alt?: boolean
  /** Require exact shiftKey state. */
  shift?: boolean
  /** Global event target. Defaults to `document`. */
  target?: "window" | "document"
  /** Use capture phase. Defaults to `false`. */
  capture?: boolean
  /**
   * Optional guard — the handler is skipped when this returns `false`.
   * Useful for "only fire when the panel is open" checks without
   * exposing the open-state check inside the hook itself.
   */
  when?: () => boolean
  /** The action to run when all matchers pass. */
  run: (e: KeyboardEvent) => void
}

type HotkeyEventLike = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
> & Partial<Pick<KeyboardEvent, "code" | "isComposing" | "keyCode">>

export function matchesHotkey(
  spec: Pick<HotkeySpec, "key" | "cmdOrCtrl" | "meta" | "ctrl" | "alt" | "shift">,
  e: HotkeyEventLike,
): boolean {
  if (isImeKeyboardEvent(e)) return false
  // Option can produce a dead key even for a Command shortcut.
  const key = e.metaKey && e.altKey && e.code?.startsWith("Key") ? e.code.slice(3) : e.key
  if (key !== spec.key && key.toLowerCase() !== spec.key.toLowerCase()) return false
  if (spec.cmdOrCtrl !== undefined) {
    if (spec.cmdOrCtrl ? !matchesPrimaryModifier(e) : e.metaKey || e.ctrlKey) return false
  } else {
    if (spec.meta !== undefined && e.metaKey !== spec.meta) return false
    if (spec.ctrl !== undefined && e.ctrlKey !== spec.ctrl) return false
  }
  if (spec.alt !== undefined && e.altKey !== spec.alt) return false
  if (spec.shift !== undefined && e.shiftKey !== spec.shift) return false
  return true
}

export function useHotkey(input: HotkeySpec | HotkeySpec[]): void {
  if (typeof document === "undefined") return
  const specs = Array.isArray(input) ? input : [input]
  for (const spec of specs) {
    const capture = spec.capture ?? false
    const target: EventTarget = spec.target === "window" ? window : document
    const listener = (e: KeyboardEvent) => {
      if (!matchesHotkey(spec, e)) return
      if (spec.when && !spec.when()) return
      spec.run(e)
    }
    target.addEventListener("keydown", listener, capture)
    onCleanup(() => target.removeEventListener("keydown", listener, capture))
  }
}
