import { expect, test } from "bun:test"
import path from "node:path"
import { mkdir, readFile, readdir, writeFile, utimes } from "node:fs/promises"
import { Global } from "../../src/global"
import { Input, type Key } from "../../src/cli/terminal/input"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { Composer, mentions } from "../../src/cli/interactive/composer"
import { acceptCompletion, token } from "../../src/cli/interactive/completion"
import { History } from "../../src/cli/interactive/history"
import { droppedFile } from "../../src/cli/execution/attachments"
import { editDraft } from "../../src/cli/interactive/editor"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"

test("legacy and extended keyboard protocols deliver one action per chord across input boundaries", () => {
  const chords = {
    wordLeft: ["\x1bb", "\x1bB", "\x1b[1;5D", "\x1b[1;3D", "\x1b[5D", "\x1b[3D", "\x1b[98;3u"],
    wordRight: ["\x1bf", "\x1bF", "\x1b[1;5C", "\x1b[1;3C", "\x1b[5C", "\x1b[3C", "\x1b[102;3u"],
    killWordLeft: ["\x17", "\x1b\x7f", "\x1b\b", "\x1b[127;3u", "\x1b[8;3u"],
    killWordRight: ["\x1bd", "\x1bD", "\x1b[3;5~", "\x1b[3;3~", "\x1b[100;3u"],
    undo: ["\x1a", "\x1f", "\x1b[122;5u", "\x1b[95;5u"],
    redo: ["\x1b[122;6u", "\x1bZ", "\x1b[90;3u"],
    yank: ["\x19"],
    historyPrev: ["\x10"],
    historyNext: ["\x0e"],
    pasteImage: ["\x16"],
    toggleTodos: ["\x14"],
    backspace: ["\b"],
    eof: ["\x04"],
    newline: ["\x1b[13;2u", "\x1b\r", "\n"],
  } satisfies Partial<Record<Key["name"], string[]>>
  const events: Key[] = []
  const parser = new Input((key) => events.push(key))
  for (const sequence of Object.values(chords).flat()) {
    for (const byte of sequence) parser.feed(byte)
  }
  expect(events).toEqual(Object.entries(chords).flatMap(([name, codes]) => codes.map(() => ({ name: name as keyof typeof chords }))))
  parser.close()
})

test("enhanced keyboard capability is shared across terminal families", () => {
  for (const env of [
    { KITTY_WINDOW_ID: "123" },
    { WT_SESSION: "id" },
    { TERM: "foot" },
    { TERM_PROGRAM: "iTerm.app" },
    { TERM_PROGRAM: "WezTerm" },
    { TERM_PROGRAM: "ghostty" },
  ])
    expect(capabilities({ isTTY: true }, "never", env).keyboardProtocol).toBe(true)
})

test("multiline bursts and idle unterminated pastes deliver normalized documents before normal input resumes", async () => {
  const events: Key[] = []
  const parser = new Input((key) => events.push(key), 10, 30)
  parser.feed("hello\r\n\t世界\nlast\r")
  parser.feed("\x1b[200~")
  parser.feed("第一\r\n")
  parser.feed("第二")
  await Bun.sleep(80)
  parser.feed("next")
  parser.feed("\r")
  expect(events).toEqual([
    { name: "paste", text: "hello\n\t世界\nlast\n" },
    { name: "paste", text: "第一\n第二" },
    { name: "text", text: "next" },
    { name: "enter" },
  ])
  parser.close()
})

