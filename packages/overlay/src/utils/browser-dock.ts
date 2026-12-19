import type { BrowserOpenData } from "@opencorvus-ai/sdk"
import type { ApiAuthority } from "../services/api"
import { projectDirectoryKey } from "./project-directory"

type DockScope = { sessionID: string; directory: string; authority: ApiAuthority }
type OpenBody = BrowserOpenData["body"]

export function browserDockScopeTransition(
  previous: DockScope,
  next: DockScope,
  standalone: string,
  connection: { sessionID: string; ownedLiveSession: boolean } | undefined,
): "keep" | "disconnect" {
  if (
    projectDirectoryKey(previous.directory) !== projectDirectoryKey(next.directory) ||
    previous.authority.revision !== next.authority.revision
  ) return "disconnect"
  if (previous.sessionID === next.sessionID) return "keep"
  // The first message changes the conversation, but the browser still belongs to the dock.
  if (previous.sessionID === standalone && connection?.ownedLiveSession && connection.sessionID === standalone) return "keep"
  return "disconnect"
}

export function browserDockOpenInput(
  input: Pick<OpenBody, "sessionID" | "mode" | "url" | "viewport" | "browserTabId">,
): OpenBody {
  return {
    sessionID: input.sessionID,
    mode: input.mode,
    headless: true,
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.viewport === undefined ? {} : { viewport: input.viewport }),
    ...(input.browserTabId === undefined ? {} : { browserTabId: input.browserTabId }),
  }
}
