export type ComposerLocalCommandKind = "goal" | "side" | "fork" | "compact"

export type ComposerCommand =
  | { kind: ComposerLocalCommandKind; text: string }
  | { kind: "slash"; name: string; arguments: string; text: string }
  | { kind: "message"; text: string }

/** Explicit composer commands open local controls or invoke server slash commands before message submission. */
export function parseComposerCommand(input: string): ComposerCommand {
  const text = input.trim()
  const local = /^\/(goal|side|fork|compact)(?:\s+([\s\S]*))?$/.exec(text)
  if (local) {
    return { kind: local[1] as ComposerLocalCommandKind, text: (local[2] || "").trim() }
  }
  const slash = /^\/([^\s/][^\s]*)(?:\s+([\s\S]*))?$/.exec(text)
  if (slash) {
    return {
      kind: "slash",
      name: slash[1]!,
      arguments: (slash[2] || "").trim(),
      text,
    }
  }
  return { kind: "message", text }
}
