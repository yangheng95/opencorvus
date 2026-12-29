import z from "zod"
import { SkillNameSchema } from "./name"

const PREFIX = "default/skill/"
// Mirrors SkillNameSchema (non-empty, no path separators or line breaks, no leading/trailing whitespace)
// using a portable JSON Schema 2020-12 regex without lookahead/lookbehind.
const DEFAULT_SKILL_REF_PATTERN = /^default\/skill\/(?:[^\s/\\](?:[^/\\\r\n]*[^\s/\\])?)$/

export const DefaultSkillRefSchema = z
  .string()
  .regex(DEFAULT_SKILL_REF_PATTERN, {
    error: ({ input }) => {
      if (typeof input !== "string" || !input.startsWith(PREFIX)) {
        return "Default skill ref must match default/skill/<name>"
      }
      const parsed = SkillNameSchema.safeParse(input.slice(PREFIX.length))
      const detail = parsed.success ? undefined : parsed.error.issues[0]?.message
      return detail ? `Default skill ref has invalid name: ${detail}` : "Default skill ref must match default/skill/<name>"
    },
  })
  .meta({
    description: "Qualified default Skill reference in the form default/skill/<name>.",
    examples: ["default/skill/code-review"],
  })

export type DefaultSkillRef = z.infer<typeof DefaultSkillRefSchema>

export function defaultSkillNameFromRef(ref: string): string {
  return DefaultSkillRefSchema.parse(ref).slice(PREFIX.length)
}

export function defaultSkillRefFromName(name: string): DefaultSkillRef {
  return DefaultSkillRefSchema.parse(`${PREFIX}${SkillNameSchema.parse(name)}`)
}
