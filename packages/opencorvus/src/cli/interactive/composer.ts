import type { AssistantMessage, OpenCorvusClient } from "@opencorvus-ai/sdk"
import { normalize, type Key } from "../terminal/input"
import { runRequest } from "../cmd/run-client"

const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" })
export function instruction(text: string) {
  const slash = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text)
  if (slash) return { kind: "slash", name: slash[1]!, args: slash[2] ?? "" } as const
  if (text.startsWith("!")) return { kind: "shell", command: text.slice(1).trimStart() } as const
  return { kind: "prompt", text } as const
}

export function mentions(text: string) {
  const pattern = /(?<!\S)@(?:"([^"\n]+)"|([^\s"#]+))(?:#L(\d+)(?:-L?(\d+))?)?(?=\s|$)/gu
  return [...text.matchAll(pattern)].map((m) => ({
    path: m[1] ?? m[2]!,
    start: m[3] === undefined ? undefined : Number(m[3]),
    end: m[3] === undefined ? undefined : Number(m[4] ?? m[3]),
    text: { value: m[0], start: m.index, end: m.index + m[0].length },
  }))
}

export class Composer {
  text = ""
  cursor = 0
  ghost = ""
  private prediction?: AbortController
  get before() {
    return this.text.slice(0, this.cursor)
  }
  get after() {
    return this.text.slice(this.cursor)
  }
  get firstLine() {
    return !this.before.includes("\n")
  }
  get lastLine() {
    return !this.after.includes("\n")
  }

  cancel() {
    this.prediction?.abort()
    this.prediction = undefined
    this.ghost = ""
  }
  async predict(sdk: OpenCorvusClient, reply: AssistantMessage, trigger: "live" | "catch_up") {
    this.cancel()
    if (this.text || reply.copySources || reply.error || !reply.time.completed || reply.finish !== "stop") return
    const controller = (this.prediction = new AbortController())
    const { sessionID, id: assistantMessageID, parentID: inputMessageID } = reply
    const result = await runRequest(
      "session.composerPrediction",
      sdk.session.composerPrediction(
        { sessionID, inputMessageID, assistantMessageID, trigger },
        { signal: controller.signal },
      ),
    )
    if (
      !controller.signal.aborted &&
      result.inputMessageID === inputMessageID &&
      result.assistantMessageID === assistantMessageID &&
      result.suggestion &&
      instruction(result.suggestion).kind === "prompt"
    )
      this.ghost = result.suggestion
  }
  set(text: string, offset = text.length) {
    this.cancel()
    this.text = text
    const current = segments.segment(text).containing(offset)
    this.cursor = !current ? text.length : current.index === offset ? offset : current.index + current.segment.length
  }
  insert(text: string, start = this.cursor) {
    this.set(this.text.slice(0, start) + text + this.after, start + text.length)
  }
  edit(key: Key) {
    const { before, after, cursor, text } = this
    const left = () => segments.segment(text).containing(cursor - 1)?.index ?? 0
    const right = () => cursor + (segments.segment(text).containing(cursor)?.segment.length ?? 0)
    const home = before.lastIndexOf("\n") + 1
    const end = cursor + after.split("\n", 1)[0]!.length
    switch (key.name) {
      case "paste":
      case "text":
        return this.insert(normalize(key.text))
      case "newline":
        return this.insert("\n")
      case "enter":
        if (before.endsWith("\\")) this.insert("\n", cursor - 1)
        return
      case "tab":
        return this.insert(this.ghost)
      case "left":
        this.cursor = left()
        return
      case "right":
        this.cursor = right()
        return
      case "backspace":
        return this.insert("", left())
      case "delete":
        return this.set(before + text.slice(right()), cursor)
      case "home":
        this.cursor = home
        return
      case "end":
        this.cursor = end
        return
      case "killStart":
        return this.insert("", home)
      case "killEnd":
        return this.set(before + text.slice(end === cursor ? end + 1 : end), cursor)
      case "killWord":
        return this.insert("", before.replace(/\S+\s*$|\s+$/u, "").length)
      case "up":
      case "down": {
        if (key.name === "up" ? this.firstLine : this.lastLine) return
        const column = [...segments.segment(before.slice(home))].length
        const start = key.name === "up" ? text.slice(0, home - 1).lastIndexOf("\n") + 1 : end + 1
        const line = text.slice(start).split("\n", 1)[0]!
        this.cursor = start + ([...segments.segment(line)][column]?.index ?? line.length)
      }
    }
  }
}
