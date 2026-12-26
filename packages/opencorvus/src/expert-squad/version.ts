import { EXPERT_SQUAD_VERSION_PATTERN, ExpertSquadVersionSchema } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"

export { ExpertSquadVersionSchema }

function publicationDay(date: Date): string {
  return date.toISOString().slice(0, 10).replaceAll("-", ".")
}

export function expertSquadVersionForTimestamp(timestamp: string, dailyRevision: number | bigint): string {
  if ((typeof dailyRevision === "number" && !Number.isSafeInteger(dailyRevision)) || dailyRevision < 1) {
    throw new Error("Expert squad daily revision must be a positive integer")
  }
  const date = new Date(timestamp)
  if (Number.isNaN(date.valueOf())) throw new Error("Invalid expert squad version timestamp: " + timestamp)
  return ExpertSquadVersionSchema.parse(publicationDay(date) + "." + dailyRevision)
}

/** Advance from the later of the current revision date and today's UTC date. */
export function nextExpertSquadVersion(input: { current: string; now: number }): string {
  const today = publicationDay(new Date(input.now))
  const [, year, month, day, revision] = EXPERT_SQUAD_VERSION_PATTERN.exec(
    ExpertSquadVersionSchema.parse(input.current),
  )!
  const currentDay = [year, month, day].join(".")
  return ExpertSquadVersionSchema.parse(currentDay < today ? today + ".1" : currentDay + "." + (BigInt(revision!) + 1n))
}
