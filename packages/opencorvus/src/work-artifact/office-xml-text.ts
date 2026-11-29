import z from "zod"

/** XML 1.0 characters; PowerPoint text also supports the native VT soft-break protocol. */
export function officeXmlText(options: { allowSoftBreak?: boolean } = {}) {
  return z.string().refine(
    (value) => {
      for (const character of value) {
        const point = character.codePointAt(0)!
        if (
          point === 0x09 ||
          point === 0x0a ||
          point === 0x0d ||
          (options.allowSoftBreak && point === 0x0b) ||
          (point >= 0x20 && point <= 0xd7ff) ||
          (point >= 0xe000 && point <= 0xfffd) ||
          (point >= 0x10000 && point <= 0x10ffff)
        )
          continue
        return false
      }
      return true
    },
    options.allowSoftBreak
      ? "text must use valid XML characters or native soft breaks"
      : "text must use valid XML characters",
  )
}
