import z from "zod"
import type { BrowserConsoleEntry, BrowserPageErrorEntry, BrowserNetworkEntry, BrowserMode } from "./protocol"
import { FifoPermitPool } from "../util/queue"
import { BrowserTabs } from "./execution"

import type {
  Browser as PlaywrightBrowser,
  BrowserContext as PlaywrightContext,
  Page as PlaywrightPage,
  CDPSession as PlaywrightCdpSession,
} from "playwright-core"

// Commands implemented by the OpenCorvus relay extend Chromium's protocol.
export type ExtensionSession = PlaywrightCdpSession & {
  send(method: "OpenCorvus.attachTab", params: { tabId: number }): Promise<{ targetId: string; tabId: number }>
  send(method: "OpenCorvus.detachTab", params: { tabId: number }): Promise<void>
  send(method: "OpenCorvus.beginMutation", params: { tabId: number; id: string }): Promise<void>
  send(method: "OpenCorvus.endMutation", params: { id: string }): Promise<void>
  send(method: "OpenCorvus.beginDownload" | "OpenCorvus.endDownload"): Promise<void>
  send(
    method: "OpenCorvus.finishDownload",
  ): Promise<{ suggestedFilename?: string; path: string; bytes: number; url: string }>
}

interface DialogRecord {
  at: number
  type: string
  message: string
  defaultValue: string
  decision: "accept" | "dismiss"
  url: string
}

interface DownloadRecord {
  at: number
  suggestedFilename: string
  path: string
  url: string
}

interface ManagedTab {
  tabId: string
  browserTabId?: number
  ownsPage: boolean
  listeners: Array<() => void>
  chromium?: { page: string; context: string; tab?: string }
  openerTabId?: string
  sessionId: string
  page: PlaywrightPage
  viewport?: { width: number; height: number }
  consoleEntries: BrowserConsoleEntry[]
  pageErrors: BrowserPageErrorEntry[]
  networkEntries: BrowserNetworkEntry[]
  requests: WeakMap<object, { entry: BrowserNetworkEntry; startedAt: number }>
  dialogPolicy: { decision: "accept" | "dismiss"; promptText?: string; navigation?: number; oneShot?: boolean }
  dialogs: DialogRecord[]
  downloads: DownloadRecord[]
  navigation: number
  heading?: { navigation: number; title: string }
  latestSnapshotId?: string
  snapshotRefs?: Set<string>
  previousView?: { url: string; tree: string; interactiveOnly: boolean; boxes: boolean; depth?: number }
  operations: FifoPermitPool
}

interface Screencast {
  occurrence: string
  tab: ManagedTab
  cdp?: PlaywrightCdpSession
  timer?: ReturnType<typeof setTimeout>
  onNavigate?: () => void
}

const BrowserNetworkPolicySchema = z.object({
  allow_private_network: z.boolean(),
  allowed_origins: z.array(z.string()),
  blocked_origins: z.array(z.string()),
  trusted_loopback_origins: z.array(z.string()),
  self_origin: z.string().optional(),
  generation: z.number().int().positive(),
})

export type BrowserNetworkPolicy = z.infer<typeof BrowserNetworkPolicySchema>

export function parseBrowserNetworkPolicy(policy: unknown, generation: unknown) {
  return BrowserNetworkPolicySchema.parse({ ...(policy as object), generation })
}

interface ManagedSession {
  pendingRetirements?: Map<ManagedTab, Promise<void>>
  cleanup?: { reason: string; tabs: Set<ManagedTab>; pending?: Promise<void> }
  disconnect?: () => void
  screencast?: Screencast
  /** Serializes creation, attachment and selection through the active-tab receipt and handoff. */
  readonly attachment: FifoPermitPool
  sessionId: string
  ownerKey: string
  mode: BrowserMode
  networkPolicy: BrowserNetworkPolicy
  cdpEndpoint?: string
  browser: PlaywrightBrowser
  context: PlaywrightContext
  ownsContext: boolean
  ownsBrowser: boolean
  disposeTransport?: () => Promise<void>
  viewport?: { width: number; height: number }
  tabs: BrowserTabs<ManagedTab>
  createdAt: number
  lastActiveAt: number
}

export {
  type ManagedSession,
  type ManagedTab,
  type PlaywrightPage,
  type PlaywrightBrowser,
  type DownloadRecord,
  type Screencast,
  type PlaywrightContext,
}
