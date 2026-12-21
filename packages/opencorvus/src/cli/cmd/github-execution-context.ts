import { local } from "../interactive/i18n"
import { Message } from "../../session/message"
import { AGENT_USERNAME } from "./github-events"

/**
 * Extracts displayable text from assistant response parts.
 * Returns null for non-text responses (signals summary needed).
 * Throws only for truly empty responses.
 */
export function extractResponseText(parts: Message.Part[]): string | null {
  const text = parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
  if (text.length) return text.join("\n")

  // Non-text parts (tools, reasoning, step-start/step-finish, etc.) - signal summary needed
  if (parts.length > 0) return null

  throw new Error(local("Failed to parse response: no parts returned", "响应中没有可解析的部件"))
}

export function gitEnvironment(base: NodeJS.ProcessEnv, token: string) {
  const env = { ...base }
  let count = Number(base.GIT_CONFIG_COUNT ?? 0)
  const header = "http.https://github.com/.extraheader"
  const auth = Buffer.from("x-access-token:" + token, "utf8").toString("base64")
  // The empty extraheader resets inherited multi-valued headers for this Git invocation.
  for (const [key, value] of [
    [header, ""],
    [header, "AUTHORIZATION: basic " + auth],
    ["user.name", AGENT_USERNAME],
    ["user.email", AGENT_USERNAME + "@users.noreply.github.com"],
  ] as const) {
    env["GIT_CONFIG_KEY_" + count] = key
    env["GIT_CONFIG_VALUE_" + count++] = value
  }
  env.GIT_CONFIG_COUNT = String(count)
  return env
}
