import type { Accessor, JSX } from "solid-js"

import { cardTreeStore, type CardNode } from "../store/card-tree"
import { boardStore, cancelledTaskExecutionEndedAt } from "../store/board"

export function storeCardNode(id: string, ownerID?: string): CardNode {
  const node = cardTreeStore.cards[id]
  if (!node) {
    const owner = ownerID ? ` referenced by ${ownerID}` : ""
    throw new Error(`card-tree: missing rendered card ${id}${owner}`)
  }
  if (
    node.sessionID &&
    node.role !== "user" &&
    (node.status === "running" || node.status === "pending" || node.status === "unobserved")
  ) {
    const endedAt = cancelledTaskExecutionEndedAt(boardStore.selectedSource, node.time)
    if (endedAt !== undefined) return { ...node, status: "skipped", timeCompleted: endedAt, terminalReason: "aborted" }
  }
  return node
}

export function StoreCardNode(props: { id: string; ownerID?: string; children: (node: Accessor<CardNode>) => JSX.Element }) {
  return props.children(() => storeCardNode(props.id, props.ownerID))
}
