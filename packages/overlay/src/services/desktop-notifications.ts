import { captureApiAuthority, isApiAuthorityCurrent } from "./api-state"
import { t } from "../utils/i18n"
import { mailboxPresentation } from "../utils/mailbox-presentation"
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
type NotificationDelivery = "delivered" | "deferred" | "disabled"

async function sendHostNotification(item: MailboxItem): Promise<NotificationDelivery> {
  if (!settingsStore.desktopNotifications) return "disabled"
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["notification.send"]) return "deferred"
  try {
    const message = mailboxPresentation(item)
    const accepted = await transport.native({
      kind: "notification.send",
      title: message.kind === "system" && message.sourceKey ? t(message.sourceKey) : item.subject,
      body: message.kind === "system" && message.summary ? t(message.summary.key, message.summary.vars) : message.body,
      ...(transport.capabilities.ui.notificationReplacementTag ? { tag: `oc:agent-mailbox:${item.id}` } : {}),
    })
    return accepted === true ? "delivered" : "deferred"
  } catch (error) {
    reportDesktopNotificationFailure(t("settings.notification_send_failed"), error)
    throw error
  }
}

export function readDesktopNotificationPermission(): Promise<HostPermission> {
  return readHostPermission()
}

function requestNotificationPermission(): Promise<HostPermission> {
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

function isMailboxNotification(item: MailboxItem): boolean {
  return item.archivedAt === undefined && item.readAt === undefined
}

interface MailboxNotificationProjectionDependencies {
  sendNotification: (item: MailboxItem) => Promise<NotificationDelivery>
  canSendNotification: () => Promise<"ready" | "disabled" | "deferred">
}

export class MailboxNotificationProjector {
  // Mailbox pages are newest first by (createdAt, id). Commit only a
  // contiguous prefix in ascending order so a deferred delivery is retryable.
  private watermark: Pick<MailboxItem, "createdAt" | "id"> | undefined
  private initialized = false

  needsPage(cursor: NonNullable<MailboxPage["nextCursor"]>) {
    return this.initialized && this.afterWatermark(cursor)
  }

  private afterWatermark(item: Pick<MailboxItem, "createdAt" | "id">) {
    return (
      !this.watermark ||
      item.createdAt > this.watermark.createdAt ||
      (item.createdAt === this.watermark.createdAt && item.id > this.watermark.id)
    )
  }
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
    const delta = items
      .filter((item) => this.afterWatermark(item))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1))
    for (const item of delta) {
      if (!ownsProjection()) return
      if (!this.afterWatermark(item)) continue
      if (this.initialized && isMailboxNotification(item)) {
        const availability = await this.dependencies.canSendNotification()
        if (availability === "deferred" || !ownsProjection()) return
        if (availability === "ready") {
          const delivery = await this.dependencies.sendNotification(item)
          if (delivery === "deferred" || !ownsProjection()) return
        }
      }
      this.watermark = { createdAt: item.createdAt, id: item.id }
    }
    this.initialized = true
  }
}

async function canSendDesktopNotification(): Promise<"ready" | "disabled" | "deferred"> {
  if (!settingsStore.desktopNotifications) return "disabled"
  const transport = getHostTransport()
  if (!transport.capabilities.nativeCommands["notification.send"]) return "deferred"
  if (!transport.capabilities.ui.desktopNotificationsRequirePermission) return "ready"
  const permission = await ensureDesktopNotificationPermission()
  if (!settingsStore.desktopNotifications) return "disabled"
  return permission === "granted" ? "ready" : "deferred"
}

function createDesktopMailboxNotificationProjector(): MailboxNotificationProjector {
  return new MailboxNotificationProjector({
    sendNotification: sendHostNotification,
    canSendNotification: canSendDesktopNotification,
  })
}

let connection: { revision: number; projector: MailboxNotificationProjector } | undefined

async function loadMailboxDelta(
  projector: MailboxNotificationProjector,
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
  while (cursor && projector.needsPage(cursor)) {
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
  const authority = captureApiAuthority()
  if (connection?.revision !== authority.revision) {
    connection = { revision: authority.revision, projector: createDesktopMailboxNotificationProjector() }
  }
  const { projector } = connection
  const owns = () => !input.signal.aborted && isApiAuthorityCurrent(authority)
  try {
    const items = await loadMailboxDelta(projector, input.page, input.view, input.signal)
    await projector.project(items, owns)
  } catch (error) {
    if (owns()) reportDesktopNotificationFailure(t("settings.notification_mailbox_failed"), error)
  }
}
