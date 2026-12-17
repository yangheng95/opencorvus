import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import {
  createDecisionLog,
  DECISION_LOG_PROMPT_CHAR_LIMIT,
  DECISION_LOG_PROMPT_LIMIT,
  renderDecisionDocument,
  renderDecisionLine,
} from "./index"

const log = Log.create({ service: "decision-log-bundle" })
const INLINE_VALUE_LIMIT = 600

/** Publish one snapshot for both the Architect's prompt and its file reader. */
export async function architectDecisionSection(projectDir: string, taskID: string) {
  const entries = createDecisionLog(taskID).read()
  if (!entries.length) return ""
  const { absolute } = ProjectRuntimePaths.decisionLogPaths(projectDir, taskID)
  const document = renderDecisionDocument(entries)
  await Filesystem.writeAtomic(absolute, document)
  log.info("decision log bundle written", { taskID, projectDir, path: absolute, bytes: Buffer.byteLength(document, "utf8") })

  const heading = `## Decision Log (recent entries in chronological order)\nComplete decisions and reasons: \`${absolute}\`\n`
  let remaining = DECISION_LOG_PROMPT_CHAR_LIMIT - heading.length
  const lines: string[] = []
  for (let i = entries.length - 1; i >= 0 && lines.length < DECISION_LOG_PROMPT_LIMIT; i--) {
    const line = renderDecisionLine(entries[i]!, INLINE_VALUE_LIMIT)
    if (line.length + 1 > remaining) {
      if (!lines.length && remaining > 2) lines.push(sliceUtf16(line, 0, remaining - 2) + "…")
      break
    }
    lines.push(line)
    remaining -= line.length + 1
  }
  return heading + lines.reverse().join("\n")
}
