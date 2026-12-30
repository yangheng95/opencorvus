import type { CardPart } from "../utils/message-part"
import { filterVisibleCardParts } from "../utils/message-origin"
import { toolNameKey, toolHitText, isAgentDispatchTool } from "../utils/tool"
import { activityHitTime, extractTodoList } from "../utils/card-activity"
import { collectScreenshotBrowserItemsFromCard, type ScreenshotBrowserItem } from "../utils/screenshot-browser"
import type { ActivityCounts, CardNode, LatestActivityHit, TodoActivityHit } from "./card-tree"

// ── Own-level computation (mirrors utils/card-tree.ts policy) ──
//
// These functions own the "what counts as an activity / preview hit / todo
// hit" policy for a SINGLE node's own parts + toolPart. The recursive path
// in `utils/card-tree.ts` serves transient cards; both must stay
// byte-equivalent and share the same tool activity formatter.

function isSkillTool(key: string): boolean {
  return key === "skill" || /skill/.test(key)
}

function bumpForPart(part: CardPart, counts: ActivityCounts): void {
  if (!part) return
  if (part.type === "text" || part.type === "reasoning") {
    if (String(part.text || "").trim()) counts.messages += 1
    return
  }
  if (part.type !== "tool") return
  const key = toolNameKey(part.tool || "")
  if (!key) return
  if (isAgentDispatchTool(String(part.tool || ""))) {
    counts.agents += 1
    return
  }
  if (isSkillTool(key)) {
    counts.skills += 1
    return
  }
  counts.tools += 1
}

function partText(part: CardPart): string {
  if (!part) return ""
  if (part.type === "text") {
    return String(part.text || "").trim()
  }
  return ""
}

/** Newer hit wins by (time, index). Tied null + non-null returns non-null. */
export function pickLater<T extends { time: number; index: number }>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a) return b
  if (!b) return a
  if (b.time > a.time || (b.time === a.time && b.index > a.index)) return b
  return a
}

// An empty list is a clearing snapshot. Compare the part clock, since a
// parent card can receive an update after one of its children was created.
export function cardTodoHit(part: CardPart, index: number): TodoActivityHit | undefined {
  const todos = extractTodoList(part)
  return todos === null ? undefined : { time: activityHitTime(part, "card checklist"), index, todos }
}

export function latestCardTodo(a: TodoActivityHit | undefined, b: TodoActivityHit | undefined) {
  // On an exact tie the later snapshot in traversal order wins.
  return pickLater(b, a)
}

/** Compute a single card's OWN-LEVEL contributions (parts + toolPart only,
 *  no recursion). Returns a tuple ready to be combined with cached child
 *  aggregates. */
export function ownLevelStats(card: CardNode): {
  counts: ActivityCounts
  latestHit: LatestActivityHit | undefined
  todoHit: TodoActivityHit | undefined
  screenshotItems: ScreenshotBrowserItem[]
} {
  const counts: ActivityCounts = { messages: 0, tools: 0, agents: 0, skills: 0 }
  let latestHit: LatestActivityHit | undefined
  let todoHit: TodoActivityHit | undefined

  if (card.kind === "tool" && card.toolPart) {
    bumpForPart(card.toolPart, counts)
    const t = toolHitText(card.toolPart)
    if (t) {
      latestHit = pickLater(latestHit, {
        time: activityHitTime(card.toolPart, `card-tree stats tool card ${card.id}`),
        index: 0,
        text: t,
      })
    }
    todoHit = cardTodoHit(card.toolPart, 0)
  }
  const parts = filterVisibleCardParts(card.parts, card.collapsedContexts)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    bumpForPart(part, counts)
    const text = partText(part)
    if (text) {
      latestHit = pickLater(latestHit, {
        time: activityHitTime(part, `card-tree stats part ${card.id}/${i}`),
        index: i,
        text,
      })
    } else {
      const tt = toolHitText(part)
      if (tt) {
        latestHit = pickLater(latestHit, {
          time: activityHitTime(part, `card-tree stats tool part ${card.id}/${i}`),
          index: i,
          text: tt,
        })
      }
    }
    todoHit = latestCardTodo(todoHit, cardTodoHit(part, i))
  }
  return { counts, latestHit, todoHit, screenshotItems: collectScreenshotBrowserItemsFromCard(card) }
}

export function equalCounts(a: ActivityCounts | undefined, b: ActivityCounts): boolean {
  return (
    a !== undefined &&
    a.messages === b.messages &&
    a.tools === b.tools &&
    a.agents === b.agents &&
    a.skills === b.skills
  )
}

export function equalLatestHit(a: LatestActivityHit | undefined, b: LatestActivityHit | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.time === b.time && a.index === b.index && a.text === b.text
}

export function equalTodoHit(a: TodoActivityHit | undefined, b: TodoActivityHit | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.time !== b.time || a.index !== b.index) return false
  // extractTodoList normalizes into a fresh array on every read.
  return a.todos.length === b.todos.length && a.todos.every((todo, index) => {
    const other = b.todos[index]
    return todo.content === other.content && todo.status === other.status &&
      todo.priority === other.priority && todo.activeForm === other.activeForm
  })
}

export function equalScreenshotItem(a: ScreenshotBrowserItem | undefined, b: ScreenshotBrowserItem | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.id === b.id &&
    a.role === b.role &&
    a.ownerKey === b.ownerKey &&
    a.ownerID === b.ownerID &&
    a.ownerRole === b.ownerRole &&
    a.ownerSessionID === b.ownerSessionID &&
    a.ownerMessageID === b.ownerMessageID &&
    a.ownerTime === b.ownerTime &&
    a.ownerLabel === b.ownerLabel &&
    a.src === b.src &&
    a.thumbnailSrc === b.thumbnailSrc &&
    a.alt === b.alt &&
    a.title === b.title &&
    a.detail === b.detail &&
    a.time === b.time &&
    a.messageID === b.messageID &&
    a.partID === b.partID &&
    a.source === b.source
  )
}

export function equalScreenshotItems(
  a: readonly ScreenshotBrowserItem[] | undefined,
  b: readonly ScreenshotBrowserItem[],
): boolean {
  if (a === b) return true
  if (!a || a.length !== b.length) return false
  for (let index = 0; index < b.length; index += 1) {
    if (!equalScreenshotItem(a[index], b[index])) return false
  }
  return true
}
