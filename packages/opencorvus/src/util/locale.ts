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
    if (len <= 0) return ""
    if (str.length <= len) return str
    if (len === 1) return "…"
    return str.slice(0, len - 1) + "…"
  }
}
