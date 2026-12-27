import { z } from "zod"

// ── Visible composer mention directives ──

export const VisibleMentionKind = z.enum(["skill", "mission-skill", "squad"])
export type VisibleMentionKind = z.infer<typeof VisibleMentionKind>

export interface VisibleMentionDirectiveRange {
  kind: VisibleMentionKind
  value: string
  start: number
  end: number
}

export const VisibleComposerReferences = z
  .object({
    skillNames: z.array(z.string()),
    missionSkillNames: z.array(z.string()),
    /** Expert Squad IDs (Identifiers) preserve first-visible-reference order. */
    expertSquadIDs: z.array(z.string()),
  })
  .strict()
export type VisibleComposerReferences = z.infer<typeof VisibleComposerReferences>

export const VISIBLE_MENTION_SYNTAX: Readonly<Record<VisibleMentionKind, string>> = {
  skill: "skill",
  "mission-skill": "mission",
  squad: "squad",
}

export function visibleMentionKindForSyntax(syntax: string): VisibleMentionKind | undefined {
  return VisibleMentionKind.options.find((kind) => VISIBLE_MENTION_SYNTAX[kind] === syntax)
}

export function visibleMentionBoundaryAllows(text: string, index: number): boolean {
  // Editor offsets count UTF-16 units. Two units cover the entire preceding code point.
  const previous = Array.from(text.slice(Math.max(0, index - 2), index)).at(-1)
  return !previous || !/[\p{L}\p{N}_]/u.test(previous)
}

export function visibleMentionIdentity(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined
}

export function visibleMentionDirectiveRanges(text: string): VisibleMentionDirectiveRange[] {
  const directives: VisibleMentionDirectiveRange[] = []
  const pattern = /@([a-z-]+)\((["“])((?:\\.|[^"“”\\])*)(["”])\)/g
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? -1
    if (index < 0 || !visibleMentionBoundaryAllows(text, index)) continue
    const kind = visibleMentionKindForSyntax(match[1]!)
    if (!kind) continue
    if (match[4] !== (match[2] === '"' ? '"' : "”")) continue
    let value: unknown
    try {
      value = JSON.parse(`"${match[3]!}"`)
    } catch (error) {
      // Incomplete editor text is not a directive; submission validates it separately.
      if (error instanceof SyntaxError) continue
      throw error
    }
    const identity = visibleMentionIdentity(value)
    if (!identity) continue
    directives.push({
      kind,
      value: identity,
      start: index,
      end: index + match[0].length,
    })
  }
  return directives
}

export function visibleComposerReferences(text: string): VisibleComposerReferences {
  const skillNames: string[] = []
  const missionSkillNames: string[] = []
  const expertSquadIDs: string[] = []
  const skills = new Set<string>()
  const missionSkills = new Set<string>()
  const expertSquads = new Set<string>()
  for (const directive of visibleMentionDirectiveRanges(text)) {
    const { value } = directive
    if (directive.kind === "skill") {
      if (skills.has(value)) continue
      skills.add(value)
      skillNames.push(value)
      continue
    }
    if (directive.kind === "mission-skill") {
      if (missionSkills.has(value)) continue
      missionSkills.add(value)
      missionSkillNames.push(value)
      continue
    }
    if (expertSquads.has(value)) continue
    expertSquads.add(value)
    expertSquadIDs.push(value)
  }
  return VisibleComposerReferences.parse({
    skillNames,
    missionSkillNames,
    expertSquadIDs,
  })
}
