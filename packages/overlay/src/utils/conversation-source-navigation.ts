import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import type { ConversationCardScrollRequest } from "../services/conversation-scroll"

/** Expand any folded turn-process wrapper that contains the requested message or source. */
function expandFoldedTurnProcessIfNeeded(
  container: HTMLElement,
  request: Pick<ConversationCardScrollRequest, "messageID" | "sourceIdentity">,
): void {
  const wrappers = container.querySelectorAll<HTMLElement>("[data-turn-process-key]")
  for (const wrapper of wrappers) {
    const key = wrapper.dataset.turnProcessKey
    if (!key || cardExpanded(key, false)) continue
    if (request.sourceIdentity && wrapper.dataset.turnProcessSourceIdentities) {
      const identities = JSON.parse(wrapper.dataset.turnProcessSourceIdentities) as string[]
      if (identities.includes(request.sourceIdentity)) {
        setCardExpanded(key, true)
        continue
      }
    }
    if (request.messageID && wrapper.dataset.turnProcessMessageIds) {
      const ids = JSON.parse(wrapper.dataset.turnProcessMessageIds) as string[]
      if (ids.includes(request.messageID)) {
        setCardExpanded(key, true)
      }
    }
  }
}

/** Check whether a resolved navigation target is mounted and intersects the unobscured transcript. */
export function isConversationNavigationTargetReady(
  scroll: HTMLElement,
  element: HTMLElement | null,
  request: Pick<ConversationCardScrollRequest, "artifactID">,
): boolean {
  if (!element?.isConnected || !scroll.isConnected) return false
  if (request.artifactID) {
    const escaped = CSS.escape(request.artifactID)
    const mounted =
      element.matches(`[data-artifact-id="${escaped}"]`) ||
      Boolean(element.querySelector(`[data-artifact-id="${escaped}"]`))
    if (!mounted) return false
  }
  const viewport = scroll.getBoundingClientRect()
  const rect = element.getBoundingClientRect()
  if (viewport.height <= 0 || rect.height <= 0) return false
  const style = getComputedStyle(scroll)
  const padTop = Number.parseFloat(style.scrollPaddingTop) || 0
  const padBottom = Number.parseFloat(style.scrollPaddingBottom) || 0
  const visibleTop = viewport.top + padTop
  const visibleBottom = Math.max(visibleTop + 1, viewport.bottom - padBottom)
  return rect.bottom > visibleTop && rect.top < visibleBottom
}

/** Resolve original identities within the mounted card, including aggregated runs. */
export function conversationNavigationTarget(
  container: HTMLElement,
  request: Pick<ConversationCardScrollRequest, "messageID" | "filePartID" | "artifactID" | "sourceIdentity" | "payloadIdentity">,
): (() => HTMLElement | null) | null {
  if (!container.isConnected) return null
  expandFoldedTurnProcessIfNeeded(container, request)
  if (request.filePartID) {
    const id = CSS.escape(request.filePartID)
    return () => container.isConnected ? container.querySelector<HTMLElement>(`[data-file-part-id="${id}"]`) : null
  }
  if (request.artifactID) {
    const artifactID = request.artifactID
    const escaped = CSS.escape(artifactID)
    return () => {
      if (!container.isConnected) return null
      // A lazy renderer can mount after the surrounding message. Prefer the
      // mounted artifact frame, and fall back to its persistent viewport
      // anchor so off-screen jumps can scroll into view and trigger mounting.
      expandFoldedTurnProcessIfNeeded(container, request)
      return (
        container.querySelector<HTMLElement>(`[data-artifact-id="${escaped}"]`) ??
        container.querySelector<HTMLElement>(`[data-artifact-anchor="${escaped}"]`)
      )
    }
  }
  if (request.payloadIdentity) {
    const identity = request.payloadIdentity
    return () => container.isConnected && request.messageID
      ? container.querySelector<HTMLElement>(`[data-tool-payload-identity="${CSS.escape(identity)}"][data-tool-message-id="${CSS.escape(request.messageID)}"]`)
      : null
  }
  if (request.sourceIdentity) {
    const identity = request.sourceIdentity
    for (const group of container.querySelectorAll<HTMLElement>("[data-source-group-key][data-source-identities]")) {
      const identities: string[] = JSON.parse(group.dataset.sourceIdentities!)
      if (!identities.includes(identity)) continue
      if (identities.length > 1) setCardExpanded(group.dataset.sourceGroupKey!, true)
      return () => container.isConnected && group.isConnected
        ? group.querySelector<HTMLElement>(`[data-source-identity="${CSS.escape(identity)}"]`)
        : null
    }
    return () => {
      if (!container.isConnected) return null
      // Opening the outer turn can mount a still-folded execution containing
      // a second read. Reveal the original event before resolving its identity.
      expandFoldedTurnProcessIfNeeded(container, request)
      for (const group of container.querySelectorAll<HTMLElement>("[data-source-group-key][data-source-identities]")) {
        const identities: string[] = JSON.parse(group.dataset.sourceIdentities!)
        if (!identities.includes(identity)) continue
        if (identities.length > 1) setCardExpanded(group.dataset.sourceGroupKey!, true)
        return group.querySelector<HTMLElement>(`[data-source-identity="${CSS.escape(identity)}"]`)
      }
      return null
    }
  }
  return () => {
    if (!container.isConnected) return null
    if (!request.messageID) return container
    return Array.from(container.querySelectorAll<HTMLElement>("[data-message-ids]"))
      .find((group) => (JSON.parse(group.dataset.messageIds!) as string[]).includes(request.messageID!)) ?? null
  }
}
