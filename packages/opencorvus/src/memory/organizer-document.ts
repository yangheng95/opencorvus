import { Token } from "@/util/token"
import { replaceExact } from "@/util/replace-exact"
import type { ModelMessage } from "ai"
import z from "zod"
import type { ConsolidatedRolloutRef } from "./project/contracts"
import type { RolloutConsolidationDiff } from "./project-memory"
import type { SessionRolloutMemory } from "./rollout-summary"
import { sanitizeMemoryText } from "./sanitize-text"
import { decodeUtf8Prefix } from "@/util/utf8"

const Coverage = z.strictObject({
  baseRevision: z.number().int().nonnegative(),
  coveredOccurrenceIDs: z.array(z.string().min(1)),
})
const Candidate = z.discriminatedUnion("disposition", [
  Coverage.extend({ disposition: z.literal("organized"), markdown: z.string() }),
  Coverage.extend({
    disposition: z.literal("edited"),
    edits: z.array(z.strictObject({ oldString: z.string().regex(/\S/), newString: z.string() })).min(1),
  }),
  Coverage.extend({ disposition: z.literal("unchanged") }),
])

export function candidateMarkdown(
  candidate: z.infer<typeof Candidate>,
  current: string,
  allowEmptyMarkdown: boolean,
): string | null {
  if (candidate.disposition === "organized") {
    const cleaned = sanitizeMemoryText(candidate.markdown).trim()
    if (!cleaned && !allowEmptyMarkdown) {
      throw new Error("Project MEMORY.MD organized markdown must not be blank")
    }
    return cleaned
  }
  if (candidate.disposition === "unchanged") return null
  if (!current.trim()) throw new Error("Project MEMORY.MD requires an initial document")
  let draft = current
  for (const edit of candidate.edits) draft = replaceExact(draft, edit.oldString, edit.newString)
  const cleaned = sanitizeMemoryText(draft).trim()
  if (!cleaned && !allowEmptyMarkdown) {
    throw new Error("Project MEMORY.MD edited markdown must not be blank")
  }
  return cleaned
}

export function evidenceWeight(value: string) {
  return Token.weightCounts(Token.countScripts(value))
}

function formatUtcDate(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10)
}

export function toConsolidatedRolloutRefs(
  items: readonly SessionRolloutMemory.ConsolidationSnapshotItem[],
): ConsolidatedRolloutRef[] {
  return items.map((item) => ({
    sessionID: item.sessionID,
    slug: item.slug,
    title: item.title,
    sourceUpdatedAt: item.sourceUpdatedAt,
    digest: item.digest,
  }))
}

const RANKED_POINTER_COUNT = 6

function formatDetailedRolloutBlock(
  item: SessionRolloutMemory.ConsolidationSnapshotItem,
  maxSummaryBytes: number,
): string {
  const truncatedSummary =
    Buffer.byteLength(item.rolloutSummary, "utf8") <= maxSummaryBytes
      ? item.rolloutSummary
      : `${decodeUtf8Prefix(Buffer.from(item.rolloutSummary, "utf8"), maxSummaryBytes).trimEnd()}\n[... summary truncated ...]`
  const otherPointers = item.pointers.slice(RANKED_POINTER_COUNT)
  const lines = [
    `### rollout:${item.sessionID}`,
    ...(otherPointers.length ? [`- Additional pointers: ${otherPointers.join(", ")}`] : []),
    ...(item.keywords.length > 0 ? [`- Keywords: ${item.keywords.join(", ")}`] : []),
    `- Summary:\n${truncatedSummary}`,
  ]
  return lines.join("\n")
}

