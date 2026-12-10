export namespace Locale {
  function time(input: number): string {
    const date = new Date(input)
    return date.toLocaleTimeString(undefined, { timeStyle: "short" })
  }

  function datetime(input: number): string {
    const date = new Date(input)
    const localTime = time(input)
    const localDate = date.toLocaleDateString()
    return `${localTime} · ${localDate}`
  }

  export function todayTimeOrDateTime(input: number): string {
    const date = new Date(input)
    const now = new Date()
    const isToday =
      date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()

    return isToday ? time(input) : datetime(input)
  }

  export function truncate(str: string, len: number): string {
    if (!Number.isFinite(len)) return len === Number.POSITIVE_INFINITY ? str : ""
    const max = Math.floor(len)
    if (max <= 0) return ""
    const chars = Array.from(str)
    if (chars.length <= max) return str
    if (max === 1) return "…"
    return chars.slice(0, max - 1).join("") + "…"
  }
}
