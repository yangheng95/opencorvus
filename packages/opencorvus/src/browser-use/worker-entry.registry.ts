import { BrowserWorkerCalls } from "./execution"
import type { ManagedSession } from "./worker-entry.model"
import type { Browser, Page } from "playwright-core"
import { FifoPermitPool } from "../util/queue"

const DEFAULT_VIEWPORT = { width: 1280, height: 800 }
const calls = new BrowserWorkerCalls()
const sessionsById = new Map<string, ManagedSession>()
const ownerSessions = new Map<string, Set<string>>()
type BrowserSlot = { browser?: Browser; launch?: Promise<Browser> }
const isolatedBrowsers: Record<"headless" | "headed", BrowserSlot> = { headless: {}, headed: {} }
const pageOperations = new WeakMap<Page, FifoPermitPool>()

export { sessionsById, pageOperations, ownerSessions, calls, isolatedBrowsers, DEFAULT_VIEWPORT }
