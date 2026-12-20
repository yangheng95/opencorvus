import { execFile, spawn } from "node:child_process"
import { mkdtemp, readFile, writeFile, unlink, rmdir } from "node:fs/promises"
import { promisify } from "node:util"
import { tmpdir } from "node:os"
import path from "node:path"
import { splitCommandArgs } from "../argv"
import { t } from "./i18n"

function execute(exe: string, args: string[], text?: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const child = spawn(exe, args, { signal, stdio: text === undefined ? "inherit" : ["pipe", "ignore", "ignore"] })
    child.once("error", reject)
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(t("exitCode", { exe, code: String(code) }))),
    )
    if (text !== undefined) {
      child.stdin!.on("error", reject)
      child.stdin!.end(text, "utf8")
    }
  })
}

export async function editDraft(
  draft: string,
  terminal: { suspend(): void; resume(): void },
  command = process.env.VISUAL || process.env.EDITOR,
  signal?: AbortSignal,
) {
  if (!command) throw new Error(t("editorMissing"))
  let argv: string[]
  try {
    argv = splitCommandArgs(command)
  } catch {
    throw new Error(t("noEditor"))
  }
  const [exe, ...args] = argv
  const dir = await mkdtemp(path.join(tmpdir(), "opencorvus-edit-"))
  const file = path.join(dir, "draft.md")
  try {
    await writeFile(file, draft, { mode: 0o600, flag: "wx" })
    terminal.suspend()
    try {
      await execute(exe!, [...args, file], undefined, signal)
      return await readFile(file, "utf8")
    } finally {
      if (!signal?.aborted) terminal.resume()
    }
  } finally {
    await unlink(file).catch(() => {})
    await rmdir(dir).catch(() => {})
  }
}

export function copy(text: string) {
  if (process.platform === "win32")
    return execute(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
      ],
      text,
    )
  if (process.platform === "darwin") return execute("pbcopy", [], text)
  return process.env.WAYLAND_DISPLAY
    ? execute("wl-copy", [], text)
    : execute("xclip", ["-selection", "clipboard"], text)
}

const run = promisify(execFile)
const options = { encoding: "buffer", timeout: 6000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 } as const

async function clipboardPng() {
  if (process.platform === "linux") {
    const result = process.env.WAYLAND_DISPLAY
      ? await run("wl-paste", ["--no-newline", "--type", "image/png"], options)
      : await run("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"], options)
    return result.stdout
  }
  if (process.platform === "darwin") {
    const png = await run("pngpaste", ["-"], options).catch(() => undefined)
    if (png?.stdout.length) return png.stdout
  } else if (process.platform !== "win32") return
  const dir = await mkdtemp(path.join(tmpdir(), "opencorvus-image-"))
  const file = path.join(dir, "clipboard.png")
  try {
    if (process.platform === "win32") {
      const script = [
        "$ErrorActionPreference='Stop'",
        "Add-Type -AssemblyName System.Windows.Forms",
        "$img=[System.Windows.Forms.Clipboard]::GetImage()",
        "if ($img) { try { $img.Save($env:OC_CLIPBOARD_PNG,[System.Drawing.Imaging.ImageFormat]::Png) } finally { $img.Dispose() } }",
      ].join("; ")
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", script], {
        ...options,
        env: { ...process.env, OC_CLIPBOARD_PNG: file },
      })
    } else {
      const script = [
        "on run argv",
        "set img to the clipboard as «class PNGf»",
        "set dst to open for access (POSIX file (item 1 of argv)) with write permission",
        "write img to dst",
        "close access dst",
        "end run",
      ].join("\n")
      await run("osascript", ["-e", script, file], options)
    }
    return await readFile(file)
  } finally {
    await unlink(file).catch(() => {})
    await rmdir(dir).catch(() => {})
  }
}

export async function readClipboardImage(): Promise<{ bytes: Uint8Array; mime: string; filename: string } | undefined> {
  const bytes = await clipboardPng().catch(() => undefined)
  if (bytes?.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return { bytes, mime: "image/png", filename: "clipboard.png" }
}
