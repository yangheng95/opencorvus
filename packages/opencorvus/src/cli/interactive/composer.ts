import type { AssistantMessage, OpenCorvusClient } from "@opencorvus-ai/sdk"
import { displayWidth, wrapCells } from "../terminal/width"
import { language, t } from "./i18n"
import { normalize, type Key } from "../terminal/input"
import { runRequest } from "../cmd/run-client"

const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" })
export function instruction(text: string) {
  const slash = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text)
  if (slash) return { kind: "slash", name: slash[1]!, args: slash[2] ?? "" } as const
  if (text.startsWith("!")) return { kind: "shell", command: text.slice(1).trimStart() } as const
  return { kind: "prompt", text } as const
}

/** Both completion and submission use the same path and source boundaries. */
export function* mentionSpans(text: string) {
  const pattern = /(?<![^\s([{（【])@(?:"([^"\n]*)("?)|([^\s"#\u0000]*))/gu
  for (const match of text.matchAll(pattern)) {
    const start = match.index
    const quoted = match[1] !== undefined
    const closed = !quoted || !!match[2]
    const path = match[1] ?? match[3]!.replace(/[.,);:!?\]}，。）；：！？】]+$/u, "")
    const end = start + 1 + path.length + Number(quoted) + Number(quoted && closed)
    const lines = /^#L(\d+)(?:-L?(\d+))?(?=$|[\s.,);:!?\]}，。）；：！？】])/u.exec(text.slice(end))
    const finish = end + (lines?.[0].length ?? 0)
    yield { start, end, finish, path, quoted, closed, lines }
  }
}

export function mentions(text: string) {
  const result: { path: string; start?: number; end?: number; text: { value: string; start: number; end: number } }[] =
    []
  for (const { path, start, finish, lines, closed } of mentionSpans(text)) {
    if (!path || !closed || !/^(?:$|[\s.,);:!?\]}，。）；：！？】])/u.test(text.slice(finish))) continue
    result.push({
      path,
      start: lines ? Number(lines[1]) : undefined,
      end: lines ? Number(lines[2] ?? lines[1]) : undefined,
      text: { value: text.slice(start, finish), start, end: finish },
    })
  }
  return result
}

type PastedBlock = { id: number; offset: number; text: string; label: string }
type Attachment = { id: number; filename: string; mime: string } & (
  | { kind: "image"; bytes: Uint8Array }
  | { kind: "file"; path: string; size: number }
)
type Document = {
  text: string
  cursor: number
  blocks: readonly PastedBlock[]
  attachments: readonly Attachment[]
}
const empty: Document = { text: "", cursor: 0, blocks: [], attachments: [] }
// A control character has a mandatory grapheme break on either side. Only
// explicitly indexed positions are objects, even in arbitrary pasted data.
const placeholder = "\u0000"
const words = new Intl.Segmenter(undefined, { granularity: "word" })

