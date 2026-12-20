const keys = {
  "\x1b[5~": "pageUp",
  "\x1b[6~": "pageDown",
  "\r": "enter",
  "\n": "newline",
  "\x1b\r": "newline",
  "\x1b\n": "newline",
  "\x1b[13;2u": "newline",
  "\x1b[27;2;13~": "newline",
  "\x1b[13;3u": "newline",
  "\t": "tab",
  "\x1b[Z": "backtab",
  "\x1b": "escape",
  "\x1b[27u": "escape",
  "\x03": "interrupt",
  "\x04": "eof",
  "\x12": "search",
  "\x0c": "clear",
  "\x07": "editor",
  "\x01": "home",
  "\x05": "end",
  "\x15": "killStart",
  "\x0b": "killEnd",
  "\x1bb": "wordLeft",
  "\x1bB": "wordLeft",
  "\x1bf": "wordRight",
  "\x1bF": "wordRight",
  "\x17": "killWordLeft",
  "\x1b\x7f": "killWordLeft",
  "\x1b\b": "killWordLeft",
  "\x1bd": "killWordRight",
  "\x1bD": "killWordRight",
  "\x1b[3;5~": "killWordRight",
  "\x1b[3;3~": "killWordRight",
  "\x1a": "undo",
  "\x1f": "undo",
  "\x1b[122;6u": "redo",
  "\x1bZ": "redo",
  "\x19": "yank",
  "\x10": "historyPrev",
  "\x0e": "historyNext",
  "\x16": "pasteImage",
  "\x14": "toggleTodos",
  "\x7f": "backspace",
  "\b": "backspace",
  "\x1b[3~": "delete",
  "\x1b[A": "up",
  "\x1b[B": "down",
  "\x1b[C": "right",
  "\x1b[D": "left",
  "\x1b[H": "home",
  "\x1b[F": "end",
  "\x1b[1~": "home",
  "\x1b[4~": "end",
  "\x1b[7~": "home",
  "\x1b[8~": "end",
  "\x1b[13u": "enter",
  "\x1b[127u": "backspace",
  "\x1b[9u": "tab",
  "\x1b[9;2u": "backtab",
} as const

export type Key = { name: (typeof keys)[keyof typeof keys] } | { name: "text" | "paste"; text: string }

const begin = "\x1b[200~"
const end = "\x1b[201~"
export const normalize = (text: string) => text.replace(/\r\n?/g, "\n")

function decode(sequence: string) {
  sequence = sequence.replace(/^\x1bO/, "\x1b[")
  const arrow = /^\x1b\[(?:1;)?[35]([CD])$/.exec(sequence)
  if (arrow) return arrow[1] === "D" ? "wordLeft" : "wordRight"
  const chord = /^\x1b\[(\d+);([35])u$/.exec(sequence)
  if (chord) {
    const code = Number(chord[1])
    if (chord[2] === "3") sequence = "\x1b" + String.fromCodePoint(Math.min(code, 0x10ffff))
    else if ((code >= 64 && code <= 95) || (code >= 97 && code <= 122)) sequence = String.fromCharCode(code & 31)
  }
  return keys[sequence as keyof typeof keys]
}

export class Input {
  private decoder = new TextDecoder()
  private buffer = ""
  private paste?: string
  private timeout?: ReturnType<typeof setTimeout>
  constructor(
    private emit: (key: Key) => void,
    private delay = 45,
    private pasteTimeout = 2000,
  ) {}

  feed(data: Uint8Array | string) {
    clearTimeout(this.timeout)
    const chunk = typeof data === "string" ? data : this.decoder.decode(data, { stream: true })
    if (
      this.paste === undefined &&
      !this.buffer &&
      /[\r\n]/.test(chunk) &&
      /[^\x00-\x1f\x7f]/.test(chunk) &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(chunk)
    ) {
      this.emit({ name: "paste", text: normalize(chunk) })
      return
    }
    this.buffer += chunk
    while (this.buffer || this.paste !== undefined) {
      if (this.paste !== undefined) {
        const index = this.buffer.indexOf(end)
        if (index < 0) {
          // Keep just enough lookahead for a fragmented closing delimiter.
          const split = Math.max(0, this.buffer.length - end.length + 1)
          this.paste += this.buffer.slice(0, split)
          this.buffer = this.buffer.slice(split)
          this.timeout = setTimeout(() => this.finishPaste(this.buffer.length, 0), this.pasteTimeout)
          return
        }
        this.finishPaste(index, end.length)
        continue
      }
      const text = /^[^\x00-\x1f\x7f]+/.exec(this.buffer)?.[0]
      if (text) {
        this.buffer = this.buffer.slice(text.length)
        this.emit({ name: "text", text })
        continue
      }
      let sequence = this.buffer[0]!
      if (sequence === "\x1b") {
        if (/^\x1b(?:[\[O][0-?]*[ -/]*)?$/.test(this.buffer)) {
          this.timeout = setTimeout(() => {
            const standalone = this.buffer === "\x1b"
            this.buffer = ""
            if (standalone) this.emit({ name: "escape" })
          }, this.delay)
          return
        }
        sequence = /^\x1b(?:[\[O][0-?]*[ -/]*[@-~]|[bBfFdDZ\x7f\b\r\n])/.exec(this.buffer)?.[0] ?? sequence
      }
      this.buffer = this.buffer.slice(sequence.length)
      if (sequence === begin) this.paste = ""
      else {
        const name = decode(sequence)
        if (name) this.emit({ name })
      }
    }
  }

  private finishPaste(index: number, delimiter: number) {
    const text = normalize(this.paste + this.buffer.slice(0, index))
    this.paste = undefined
    this.buffer = this.buffer.slice(index + delimiter)
    this.emit({ name: "paste", text })
  }

  close() {
    clearTimeout(this.timeout)
    this.buffer = ""
    this.paste = undefined
    this.decoder = new TextDecoder()
  }
}
