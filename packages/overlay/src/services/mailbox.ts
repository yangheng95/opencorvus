import { createSignal } from "solid-js"
import { apiJson, type ApiAuthority } from "./api"
import type { MailboxListResponse, MailboxDeleteResponse } from "@opencorvus-ai/sdk"
import { subscribeMailboxChanges } from "./sse"

export type MailboxView = "active" | "archived"
export type MailboxAction = "read" | "archive" | "restore"

export type MailboxPage = MailboxListResponse
export type MailboxItem = MailboxPage["items"][number]
export type MailboxCursor = NonNullable<MailboxPage["nextCursor"]>

const [mailboxUnreadCountSignal, setMailboxUnreadCountSignal] = createSignal(0)

export function mailboxUnreadCount(): number {
  return mailboxUnreadCountSignal()
}

export function setMailboxUnreadCount(count: number): void {
  setMailboxUnreadCountSignal(Number.isFinite(count) && count > 0 ? Math.floor(count) : 0)
}

export function mailboxToggleAccessibleLabel(
  baseLabel: string,
  unreadCount: number,
  unreadText: string,
): string {
  return unreadCount > 0 ? `${baseLabel} (${unreadText})` : baseLabel
}

export interface MailboxReadAllResult {
  changedCount: number
}

export interface MailboxDeleteResult {
  changedCount: number
}

export async function loadMailbox(input: {
  view: MailboxView
  limit?: number
  search?: string
  cursor?: MailboxCursor | null
  signal?: AbortSignal
  authority?: ApiAuthority
}): Promise<MailboxPage> {
  const params = new URLSearchParams({ view: input.view })
  if (typeof input.limit === "number") params.set("limit", String(input.limit))
  if (input.search?.trim()) params.set("search", input.search.trim())
  if (input.cursor) {
    params.set("cursorCreatedAt", String(input.cursor.createdAt))
    params.set("cursorID", input.cursor.id)
  }
  return apiJson<MailboxPage>(`mailbox?${params.toString()}`, { authority: input.authority, signal: input.signal })
}

export async function acknowledgeMailboxItem(
  messageID: string,
  action: MailboxAction,
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<void> {
  await apiJson(`mailbox/${encodeURIComponent(messageID)}`, {
    authority,
    signal,
    method: "PATCH",
    body: JSON.stringify({ action }),
    headers: { "Content-Type": "application/json" },
  })
}

export async function markAllMailboxItemsRead(
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<MailboxReadAllResult> {
  return apiJson<MailboxReadAllResult>("mailbox/read-all", { authority, signal, method: "PATCH" })
}

export async function deleteMailboxItem(
  messageID: string,
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<MailboxDeleteResponse> {
  return apiJson<MailboxDeleteResponse>(`mailbox/${encodeURIComponent(messageID)}`, { authority, signal, method: "DELETE" })
}

export async function deleteMailboxItems(
  messageIDs: readonly string[],
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<MailboxDeleteResult> {
  return apiJson<MailboxDeleteResult>("mailbox", {
    authority,
    signal,
    method: "DELETE",
    body: JSON.stringify({ messageIDs }),
    headers: { "Content-Type": "application/json" },
  })
}

export function subscribeMailboxChangeNotifications(input: {
  onRefresh: () => void
  onError: (error: unknown) => void
}): () => void {
  return subscribeMailboxChanges(() => {
    try {
      input.onRefresh()
    } catch (error) {
      input.onError(error)
    }
  })
}
