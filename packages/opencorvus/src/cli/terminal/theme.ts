export const profiles = ["auto", "dark", "light", "high-contrast"] as const
export type Profile = (typeof profiles)[number]
export type Palette = { theme?: Profile; depth?: 0 | 4 | 8 | 24; color?: boolean }

// Each swatch has a basic terminal color, an indexed color and a true-color value.
const swatches = {
  cyan: [36, 81, 0x64d9f5, 34, 30, 0x006579, 96],
  blue: [34, 111, 0x91b6ff, 34, 25, 0x154f9e, 94],
  green: [32, 114, 0x86d69a, 32, 28, 0x146539, 92],
  amber: [33, 222, 0xffda86, 33, 130, 0x894509, 93],
  red: [31, 210, 0xff9094, 31, 124, 0xb22134, 91],
  purple: [35, 183, 0xd0afff, 35, 91, 0x7434a5, 95],
  gray: [90, 247, 0x9aa5b5, 30, 240, 0x535e6b, 39],
  rule: [90, 242, 0x657186, 90, 245, 0x818899, 39],
} as const
const roles = {
  accent: "cyan",
  muted: "gray",
  border: "rule",
  userBadge: "cyan",
  assistantBadge: "purple",
  success: "green",
  warn: "amber",
  error: "red",
  codeBorder: "rule",
  codeKeyword: "purple",
  codeString: "green",
  codeComment: "gray",
  codeNumber: "amber",
  codeType: "blue",
  diffAdd: "green",
  diffDel: "red",
  diffHunk: "cyan",
  diffHeader: "blue",
  heading: "cyan",
  link: "blue",
  quote: "gray",
  modeReadOnly: "blue",
  modeAsk: "amber",
  modeAuto: "green",
  modeFull: "red",
} as const
export type Role = keyof typeof roles

export function paletteKey(options: Palette) {
  const theme = options.theme ?? "auto"
  const light = theme === "light" || (theme === "auto" && Number(process.env.COLORFGBG?.split(";").at(-1)) >= 7)
  return {
    theme: theme === "high-contrast" ? theme : light ? "light" : "dark",
    depth: options.color === false ? 0 : (options.depth ?? (options.color ? 4 : 0)),
  } as const
}

export function ansi(options: Palette, role?: Role, attributes: number[] = []) {
  const { depth, theme } = paletteKey(options)
  if (!depth) return ""
  const codes = [...new Set(attributes)]
  if (role) {
    const colors = swatches[roles[role]]
    const light = theme === "light"
    if (theme === "high-contrast") {
      if (!codes.includes(1)) codes.push(1)
      codes.push(colors[6])
    } else if (depth === 4) codes.push(colors[light ? 3 : 0])
    else if (depth === 8) codes.push(38, 5, colors[light ? 4 : 1])
    else {
      const rgb = colors[light ? 5 : 2]
      codes.push(38, 2, rgb >> 16, (rgb >> 8) & 255, rgb & 255)
    }
  }
  return codes.length ? "\x1b[" + codes.join(";") + "m" : ""
}

export function paint(options: Palette, role: Role | undefined, text: string, attributes?: number[]) {
  const open = ansi(options, role, attributes)
  return open && text ? open + text + "\x1b[0m" : text
}
