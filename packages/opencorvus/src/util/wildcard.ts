export namespace Wildcard {
  function matchGlob(str: string, pattern: string): boolean {
    let s = 0
    let p = 0
    let starIdx = -1
    let matchIdx = 0

    while (s < str.length) {
      if (p < pattern.length && (pattern[p] === "?" || pattern[p] === str[s])) {
        s++
        p++
      } else if (p < pattern.length && pattern[p] === "*") {
        starIdx = p
        matchIdx = s
        p++
      } else if (starIdx !== -1) {
        p = starIdx + 1
        matchIdx++
        s = matchIdx
      } else {
        return false
      }
    }

    while (p < pattern.length && pattern[p] === "*") {
      p++
    }

    return p === pattern.length
  }

  export function match(str: string, pattern: string) {
    if (pattern === "*") return true
    const rawStr = str ?? ""
    const rawPat = pattern ?? ""
    if (!rawPat.includes("*") && !rawPat.includes("?") && !rawPat.includes("\\") && !rawStr.includes("\\")) {
      return process.platform === "win32" ? rawStr.toLowerCase() === rawPat.toLowerCase() : rawStr === rawPat
    }

    let text = rawStr ? rawStr.replaceAll("\\", "/") : ""
    let pat = rawPat ? rawPat.replaceAll("\\", "/").replace(/\*+/g, "*") : ""

    if (process.platform === "win32") {
      text = text.toLowerCase()
      pat = pat.toLowerCase()
    }

    if (pat === "*") return true

    // If pattern ends with " *" (space + wildcard), make the trailing part optional.
    // This allows "ls *" to match both "ls" and "ls -la".
    if (pat.endsWith(" *")) {
      return matchGlob(text, pat) || matchGlob(text, pat.slice(0, -2))
    }

    return matchGlob(text, pat)
  }
}
