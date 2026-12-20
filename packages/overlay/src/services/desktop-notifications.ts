import { t } from "../utils/i18n"
import type { HostPermission } from "@opencorvus-ai/transport-protocol"
import { settingsStore } from "../store/settings"
import { formatErrorDetails } from "../utils/error-details"
import { reportWarning } from "./diagnostics"
import { getHostTransport } from "./host-transport-runtime"
import { loadMailbox, type MailboxItem, type MailboxPage, type MailboxView } from "./mailbox"

const MAILBOX_NOTIFICATION_PAGE_SIZE = 100

export type DesktopNotificationIssue =
  | { kind: "save"; error: unknown }
  | { kind: "permission-error"; error: unknown }
  | { kind: "permission"; permission: Exclude<HostPermission, "granted"> }

let permissionRequestPending: Promise<HostPermission> | undefined

function reportDesktopNotificationFailure(title: string, error: unknown): void {
  reportWarning({
    id: "system:desktop-notification",
    title,
    message: title,
    details: formatErrorDetails(error),
  })
}

async function readHostPermission(): Promise<HostPermission> {
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["notification.permission"]) return "unsupported"
  try {
    return await transport.native({ kind: "notification.permission" })
  } catch (error) {
    reportDesktopNotificationFailure(t("settings.notification_check_failed"), error)
    throw error
  }
}

async function requestHostPermission(): Promise<HostPermission> {
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["notification.requestPermission"]) return "unsupported"
  try {
    return await transport.native({ kind: "notification.requestPermission" })
  } catch (error) {
    reportDesktopNotificationFailure(t("settings.notification_request_failed"), error)
    throw error
  }
}

type ProjectionOwnership = () => boolean
type NotificationDelivery = "delivered" | "deferred"

async function sendHostNotification(item: MailboxItem): Promise<NotificationDelivery> {
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["notification.send"]) return "deferred"
  if (!settingsStore.desktopNotifications) return "deferred"
  try {
    const accepted = await transport.native({
      kind: "notification.send",
      title: item.subject,
      body: item.body,
      ...(transport.capabilities.ui.notificationReplacementTag ? { tag: `oc:agent-mailbox:${item.id}` } : {}),
    })
    return accepted === true ? "delivered" : "deferred"
  } catch (error) {
    reportDesktopNotificationFailure(t("settings.notification_send_failed"), error)
    throw error
  }
}

export function requestNotificationPermission(): Promise<HostPermission> {
  if (permissionRequestPending) return permissionRequestPending
  const request = requestHostPermission().finally(() => {
    if (permissionRequestPending === request) permissionRequestPending = undefined
  })
  permissionRequestPending = request
  return request
}

export async function ensureDesktopNotificationPermission(): Promise<HostPermission> {
  if (!settingsStore.desktopNotifications) return "denied"
  const state = await readHostPermission()
  if (!settingsStore.desktopNotifications) return "denied"
  if (state === "granted" || state === "denied" || state === "unsupported") return state
  const requested = await requestNotificationPermission()
  return settingsStore.desktopNotifications ? requested : "denied"
}

export function isMailboxNotification(item: MailboxItem): boolean {
  return item.archivedAt === undefined && item.readAt === undefined
}

interface MailboxNotificationProjectionDependencies {
  sendNotification: (item: MailboxItem) => Promise<NotificationDelivery>
  canSendNotification: () => Promise<boolean>
}

export class MailboxNotificationProjector {
  private seen: Set<string> | undefined
  private projectionTail = Promise.resolve()

  constructor(private readonly dependencies: MailboxNotificationProjectionDependencies) {}

  async project(items: MailboxItem[], ownsProjection: ProjectionOwnership): Promise<void> {
    await this.runSerialized(() => this.projectOwned(items, ownsProjection))
  }

  private async runSerialized(effect: () => Promise<void>): Promise<void> {
    const previous = this.projectionTail
    let release!: () => void
    this.projectionTail = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      await effect()
    } finally {
      release()
    }
  }

  private async projectOwned(items: MailboxItem[], ownsProjection: ProjectionOwnership): Promise<void> {
    if (!ownsProjection()) return
    const current = items.filter(isMailboxNotification)

    const currentIDs = new Set(current.map((item) => item.id))
    const seen = this.seen
    if (!seen) {
      this.seen = currentIDs
      return
    }

    const added = current.filter((item) => !seen.has(item.id))
    if (!ownsProjection()) return
    if (added.length === 0) return
    for (const item of added) {
      if (!ownsProjection()) return
      const canSend = await this.dependencies.canSendNotification()
      if (!ownsProjection() || !canSend) return
      const delivery = await this.dependencies.sendNotification(item)
      if (delivery === "deferred") return
      const delivered = new Set(this.seen ?? seen)
      delivered.add(item.id)
      this.seen = delivered
    }
  }
}

async function canSendDesktopNotification(): Promise<boolean> {
  if (!settingsStore.desktopNotifications) return false
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["notification.send"]) return false
  if (!transport.capabilities.ui.desktopNotificationsRequirePermission) return true
  const permission = await ensureDesktopNotificationPermission()
  return settingsStore.desktopNotifications && permission === "granted"
}

export function createDesktopMailboxNotificationProjector(): MailboxNotificationProjector {
  return new MailboxNotificationProjector({
    sendNotification: sendHostNotification,
    canSendNotification: canSendDesktopNotification,
  })
}

const projector = createDesktopMailboxNotificationProjector()

async function loadAllActiveMailboxItems(
  initialPage: MailboxPage | undefined,
  initialView: MailboxView,
  signal: AbortSignal,
): Promise<MailboxItem[]> {
  let page = initialView === "active" ? initialPage : undefined
  if (!page) {
    page = await loadMailbox({ view: "active", limit: MAILBOX_NOTIFICATION_PAGE_SIZE, signal })
  }
  const items = [...page.items]
  let cursor = page.nextCursor
  while (cursor) {
    page = await loadMailbox({
      view: "active",
      limit: MAILBOX_NOTIFICATION_PAGE_SIZE,
      cursor,
      signal,
    })
    items.push(...page.items)
    cursor = page.nextCursor
  }
  return items
}

export async function projectMailboxNotifications(input: {
  view: MailboxView
  page?: MailboxPage
  signal: AbortSignal
}): Promise<void> {
  try {
    const items = await loadAllActiveMailboxItems(input.page, input.view, input.signal)
    if (input.signal.aborted) return
    await projector.project(items, () => !input.signal.aborted)
  } catch (error) {
    if (!input.signal.aborted) reportDesktopNotificationFailure(t("settings.notification_mailbox_failed"), error)
  }
}
