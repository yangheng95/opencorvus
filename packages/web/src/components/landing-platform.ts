// A mobile user agent can also advertise a desktop kernel, or even MacIntel.
export function desktopPlatform(hint: string | undefined, platform: string, userAgent: string, touchPoints: number) {
  const identity = [hint, platform, userAgent].join(" ")
  if (/\b(?:android|iphone|ipad|ipod|ios|ipados|mobile|cros)\b/i.test(identity)) return null

  const value = hint?.trim() || identity
  if (/\b(?:windows|win32|win64|wow64)\b/i.test(value)) return "windows"
  if (/\b(?:macos|macintosh|macintel|mac os x)\b/i.test(value)) return touchPoints > 1 ? null : "macos"
  if (/\blinux\b/i.test(value)) return "linux"
  return null
}