function sizeLabel(bytes: number) {
  return t("kib", {
    size: (bytes / 1024).toLocaleString(language(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  })
}

function boundary(text: string, offset: number) {
  if (offset <= 0) return 0
  const current = segments.segment(text).containing(offset)
  return !current ? text.length : current.index === offset ? offset : current.index + current.segment.length
}

function project(doc: Document, render: (block: PastedBlock) => string, start = 0, end = doc.text.length) {
  let value = ""
  for (const block of doc.blocks) {
    if (block.offset < start || block.offset >= end) continue
    value += doc.text.slice(start, block.offset) + render(block)
    start = block.offset + 1
  }
  return value + doc.text.slice(start, end)
}

export class Composer {
  private doc = empty
  private past: Document[] = []
  private future: Document[] = []
  private kills: string[] = []
  private nextPaste = 1
  private nextAttachment = 1
  preferredColumn?: number
  ghost = ""
  private prediction?: AbortController

  constructor(private collapse = true) {}

  get text() {
    return this.doc.text
  }
  get cursor() {
    return this.doc.cursor
  }
  get attachments() {
    return this.doc.attachments
  }
  get blocks() {
    return this.doc.blocks
  }
  get empty() {
    return !this.text && !this.attachments.length
  }
  get before() {
    return this.text.slice(0, this.cursor)
  }
  get after() {
    return this.text.slice(this.cursor)
  }
  get display() {
    return {
      before: project(this.doc, (b) => b.label, 0, this.cursor),
      after: project(this.doc, (b) => b.label, this.cursor),
      chips: this.attachments.map((a) => {
        const image = a.kind === "image"
        return (
          "[" +
          [
            t(image ? "imageChip" : "fileChip", { id: a.id }),
            image ? a.mime.split("/")[1]!.toUpperCase() : a.filename,
            sizeLabel(image ? a.bytes.byteLength : a.size),
          ].join(" · ") +
          "]"
        )
      }),
    }
  }
  materialize() {
    return project(this.doc, (b) => b.text)
  }

  cancel() {
    this.prediction?.abort()
    this.prediction = undefined
    this.ghost = ""
  }
  async predict(sdk: OpenCorvusClient, reply: AssistantMessage, trigger: "live" | "catch_up") {
    this.cancel()
    if (!this.empty || reply.copySources || reply.error || !reply.time.completed || reply.finish !== "stop") return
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
  private move(cursor: number) {
    this.preferredColumn = undefined
    this.doc = { ...this.doc, cursor }
  }
  private apply(doc: Document) {
    this.cancel()
    this.preferredColumn = undefined
    this.doc = doc
  }
  private change(doc: Document) {
    this.past.push(this.doc)
    if (this.past.length > 100) this.past.shift()
    this.future = []
    this.apply(doc)
  }
  snapshot() {
    return this.doc
  }
  restore(doc: Document) {
    this.change(doc)
  }
  set(text: string, offset = text.length) {
    this.change({ ...empty, text, cursor: boundary(text, offset) })
  }
  replace(start: number, end: number, value: string, block?: PastedBlock) {
    start = boundary(this.text, start)
    end = boundary(this.text, end)
    if (start === end && !value) return
    const text = this.text.slice(0, start) + value + this.text.slice(end)
    const delta = value.length - (end - start)
    const blocks = [
      ...this.blocks.filter((b) => b.offset < start),
      ...(block ? [block] : []),
      ...this.blocks.filter((b) => b.offset >= end).map((b) => ({ ...b, offset: b.offset + delta })),
    ]
    this.change({ ...this.doc, text, cursor: boundary(text, start + value.length), blocks })
  }
  insert(text: string, start = this.cursor) {
    this.replace(start, this.cursor, text)
  }
  paste(text: string) {
    if (!this.collapse) return this.insert(text)
    const lines = 1 + (text.match(/\r\n?|\n/g)?.length ?? 0)
    if (lines < 6 && [...text.slice(0, 800)].length < 400) return this.insert(text)
    const id = this.nextPaste++
    const count = lines === 1 ? t("oneLine") : t("lines", { count: lines.toLocaleString(language()) })
    const label = "[" + [t("pasteBlock", { id }), count, sizeLabel(Buffer.byteLength(text))].join(" · ") + "]"
    this.replace(this.cursor, this.cursor, placeholder, { id, text, label, offset: this.cursor })
  }
  expandPaste(id?: number) {
    let delta = 0
    let cursor = this.cursor
    const blocks: PastedBlock[] = []
    const text = project(this.doc, (b) => {
      if (id !== undefined && b.id !== id) {
        blocks.push({ ...b, offset: b.offset + delta })
        return placeholder
      }
      if (b.offset < this.cursor) cursor += b.text.length - 1
      delta += b.text.length - 1
      return b.text
    })
    if (blocks.length !== this.blocks.length) this.change({ ...this.doc, text, blocks, cursor: boundary(text, cursor) })
  }
  attach(item: Omit<Extract<Attachment, { kind: "image" }>, "id"> | Omit<Extract<Attachment, { kind: "file" }>, "id">) {
    const attachment = { ...item, id: this.nextAttachment++ }
    this.change({ ...this.doc, attachments: [...this.attachments, attachment] })
    return attachment
  }
  removeAttachment(id = this.attachments.at(-1)?.id) {
    const attachments = this.attachments.filter((a) => a.id !== id)
    if (attachments.length !== this.attachments.length) this.change({ ...this.doc, attachments })
  }
  /** Strip the editor command itself, keeping the underlying draft and files. */
  prepareEdit() {
    const prefix = /^\/(?:editor|expand|paste)(?:\s|$)/.exec(this.text)
    if (!prefix) return
    const offset = Math.max(0, this.cursor - prefix[0].length)
    this.replace(0, prefix[0].length, "")
    this.move(offset)
    if (this.empty) {
      const prior = this.past.findLast((d) => (d.text || d.attachments.length) && !d.text.startsWith("/"))
      if (prior) this.apply(prior)
    }
  }

  async submit(run: (text: string, files: readonly Attachment[], accepted: () => void) => Promise<void>) {
    const doc = this.doc
    const text = this.materialize()
    const past = this.past,
      future = this.future
    this.past = []
    this.future = []
    this.apply(empty)
    let accepted = false
    try {
      await run(text, doc.attachments, () => {
        accepted = true
      })
    } catch (error) {
      if (!accepted) {
        if (this.empty) {
          this.past = past
          this.future = future
          this.apply(doc)
        } else {
          // Preserve input already typed while a request was in flight.
          const join = doc.text && this.text ? "\n" : ""
          const offset = doc.text.length + join.length
          this.change({
            text: doc.text + join + this.text,
            cursor: offset + this.cursor,
            blocks: [...doc.blocks, ...this.blocks.map((b) => ({ ...b, offset: b.offset + offset }))],
            attachments: [...doc.attachments, ...this.attachments],
          })
        }
      }
      throw error
    }
  }

  moveVertical(direction: -1 | 1, width: number, leaderWidth = 0) {
    const leader = " ".repeat(leaderWidth)
    const display = this.display
    const rendered = (leader + display.before + display.after).replaceAll("\t", "    ")
    const rows = wrapCells(rendered, width)
    const stops: { row: number; column: number; offset: number }[] = []
    let row = 0,
      start = 0,
      index = leaderWidth,
      column = leaderWidth,
      block = 0
    const stop = (offset: number) => {
      while (row + 1 < rows.length) {
        const end = start + rows[row]!.length
        const next = end + Number(rendered[end] === "\n")
        if (index < next) break
        start = next
        row++
        column = displayWidth(rendered.slice(start, index))
      }
      stops.push({ row, column, offset })
    }
    for (const { segment, index: offset } of segments.segment(this.text)) {
      stop(offset)
      const part =
        this.blocks[block]?.offset === offset ? this.blocks[block++]!.label : segment === "\t" ? "    " : segment
      index += part.length
      column += displayWidth(part)
    }
    stop(this.text.length)
    const here = stops.find((s) => s.offset === this.cursor)!
    this.preferredColumn ??= here.column
    const target = direction === 1 ? stops.find((s) => s.row > here.row) : stops.findLast((s) => s.row < here.row)
    if (!target) return false
    const choices = stops.filter((s) => s.row === target.row)
    const selected = choices.findLast((s) => s.column <= this.preferredColumn!) ?? choices[0]!
    this.doc = { ...this.doc, cursor: selected.offset }
    return true
  }

  private word(direction: -1 | 1) {
    const spans = words.segment(this.text)
    let offset = this.cursor
    while (true) {
      const item = spans.containing(direction === -1 ? offset - 1 : offset)
      if (!item) return offset
      offset = item.index + (direction === 1 ? item.segment.length : 0)
      if (!/^\s+$/u.test(item.segment)) return boundary(this.text, offset)
    }
  }
  private kill(start: number, end: number) {
    if (start === end) return
    this.kills.unshift(project(this.doc, (b) => b.text, start, end))
    if (this.kills.length > 20) this.kills.pop()
    this.replace(start, end, "")
  }
  edit(key: Key) {
    const { before, after, cursor, text } = this
    const left = () => segments.segment(text).containing(cursor - 1)?.index ?? 0
    const right = () => cursor + (segments.segment(text).containing(cursor)?.segment.length ?? 0)
    const home = before.lastIndexOf("\n") + 1
    const end = cursor + after.split("\n", 1)[0]!.length
    switch (key.name) {
      case "paste":
        return this.paste(normalize(key.text))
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
        return this.move(left())
      case "right":
        return this.move(right())
      case "wordLeft":
        return this.move(this.word(-1))
      case "wordRight":
        return this.move(this.word(1))
      case "backspace":
        return cursor ? this.insert("", left()) : this.removeAttachment()
      case "delete":
        return this.replace(cursor, right(), "")
      case "home":
        return this.move(home)
      case "end":
        return this.move(end)
      case "killStart":
        return this.kill(home, cursor)
      case "killEnd":
        return this.kill(cursor, end === cursor ? right() : end)
      case "killWordLeft":
        return this.kill(this.word(-1), cursor)
      case "killWordRight":
        return this.kill(cursor, this.word(1))
      case "yank":
        return this.insert(this.kills[0] ?? "")
      case "undo":
      case "redo": {
        const undo = key.name === "undo"
        const previous = (undo ? this.past : this.future).pop()
        if (previous) {
          const dest = undo ? this.future : this.past
          dest.push(this.doc)
          this.apply(previous)
        }
        return
      }
      case "up":
      case "down":
        this.moveVertical(key.name === "up" ? -1 : 1, Number.MAX_SAFE_INTEGER)
    }
  }
}
