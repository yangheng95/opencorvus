import { describe, expect, test } from "bun:test"
import { useDraftRecord } from "./fixtures/draft-record"
import {
  captureComposerDraftRevision,
  clearComposerDraftRevision,
  composerDraftAttachments,
  composerDraftKey,
  composerDraftStore,
  composerDraftText,
  moveComposerDraft,
  parseComposerDraftRecords,
  setComposerDraft,
  setComposerDraftAttachments,
  type ComposerDraftAttachment,
} from "../src/services/composer-draft"
import { resolveTerminalTheme } from "../src/services/theme"
import { prepareThemedHtmlSrcdoc } from "../src/utils/html-preview-theme"
import { createTerminalInput } from "../src/components/terminal/input"
import { captureApiAuthority, configure } from "../src/services/api"

useDraftRecord()

function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace(/^#/, "")
  const full = normalized.length === 3
    ? normalized.split("").map((ch) => ch + ch).join("")
    : normalized
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ]
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const linear = [r, g, b].map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(hexToRgb(fgHex))
  const l2 = relativeLuminance(hexToRgb(bgHex))
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

describe("Round 5 Overlay non-UI contracts", () => {
  test("O-03: composer drafts persist, serialize, move, and clear uploaded attachments", async () => {
    const sourceKey = composerDraftKey("session", "ses_r5_attach_a")
    const targetKey = composerDraftKey("session", "ses_r5_attach_b")
    const uploaded: ComposerDraftAttachment[] = [
      {
        filename: "spec.md",
        mime: "text/markdown",
        size: 1280,
        url: "/file/att_01",
        kind: "file",
        directory: "/repo-o1",
      },
      {
        filename: "preview.png",
        mime: "image/png",
        size: 2048,
        url: "/file/att_02",
        kind: "file",
        directory: "/repo-o1",
      },
    ]

    setComposerDraft(sourceKey, "Draft with files")
    setComposerDraftAttachments(sourceKey, uploaded)
    expect(composerDraftAttachments(sourceKey)).toEqual(uploaded)

    const reparsed = parseComposerDraftRecords(JSON.stringify(composerDraftStore.drafts))
    expect(reparsed[sourceKey]?.attachments).toEqual(uploaded)
    expect(reparsed[sourceKey]?.text).toBe("Draft with files")

    moveComposerDraft(sourceKey, targetKey)
    expect(composerDraftAttachments(targetKey)).toEqual(uploaded)
    expect(composerDraftText(targetKey)).toBe("Draft with files")

    const revision = captureComposerDraftRevision(targetKey)
    expect(revision?.entry.attachments).toEqual(uploaded)
    await clearComposerDraftRevision(revision!)
    expect(composerDraftAttachments(targetKey)).toEqual([])
    expect(composerDraftText(targetKey)).toBe("")
  })

  test("P-04: adaptive HTML preview injects theme bridge while fixed-palette HTML stays verbatim", () => {
    const adaptive =
      '<!doctype html><style>body{color-scheme:light dark}</style><button>0</button>'
    const fixed = '<!doctype html><style>body{color:#111;background:#fff}</style><p>Fixed</p>'
    const bridged = prepareThemedHtmlSrcdoc(adaptive, "dark")
    expect(bridged).toContain(':root,body{color-scheme:dark !important;}')
    expect(bridged).toContain("opencorvus:theme")
    expect(prepareThemedHtmlSrcdoc(fixed, "dark")).toBe(fixed)
  })

  test("P-05: light terminal ANSI palette satisfies WCAG AA >= 4.5:1 across inset, search match, and selection surfaces", () => {
    const previousDocument = globalThis.document
    const previousGetComputedStyle = globalThis.getComputedStyle
    const styles: Record<string, string> = {
      colorScheme: "light",
      "--surface-inset": "#f1f1f3",
      "--text": "#18181b",
      "--accent": "#1d4ed8",
      "--terminal-selection": "#ceced0",
    }
    let lastFill = "#000000"
    const stubDocument = {
      documentElement: {} as HTMLElement,
      createElement: () => {
        const canvas = { width: 1, height: 1 }
        return {
          ...canvas,
          getContext: () => ({
            canvas,
            clearRect: () => {},
            fillRect: () => {},
            get fillStyle() {
              return lastFill
            },
            set fillStyle(value: string) {
              lastFill = value
            },
            getImageData: () => {
              const [r, g, b] = hexToRgb(lastFill)
              return { data: new Uint8ClampedArray([r, g, b, 255]) }
            },
          }),
        }
      },
    } as unknown as Document
    const stubComputedStyle = () =>
      ({
        colorScheme: styles.colorScheme,
        getPropertyValue: (token: string) => styles[token] ?? "",
      }) as unknown as CSSStyleDeclaration

    Object.defineProperty(globalThis, "document", { value: stubDocument, configurable: true, writable: true })
    Object.defineProperty(globalThis, "getComputedStyle", { value: stubComputedStyle, configurable: true, writable: true })
    try {
      const theme = resolveTerminalTheme({} as HTMLElement)
      const ansiKeys = [
        "black",
        "red",
        "green",
        "yellow",
        "blue",
        "magenta",
        "cyan",
        "white",
        "brightBlack",
        "brightRed",
        "brightGreen",
        "brightYellow",
        "brightBlue",
        "brightMagenta",
        "brightCyan",
        "brightWhite",
      ] as const
      const lightSurfaces = [
        { name: "surface-inset", hex: "#f1f1f3" },
        { name: "search-match", hex: "#e9dfdb" },
        { name: "selection", hex: "#ceced0" },
      ] as const
      for (const key of ansiKeys) {
        const fg = theme[key]
        for (const surface of lightSurfaces) {
          const ratio = contrastRatio(fg, surface.hex)
          expect(ratio).toBeGreaterThanOrEqual(4.5)
        }
      }
    } finally {
      Object.defineProperty(globalThis, "document", { value: previousDocument, configurable: true, writable: true })
      Object.defineProperty(globalThis, "getComputedStyle", {
        value: previousGetComputedStyle,
        configurable: true,
        writable: true,
      })
    }
  })

  test("P-07: terminal input queue delivers live writes and drops stale queued input after resetInput or exit", async () => {
    const delivered: string[] = []
    const previousFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes("/pty/pty_live/input") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body ?? "{}")) as { data?: string }
        if (typeof payload.data === "string") delivered.push(payload.data)
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
      return new Response("unexpected", { status: 500 })
    }) as typeof fetch

    try {
      configure({ serverUrl: "http://127.0.0.1:17885", directory: "/repo-p7" })
      const authority = captureApiAuthority()
      let isRunning = true
      const session = {
        ptyID: "pty_live",
        launchEpoch: 1,
        exited: false,
        directory: "/repo-p7",
        authority,
        title: "PowerShell",
        command: "pwsh",
        args: [],
        cwd: "/repo-p7",
        status: "running" as const,
        pid: 1234,
      }
      const errors: unknown[] = []
      const controller = createTerminalInput({
        activeSession: () => session,
        disposed: () => false,
        running: () => isRunning,
        onError: (error) => errors.push(error),
      })

      controller.enqueueInput("echo ok\r")
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(delivered).toEqual(["echo ok\r"])

      // Queued data cancelled by resetInput before microtask flush settles cleanly with exact delivered log.
      controller.enqueueInput("stale-before-reset\r")
      controller.resetInput()
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(delivered).toEqual(["echo ok\r"])

      // Queued data when PTY transitions to exited before flush also settles cleanly without error.
      controller.enqueueInput("stale-after-exit\r")
      isRunning = false
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect({ delivered, errors }).toEqual({ delivered: ["echo ok\r"], errors: [] })
    } finally {
      globalThis.fetch = previousFetch
    }
  })
})