test("physical rows preserve a preferred display cell across short lines, soft wraps, CJK and joined emoji", () => {
  const doc = new Composer()
  doc.set("ab中de👩‍💻xy\n短\n界e\u0301fgh", 3)
  const go = (direction: -1 | 1) => (doc.moveVertical(direction, 6) ? doc.before : "history")
  expect([go(-1), go(1), go(1), go(1), go(1)]).toEqual([
    "history",
    "ab中de👩‍💻xy",
    "ab中de👩‍💻xy\n短",
    "ab中de👩‍💻xy\n短\n界e\u0301f",
    "history",
  ])
  expect(go(-1)).toBe("ab中de👩‍💻xy\n短")
  expect(go(-1)).toBe("ab中de👩‍💻xy")
  doc.edit({ name: "left" })
  expect(go(-1)).toBe("ab")
  doc.set("abc界xyz", 1)
  expect(doc.moveVertical(1, 6, 2)).toBe(true)
  expect(doc.before).toBe("abc界x")
  expect(doc.moveVertical(-1, 6, 2)).toBe(true)
  expect(doc.before).toBe("a")
})

test("word motion and kills stop at punctuation, CJK and grapheme boundaries and yank the last cut", () => {
  const doc = new Composer()
  doc.set("alpha, 世界👩‍💻 e\u0301")
  doc.edit({ name: "wordLeft" })
  expect(doc.after).toBe("e\u0301")
  doc.edit({ name: "killWordLeft" })
  expect(doc.text).toBe("alpha, 世界e\u0301")
  doc.edit({ name: "yank" })
  expect(doc.text).toBe("alpha, 世界👩‍💻 e\u0301")
  doc.edit({ name: "home" })
  doc.edit({ name: "wordRight" })
  expect(doc.before).toBe("alpha")
  doc.edit({ name: "killWordRight" })
  expect(doc.after).toBe(" 世界👩‍💻 e\u0301")
  doc.edit({ name: "killStart" })
  doc.edit({ name: "yank" })
  expect(doc.before).toBe("alpha")
  doc.edit({ name: "killEnd" })
  doc.edit({ name: "yank" })
  expect(doc.before).toBe("alpha 世界👩‍💻 e\u0301")
})

const big = "a\nb\n中\n👩‍💻\nlast\n"
const image = { kind: "image", filename: "note.png", mime: "image/png", bytes: Uint8Array.of(1, 2, 3) } as const

test("paste blocks are single editable positions with exact materialization, deletion, expansion and undo", () => {
  const doc = new Composer()
  const long = "x".repeat(400)
  doc.paste(long.slice(1))
  expect(doc.before).toBe(long.slice(1))
  doc.set("A尾", 1)
  doc.paste(big)
  doc.paste(long)
  expect(doc.blocks.map((b) => [b.id, b.offset])).toEqual([
    [1, 1],
    [2, 2],
  ])
  expect(doc.materialize()).toBe("A" + big + long + "尾")
  doc.edit({ name: "left" })
  expect(doc.cursor).toBe(2)
  doc.edit({ name: "delete" })
  expect(doc.materialize()).toBe("A" + big + "尾")
  doc.edit({ name: "backspace" })
  expect(doc.text).toBe("A尾")
  doc.edit({ name: "undo" })
  doc.edit({ name: "undo" })
  doc.expandPaste(1)
  expect(doc.before).toBe("A" + big)
  expect(doc.blocks.map((b) => b.offset)).toEqual([1 + big.length])
  doc.expandPaste()
  expect(doc.text).toBe("A" + big + long + "尾")
  doc.edit({ name: "undo" })
  doc.edit({ name: "redo" })
  expect([doc.text, doc.cursor]).toEqual(["A" + big + long + "尾", 1 + big.length])
})

test("undo and redo restore attachment identity, document text, paste blocks and cursor together", () => {
  const doc = new Composer()
  doc.attach(image)
  const attached = doc.snapshot()
  doc.edit({ name: "backspace" })
  doc.edit({ name: "undo" })
  expect(doc.snapshot()).toEqual(attached)
  doc.insert("prefix")
  doc.paste(big)
  const state = doc.snapshot()
  doc.removeAttachment(1)
  doc.edit({ name: "undo" })
  expect(doc.snapshot()).toEqual(state)
  doc.edit({ name: "redo" })
  expect(doc.materialize()).toBe("prefix" + big)
  doc.edit({ name: "undo" })
  expect(doc.attachments).toEqual([{ ...image, id: 1 }])
})

