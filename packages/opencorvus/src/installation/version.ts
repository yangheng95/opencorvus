declare global {
  const OPENCORVUS_VERSION: string
  const OPENCORVUS_CHANNEL: string
}

export const VERSION =
  process.env.OPENCORVUS_VERSION?.trim() || (typeof OPENCORVUS_VERSION === "string" ? OPENCORVUS_VERSION : "local")
export const CHANNEL =
  process.env.OPENCORVUS_CHANNEL?.trim() || (typeof OPENCORVUS_CHANNEL === "string" ? OPENCORVUS_CHANNEL : "local")

export function isLocal() {
  return CHANNEL === "local"
}
