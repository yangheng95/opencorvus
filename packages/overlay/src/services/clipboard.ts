// ── copyText ──
// One clipboard writer for the whole overlay.
//
// `clipboard.writeText` is a declared host capability: the desktop host writes
// through Tauri, the browser host through `navigator.clipboard`. Going through
// the transport means both hosts get their own correct implementation, and the
// one place that knows why a write is impossible — an insecure origin, where
// `navigator.clipboard` does not exist — is the one place that says so.
//
// Components do not touch `navigator.clipboard` directly. Eight of them once
// did, and between them produced four different explanations for one condition
// plus two that silently did nothing at all.

import { getHostTransport } from "./host-transport-runtime"

/** Write `text` to the system clipboard, or throw explaining why not. */
export async function copyText(text: string): Promise<void> {
  await getHostTransport().native({ kind: "clipboard.writeText", text })
}

export class RichClipboardError extends Error {
  constructor(readonly reason: "insecure" | "unsupported" | "denied" | "write") {
    super(reason)
  }
}

/** Submit during the gesture. Both representations settle from one preparation. */
export async function copyRichText(prepare: () => Promise<{ html: string; text: string }>): Promise<void> {
  if (!globalThis.isSecureContext) throw new RichClipboardError("insecure")
  if (typeof ClipboardItem !== "function" || typeof navigator.clipboard?.write !== "function" ||
      (ClipboardItem.supports && !ClipboardItem.supports("text/html"))) throw new RichClipboardError("unsupported")
  const body = prepare()
  const html = body.then(value => new Blob([value.html], { type: "text/html" }))
  const text = body.then(value => new Blob([value.text], { type: "text/plain" }))
  // An immediate permission refusal may leave both promises unconsumed.
  void Promise.allSettled([html, text])
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/html": html, "text/plain": text })])
  } catch (error) {
    if (error instanceof Error && (error.name === "NotAllowedError" || error.name === "SecurityError"))
      throw new RichClipboardError("denied")
    if (error instanceof TypeError || (error instanceof Error && error.name === "NotSupportedError"))
      throw new RichClipboardError("unsupported")
    throw new RichClipboardError("write")
  }
  await body
}