test("only an existing absolute dropped file becomes a local attachment, including spaces", async () => {
  const file = path.join(currentTestChildEnvironment().OPENCORVUS_TEST_PROCESS_ROOT!, "my note.txt")
  await writeFile(file, "sample")
  for (const value of [file, '"' + file + '"', "'" + file + "'", file.replaceAll(" ", "\\ ")])
    expect(await droppedFile(value)).toMatchObject({ kind: "file", path: file, filename: "my note.txt", size: 6 })
  const text = "Normal text: " + file
  const draft = new Composer()
  const dropped = await droppedFile(text)
  if (dropped) draft.attach(dropped)
  else draft.paste(text)
  expect(draft.materialize()).toBe(text)
})

test("mentions preserve exact spans and ranges at natural punctuation and directory boundaries", () => {
  const text =
    'Inspect @src/app.ts, (@src/lib/). @a#L10; @"two words/t.ts"#L2-L8! @file.ts#L10-L40? @a.b: @c.d. @"more files/a"'
  expect(mentions(text).map((ref) => [ref.path, ref.start, ref.end, text.slice(ref.text.start, ref.text.end)])).toEqual(
    [
      ["src/app.ts", undefined, undefined, "@src/app.ts"],
      ["src/lib/", undefined, undefined, "@src/lib/"],
      ["a", 10, 10, "@a#L10"],
      ["two words/t.ts", 2, 8, '@"two words/t.ts"#L2-L8'],
      ["file.ts", 10, 40, "@file.ts#L10-L40"],
      ["a.b", undefined, undefined, "@a.b"],
      ["c.d", undefined, undefined, "@c.d"],
      ["more files/a", undefined, undefined, '@"more files/a"'],
    ],
  )
})

test("completion actions replace full spans, drill into directories and distinguish accepting from executing", () => {
  const draft = new Composer()
  const catalog = ["help", "model", "status"].map((value) => ({ value }))
  function act(text: string, value: string, key: "enter" | "tab" = "enter", cursor = text.length, navigated = false) {
    draft.set(text, cursor)
    const current = token(text, cursor)!
    const result = acceptCompletion(draft, { ...current, items: [{ value }], index: 0, navigated }, catalog, key)
    return [result, draft.before, draft.after]
  }
  expect(token('See @"my dir/abc.ts", now', 12)).toEqual({
    start: 4,
    end: 20,
    kind: "@",
    quoted: true,
    query: "my dir",
  })
  expect(act("see @src/fil.ts, ok", "src/file.ts", "enter", 11)).toEqual(["accept", "see @src/file.ts", ", ok"])
  expect(act("@abc", "my dir/file.ts", "tab")).toEqual(["accept", '@"my dir/file.ts" ', ""])
  expect(act("@fi.ts next", "file.ts", "enter", 3)).toEqual(["accept", "@file.ts ", "next"])
  expect(act("@fi.ts#L2-L8", "file.ts", "tab", 3)).toEqual(["accept", "@file.ts", "#L2-L8"])
  expect(act("@sr", "src/")).toEqual(["accept", "@src/", ""])
  expect(act('@"my di', "my dir/")).toEqual(["accept", '@"my dir/', '"'])
  expect(act("/he", "help")).toEqual(["submit", "/help", ""])
  expect(act("/help", "status", "enter", 5, true)).toEqual(["submit", "/status", ""])
  expect(act("/help", "status")).toEqual(["submit", "/help", ""])
  expect(act("/mo", "model")).toEqual(["accept", "/model ", ""])
  expect(act("/model abc", "help", "enter", 6)).toEqual(["submit", "/model", " abc"])
  expect(act("/modl abc", "model", "tab", 3)).toEqual(["accept", "/model ", "abc"])
  expect(act("/statux", "status", "tab", 4)).toEqual(["accept", "/status ", ""])
})

