import type { BrowserConsoleEntry, BrowserPageErrorEntry, BrowserNetworkEntry, BrowserMode } from "./protocol"
import { FifoPermitPool } from "../util/queue"
import { BrowserTabs } from "./execution"

type PlaywrightBrowser = any
type PlaywrightContext = any
type PlaywrightPage = any
type PlaywrightCdpSession = any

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
  dialogPolicy: { decision: "accept" | "dismiss"; promptText?: string }
  dialogs: DialogRecord[]
  downloads: DownloadRecord[]
  navigation: number
  latestSnapshotId?: string
  previousView?: { url: string; tree: string; interactiveOnly: boolean; boxes: boolean; depth?: number }
  operations: FifoPermitPool
}

interface Screencast {
  tab: ManagedTab
  cdp?: PlaywrightCdpSession
  timer?: ReturnType<typeof setTimeout>
}

interface ManagedSession {
  cleanup?: { reason: string; tabs: Set<ManagedTab>; pending?: Promise<void> }
  disconnect?: () => void
  screencast?: Screencast
  attachment: FifoPermitPool
  sessionId: string
  ownerKey: string
  mode: BrowserMode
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
  type PlaywrightCdpSession,
  type ManagedTab,
  type PlaywrightPage,
  type PlaywrightBrowser,
  type DownloadRecord,
  type Screencast,
  type PlaywrightContext,
}
