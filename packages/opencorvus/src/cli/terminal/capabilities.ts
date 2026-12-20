export type ColorPolicy = "auto" | "always" | "never"
type Stream = { isTTY?: boolean; columns?: number; rows?: number }
type Env = Record<string, string | undefined>

export function dimensions(stream: Stream) {
  return {
    width: stream.columns && stream.columns > 0 ? stream.columns : 80,
    height: stream.rows && stream.rows > 0 ? stream.rows : 24,
  }
}

export function capabilities(stream: Stream, policy: ColorPolicy = "auto", env: Env = process.env) {
  const tty = Boolean(stream.isTTY)
  const interactive = tty && env.TERM !== "dumb"
  const force = env.FORCE_COLOR
  const color =
    !env.NO_COLOR &&
    env.TERM !== "dumb" &&
    (policy === "always" || (policy === "auto" && force !== "0" && (force !== undefined || interactive)))
  const depth = !color
    ? 0
    : force === "3" || /truecolor|24bit/i.test(env.COLORTERM ?? "")
      ? 24
      : force === "2" || env.TERM?.includes("256color")
        ? 8
        : 4
  const name = env.TERM_PROGRAM ?? ""
  const modern = Boolean(env.WT_SESSION || env.KITTY_WINDOW_ID || /iTerm|WezTerm|vscode|ghostty/i.test(name))
  const rich = interactive && color
  return {
    tty,
    color,
    depth: depth as 0 | 4 | 8 | 24,
    bell: interactive && env.OPENCORVUS_CLI_BELL !== "0",
    title: interactive && env.OPENCORVUS_CLI_TITLE !== "0",
    ...dimensions(stream),
    keyboardProtocol:
      interactive &&
      Boolean(
        env.WT_SESSION ||
          env.KITTY_WINDOW_ID ||
          /kitty|foot|ghostty|WezTerm|iTerm|Windows_Terminal/i.test([env.TERM, name].join(" ")),
      ),
    synchronized: interactive && (modern || /kitty|foot|alacritty/.test(env.TERM ?? "")),
    hyperlinks: rich && (modern || Number(env.VTE_VERSION) >= 5000),
    progress: rich && Boolean(env.WT_SESSION || env.ConEmuANSI === "ON" || name === "WezTerm"),
  }
}

export type Terminal = ReturnType<typeof capabilities>
