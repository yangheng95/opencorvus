// ── Window / UI Service ──
// Exported functions:
// showOverlayWindow — reveal the mounted Tauri application window
// quitOverlayAfterConfirmation — quit the Tauri overlay process after UI confirmation

import { getHostTransport } from "./host-transport-runtime"
import { getTauriWindowHandle } from "./tauri-transport"

export async function showOverlayWindow(): Promise<void> {
  const nativeWindow = getTauriWindowHandle()
  if (!nativeWindow) return
  await nativeWindow.show()
  await nativeWindow.setFocus()
}

export async function quitOverlayAfterConfirmation(): Promise<void> {
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["window.quit"]) throw new Error("window.quit unavailable")
  const result = await transport.native({ kind: "window.quit" })
  if (result !== true) throw new Error("window.quit failed")
}
