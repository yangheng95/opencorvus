import { runRequest } from "../cmd/run-client"
import { Identifier } from "../../id/id"
import { local, participantLabel } from "../interactive/i18n"
import { saveResult } from "../output/result"
import type { Target } from "./target"

export async function exportSession(
  target: Target,
  sessionID: string,
  format: "json" | "md" | "text",
  path?: string,
  signal?: AbortSignal,
) {
  if (!Identifier.schema("session").safeParse(sessionID).success)
    throw new Error(local("Invalid canonical session identifier", "会话标识格式无效"))
  const { session } = target.sdk
  const [info, messages] = await Promise.all([
    runRequest("session.get", session.get({ sessionID }, { signal })),
    runRequest("session.messages", session.messages({ sessionID }, { signal })),
  ]).catch((error) => {
    if (error.data?.statusCode === 404) throw new Error(local("Session not found: ", "未找到会话 ") + sessionID)
    throw error
  })
  const md = format === "md"
  const text =
    (format === "json"
      ? JSON.stringify({ info, messages }, null, 2)
      : [
          (md ? "# " : "") + info.title,
          ...messages.map((row) =>
            [
              (md ? "## " : "") + participantLabel(row.info),
              ...row.parts.flatMap((part) => {
                if (part.type === "text") return [part.text]
                if (part.type === "file") return [part.filename ?? part.mime]
                if (part.type === "tool" && part.state.status === "completed")
                  return [part.tool + " · " + part.state.output]
                if (part.type === "tool" && part.state.status === "error")
                  return [part.tool + " · " + part.state.failure.message]
                return []
              }),
            ].join("\n\n"),
          ),
        ].join("\n\n")) + "\n"
  if (path) await saveResult(path, text, signal)
  return text
}