test("a rejected submission restores all chips and cursor, and a later failure respects acceptance", async () => {
  const draft = new Composer()
  draft.insert("prompt ")
  draft.paste(big)
  draft.attach(image)
  draft.edit({ name: "left" })
  const before = draft.snapshot()
  await expect(
    draft.submit(async (text, files) => {
      expect([text, files]).toEqual(["prompt " + big, before.attachments])
      throw new Error("validation")
    }),
  ).rejects.toThrow("validation")
  expect(draft.snapshot()).toEqual(before)
  await expect(
    draft.submit(async (_, __, accept) => {
      accept()
      draft.insert("next prompt")
      throw new Error("model")
    }),
  ).rejects.toThrow("model")
  expect(draft.materialize()).toBe("next prompt")
  await expect(
    draft.submit(async () => {
      draft.insert("still typing")
      throw new Error("enqueue")
    }),
  ).rejects.toThrow("enqueue")
  expect(draft.materialize()).toBe("next prompt\nstill typing")
})

test("/editor restores a cleared draft and sends materialized pasted text to the external process", async () => {
  const draft = new Composer()
  draft.insert("inspect ")
  draft.paste(big)
  draft.attach(image)
  draft.set("")
  draft.insert("/editor")
  draft.prepareEdit()
  const file = path.join(currentTestChildEnvironment().OPENCORVUS_TEST_PROCESS_ROOT!, "append.js")
  await writeFile(file, 'require("node:fs").appendFileSync(process.argv[2], "edited")')
  expect(
    await editDraft(draft.materialize(), { suspend() {}, resume() {} }, '"' + process.execPath + '" "' + file + '"'),
  ).toBe("inspect " + big + "edited")
  expect(draft.attachments[0]).toMatchObject(image)
  draft.set("/editor explicit text")
  draft.prepareEdit()
  expect(draft.materialize()).toBe("explicit text")
})

test("invalid history syntax and shapes are quarantined and a stale lock is reclaimed", async () => {
  for (const raw of ["{bad", "{}", '["ok",2]']) {
    const project = crypto.randomUUID()
    await History.open(project)
    const dir = path.join(Global.Path.state, "cli-history")
    const name = Buffer.from(project).toString("base64url") + ".json"
    const file = path.join(dir, name)
    await writeFile(file, raw)
    await mkdir(file + ".lock")
    const old = new Date(Date.now() - 90000)
    await utimes(file + ".lock", old, old)
    const recovered = await History.open(project)
    const quarantine = (await readdir(dir)).find((entry) => entry.startsWith(name + ".corrupt-"))!
    expect(await readFile(path.join(dir, quarantine), "utf8")).toBe(raw)
    await recovered.add("new entry")
    expect((await History.open(project)).search("")).toEqual(["new entry"])
  }
})

test("concurrent independent processes merge unique history entries within one project", async () => {
  const project = crypto.randomUUID()
  const code =
    'import { History } from "./src/cli/interactive/history"; const h=await History.open(process.env.PROJECT); for(let n=0;n<5;n++) await h.add(process.env.WRITER+n)'
  const writers = ["alpha", "beta", "gamma", "delta"]
  const results = await Promise.all(
    writers.map(async (writer) => {
      const child = Bun.spawn([process.execPath, "-e", code], {
        cwd: path.resolve(import.meta.dir, "../.."),
        env: currentTestChildEnvironment({ PROJECT: project, WRITER: writer }),
        stderr: "pipe",
        stdout: "ignore",
      })
      const status = await child.exited
      if (status) throw new Error(await new Response(child.stderr).text())
      return status
    }),
  )
  expect(results).toEqual([0, 0, 0, 0])
  expect((await History.open(project)).search("").sort()).toEqual(
    writers.flatMap((w) => [0, 1, 2, 3, 4].map((n) => w + n)).sort(),
  )
}, 30000)
