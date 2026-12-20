import { sql, type SQL } from "@/storage/db"
import { Message } from "./message"
import { localAssistantSql } from "./session.sql"

/** One terminal acceptance receipt bounds the whole turn, including tools
 * attached to earlier parents before steering or a correction. */
export function acceptedTurnMembership(message: Pick<Message.Assistant, "parentID" | "acceptedInputMessageIDs">) {
  const inputs = Message.acceptedInputMessageIDs(message)
  const members = sql`(SELECT value FROM json_each(${JSON.stringify(inputs)}))`
  return {
    inputs,
    members,
    assistant(data: SQL) {
      return sql`(${localAssistantSql(data)} AND coalesce(json_extract(${data},'$.summary'),0)=0
        AND json_extract(${data},'$.parentID') IN ${members})`
    },
  }
}

// Only a structured verdict or a single checker invocation can establish
// verification. A shell compound's exit describes the entire shell.
export function verificationOutcome(command: unknown, verdict: unknown, exit: unknown, failed: boolean) {
  if (verdict === "needs_correction" || verdict === "fail") return "failed"
  if (verdict === "pass") return failed ? "failed" : "passed"
  if (typeof command !== "string") return
  const invocation = command.trim()
    .replace(/^(?:python3?\s+-m|npx|bunx|(?:bun|npm|pnpm|yarn|deno|cargo|go|dotnet|make)(?:\s+run)?)\s+/i, "")
    .replace(/^(?:--cwd|--prefix|-C)(?:=|\s+)(?:"[^"]+"|'[^']+'|\S+)\s+/, "")
  if (!/^(?:test|tests|build|check|typecheck|lint|pytest|unittest|jest|vitest|tsc|eslint|clippy|ctest)(?=$|[\s:])/i.test(invocation)) return
  if (/[|;&\r\n`$()<>]/.test(command)) return "unknown"
  return failed ? "failed" : exit === 0 ? "passed" : "unknown"
}
