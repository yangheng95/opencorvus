import { expect, test } from "bun:test"
import { checkThemeContrast, contrastRatio, numericRoleViolations, tokenValues } from "../script/css-token-policy"

test("opaque sRGB contrast uses linear luminance and is independent of color order", () => {
  expect(contrastRatio("#000", "#ffffff")).toBe(21)
  expect(contrastRatio("#123456", "#123456")).toBe(1)
  expect(contrastRatio("#FFF", "#f00")).toBeCloseTo(3.99847677, 7)
  expect(contrastRatio("#ff0000", "#ffffff")).toBeCloseTo(3.99847677, 7)
  expect(contrastRatio("#0a0a0a", "#000")).toBeCloseTo(1.0607054, 7)
})

function palette() {
  return tokenValues(`
    --paper: #fff;
    --ink: #000;
    --text-on-danger: var(--paper);
    --danger-fill: var(--ink);
    --danger-fill-hover: #000;
    --text-muted: var(--ink);
    --surface-inset: var(--paper);
    --dialog-inset: var(--paper);
    --surface-hover: var(--paper);
    --text-on-accent: var(--paper);
    --accent: var(--ink);
    --bad: var(--ink);
    --good: var(--ink);
    --info: var(--ink);
    --surface: var(--paper);
    --surface-elevated: var(--surface);
    --warn: var(--ink);
    --warn-dim: rgb(0 0 0 / 0.1);
    --bad-dim: rgb(0 0 0 / 0.09);
  `)
}

test("the theme policy resolves aliases and measures rest, hover/focus and inset pairs", () => {
  expect(checkThemeContrast("sample", palette())).toEqual([
    { foreground: "--text-on-danger", background: "--danger-fill", ratio: 21 },
    { foreground: "--text-on-danger", background: "--danger-fill-hover", ratio: 21 },
    { foreground: "--text-muted", background: "--surface-inset", ratio: 21 },
    { foreground: "--text-muted", background: "--dialog-inset", ratio: 21 },
    { foreground: "--text-on-accent", background: "--accent", ratio: 21 },
    { foreground: "--text-muted", background: "--surface-hover", ratio: 21 },
    { foreground: "--bad", background: "--surface-inset", ratio: 21 },
    { foreground: "--good", background: "--surface-inset", ratio: 21 },
    { foreground: "--info", background: "--surface-inset", ratio: 21 },
    { foreground: "--bad", background: "8% --bad over --surface-elevated", ratio: expect.closeTo(17.550, 2) },
  ])
})

test("contrast failures identify the theme and pair before display rounding", () => {
  for (const [token, pair, expectedContrast] of [
    ["--danger-fill", "--text-on-danger on --danger-fill", "4.496"],
    ["--danger-fill-hover", "--text-on-danger on --danger-fill-hover", "4.496"],
    ["--text-muted", "--text-muted on --surface-inset", "4.496"],
    ["--dialog-inset", "--text-muted on --dialog-inset", "4.670"],
    ["--accent", "--text-on-accent on --accent", "4.496"],
    ["--info", "--info on --surface-inset", "4.496"],
    ["--bad", "--bad on --surface-inset", "4.496"],
    ["--good", "--good on --surface-inset", "4.496"],
  ] as const) {
    expect(() => checkThemeContrast("sample", palette().set(token, "#777773"))).toThrow(
      `sample: ${pair} has contrast ${expectedContrast}`,
    )
  }
})

test("usage badge contrast rejects an elevated surface too close to the error color", () => {
  expect(() => checkThemeContrast("sample", palette().set("--surface-elevated", "#555")))
    .toThrow("sample: --bad on 8% --bad over --surface-elevated has contrast")
})

test("missing, translucent and cyclic color roles produce explicit policy errors", () => {
  expect(() => checkThemeContrast("light", palette().set("--paper", "var(--missing)"))).toThrow(
    "light: missing color --missing",
  )
  expect(() => checkThemeContrast("light", palette().set("--paper", "#ffffff80"))).toThrow(
    "Expected an opaque sRGB hex color, received #ffffff80",
  )
  expect(() => checkThemeContrast("dark", palette().set("--ink", "var(--danger-fill)"))).toThrow(
    "dark: cyclic color reference --danger-fill -> --ink -> --danger-fill",
  )
})

const weights = new Set([420, 520, 600])

test("numeric roles report declaration lines and values inside at-rules", () => {
  const source = `@media screen {
    .a { z-index: -2 !important; font-weight: 600 }
    .b { z-index: calc(var(--ui-z-raised) + 1); font-weight: 650 }
    .c { --example: "z-index: 9"; z-index: 0 }
  }`
  expect(numericRoleViolations(source, weights)).toEqual([
    { line: 2, property: "z-index", value: "-2" },
    { line: 3, property: "font-weight", value: "650" },
    { line: 4, property: "z-index", value: "0" },
  ])
})

test("only fully library-owned selector lists qualify for a stacking exemption", () => {
  const source = `.msg-artifact-pdf__text-layer { z-index: 0 }
    .msg-artifact-map .maplibregl-marker { z-index: 1; font-weight: 750 }
    .msg-artifact-pdf__annotations, .app { z-index: 2 }
    .msg-artifact-map-legend { z-index: 3 }`
  expect(numericRoleViolations(source, weights)).toEqual([
    { line: 2, property: "font-weight", value: "750" },
    { line: 3, property: "z-index", value: "2" },
    { line: 4, property: "z-index", value: "3" },
  ])
})
