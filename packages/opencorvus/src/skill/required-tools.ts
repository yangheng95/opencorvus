import z from "zod"

// Availability belongs to the compiled catalog and the projection of the executing role.
export const SkillRequiredTools = z.array(z.string().trim().min(1)).default([])

export function missingSkillTools(required: readonly string[], available: {has(id: string): boolean}) {
  return required.filter(id => !available.has(id))
}