export function formatRolloutConsolidationSection(input: {
  activeRollouts: readonly SessionRolloutMemory.ConsolidationSnapshotItem[]
  rolloutDiff: RolloutConsolidationDiff
  tokenBudget: number
}): string {
  const parts: string[] = [
    "SESSION ROLLOUT DIFF & ACTIVE INDEX",
    "Use these verified post-turn session rollout summaries to keep MEMORY.MD accurate as a progressive-disclosure router.",
    'Include `rollout:<sessionID>` pointers in `## What\'s in Memory` (grouped by `### YYYY-MM-DD`) and in active handoff notes so future sessions can inspect full details via `memory(action="rollout_read", sessionId="<sessionID>")`.',
  ]

  if (input.rolloutDiff.removed.length > 0) {
    parts.push("\nREMOVED SESSION ROLLOUTS (SURGICAL FORGETTING):")
    parts.push(
      "Delete `rollout:<sessionID>` index entries and claims supported ONLY by these removed rollouts while preserving facts backed by remaining active rollouts or user commitments:",
    )
    for (const removed of input.rolloutDiff.removed) {
      parts.push(`- rollout:${removed.sessionID} (${removed.slug}) — "${removed.title}"`)
    }
  }

  parts.push(
    `\nACTIVE SESSION ROLLOUT RANKING (${input.activeRollouts.length} active, ranked by usage_count & recency):`,
  )
  if (input.activeRollouts.length === 0) {
    parts.push("(none)")
  } else {
    for (const item of input.activeRollouts) {
      const refs = item.pointers.length > 0 ? ` | refs: ${item.pointers.slice(0, RANKED_POINTER_COUNT).join(", ")}` : ""
      parts.push(
        `- [${formatUtcDate(item.sourceUpdatedAt)}] rollout:${item.sessionID} (${item.slug}) | outcome=${item.outcome} | uses=${item.usageCount} | ${item.title} — ${item.handoffSummary}${refs}`,
      )
    }
  }

  let currentText = parts.join("\n")
  let remainingBudget = Math.max(0, input.tokenBudget - evidenceWeight(currentText))

  const changedItems: Array<{ kind: "ADDED" | "UPDATED"; item: SessionRolloutMemory.ConsolidationSnapshotItem }> = [
    ...input.rolloutDiff.added.map((item) => ({ kind: "ADDED" as const, item })),
    ...input.rolloutDiff.updated.map((item) => ({ kind: "UPDATED" as const, item })),
  ]

  if (changedItems.length > 0 && remainingBudget > 250) {
    let header = "\n\nCHANGED SESSION ROLLOUT DETAILS:"
    const perItemBytes = Math.max(800, Math.min(6_000, Math.floor((remainingBudget * 3) / changedItems.length)))
    for (const { kind, item } of changedItems) {
      const block = `${header}\n\n[${kind}]\n${formatDetailedRolloutBlock(item, perItemBytes)}`
      const weight = evidenceWeight(block)
      if (weight > remainingBudget) continue
      currentText += block
      remainingBudget -= weight
      header = ""
    }
  }

  return currentText
}

export function organizerMessages(input: {
  baseRevision: number
  document: string
  documentTokens: number
  documentTokenLimit: number
  capacityExceeded: boolean
  occurrenceIDs: string[]
  evidence: string
  rolloutSection?: string
}): ModelMessage[] {
  const document = [
    "Return one JSON object with baseRevision, coveredOccurrenceIDs and disposition.",
    `Current document uses ${input.documentTokens} of ${input.documentTokenLimit} estimated tokens.`,
    'For "edited" add edits, an ordered array of {"oldString":string,"newString":string}. Each oldString must be nonblank and match exactly once at that step. Repeat the anchor for insertion. Use an empty newString for deletion.',
    'For "organized" add markdown with the complete document. Create it only for reusable Project information.',
    'For "unchanged" return only the three required fields. An empty document can stay empty. Keep the document within the limit.',
    "\nCURRENT PROJECT MEMORY.MD\n",
    input.document || "(empty)",
  ].join("\n")
  const batch = [
    "INPUT COVERAGE\n",
    ...(input.capacityExceeded
      ? [
          "A previous candidate for this revision exceeded the document limit. The current document and pending inputs were preserved. Consolidate the whole document to make room for future updates.",
        ]
      : []),
    `baseRevision must be ${input.baseRevision}.`,
    `coveredOccurrenceIDs must be exactly ${JSON.stringify(input.occurrenceIDs)}.`,
    "\nORDERED USER INPUTS AT CAPTURE\n",
    input.evidence,
  ].join("\n")
  const messages: ModelMessage[] = [
    { role: "user", content: document },
    { role: "user", content: batch },
  ]
  if (input.rolloutSection) {
    messages.push({ role: "user", content: input.rolloutSection })
  }
  return messages
}

export function parseCandidate(text: string) {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim()
  const raw = cleaned.startsWith("```") ? cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "") : cleaned
  return Candidate.parse(JSON.parse(raw))
}
