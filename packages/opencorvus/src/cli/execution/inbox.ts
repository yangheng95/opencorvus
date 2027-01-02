import type { OpenCorvusClient, SessionInboxView, SessionInboxEntry } from "@opencorvus-ai/sdk"
import { randomUUID } from "node:crypto"
import { t } from "../interactive/i18n"
import { runRequest } from "../cmd/run-client"

type Inbox = OpenCorvusClient["session"]["inbox"]
export function enqueue(sdk: OpenCorvusClient, input: Parameters<Inbox["enqueue"]>[0], signal?: AbortSignal) {
  return runRequest(
    "session.inbox.enqueue",
    sdk.session.inbox.enqueue({ ...input, requestID: input.requestID ?? randomUUID() }, { signal }),
  )
}

export function inboxSequence() {
  let tail = Promise.resolve()
  return function sequence<T>(action: () => Promise<T>) {
    const result = tail.then(action)
    tail = result.then(
      () => {},
      () => {},
    )
    return result
  }
}

export function laneName(lane: SessionInboxEntry["lane"]) {
  return t(lane === "next_step" ? "steerLane" : "nextLane")
}

export function inboxLines(view: SessionInboxView, compact = false) {
  const all = [...view.nextStep, ...view.nextTurn]
  const lines = (compact ? all.slice(0, 3) : all).map((item, i) =>
    [
      i === 0 && view.parked && t("parked"),
      i + 1 + " [" + laneName(item.lane) + "]",
      !compact && item.id,
      (!compact || item.attachmentCount) && t("attachments", { count: item.attachmentCount }),
      item.textPreview.replace(/\s+/g, " "),
    ]
      .filter(Boolean)
      .join(" · "),
  )
  return lines.length ? lines : [view.parked ? t("parked") : t("empty")]
}

export async function manageInbox(sdk: OpenCorvusClient, view: SessionInboxView, args: string, signal: AbortSignal) {
  const { sessionID } = view
  const api = sdk.session.inbox
  const options = { signal }
  const command = args.trim()
  if (!command || command === "list") {
    const latest = await runRequest("session.inbox.get", api.get({ sessionID }, options))
    return { view: latest, message: inboxLines(latest).join("\n") }
  }
  if (command === "clear") {
    const result = await runRequest("session.inbox.clear", api.clear({ sessionID, expectedRevision: view.revision }, options))
    return { view: result.view, message: t("cleared", { count: result.removedCount }) }
  }
  if (command === "resume") {
    const result = await runRequest("session.inbox.resume", api.resume({ sessionID }, options))
    return { view: result.view, message: t(result.resumed ? "resumed" : "noResume") }
  }
  const match = /^(remove|promote|send|edit|move)\s+(\S+)(?:\s+([\s\S]+))?$/.exec(command)
  if (!match) throw new Error(t("queueUsage"))
  const [, action, key, value] = match
  const entries = [...view.nextStep, ...view.nextTurn]
  const item = /^\d+$/.test(key!) ? entries[Number(key) - 1] : entries.find((entry) => entry.id === key)
  if (!item) throw new Error(t("unknown", { id: key! }))
  const input = { sessionID, itemID: item.id }
  function update(body: Parameters<Inbox["update"]>[0]["body"]) {
    return runRequest("session.inbox.update", api.update({ ...input, body }, options))
  }
  let result
  if (action === "edit" && value) {
    const expectedText = item.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n")
    result = await update({ kind: "edit", text: value, expectedText })
  } else if (action === "move" && (value === "up" || value === "down")) {
    const lane = view.parked ? entries : view.nextTurn
    const from = lane.indexOf(item)
    const toIndex = from + (value === "up" ? -1 : 1)
    const neighbor = lane[toIndex]
    if (from < 0 || !neighbor) throw new Error(t("badMove"))
    result = await update({ kind: "move", toIndex, expectedNeighborID: neighbor.id })
  } else if (!value && action === "remove") {
    result = await runRequest("session.inbox.remove", api.remove(input, options))
  } else if (!value && (action === "send" || action === "promote")) {
    result = await update({ kind: action === "send" ? "send_now" : "steer" })
  } else throw new Error(t("queueUsage"))
  return { view: result.view, message: t("inboxUpdated", { id: item.id, revision: result.view.revision }) }
}
