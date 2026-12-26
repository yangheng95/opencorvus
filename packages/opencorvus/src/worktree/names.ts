import { createHash } from "node:crypto"

const ADJECTIVES = [
  "brave",
  "calm",
  "clever",
  "cosmic",
  "crisp",
  "curious",
  "eager",
  "gentle",
  "glowing",
  "happy",
  "hidden",
  "jolly",
  "kind",
  "lucky",
  "mighty",
  "misty",
  "neon",
  "nimble",
  "playful",
  "proud",
  "quick",
  "quiet",
  "shiny",
  "silent",
  "stellar",
  "sunny",
  "swift",
  "tidy",
  "witty",
] as const

const NOUNS = [
  "cabin",
  "cactus",
  "canyon",
  "circuit",
  "comet",
  "eagle",
  "engine",
  "falcon",
  "forest",
  "garden",
  "harbor",
  "island",
  "knight",
  "lagoon",
  "meadow",
  "moon",
  "mountain",
  "nebula",
  "orchid",
  "otter",
  "panda",
  "pixel",
  "planet",
  "river",
  "rocket",
  "sailor",
  "squid",
  "star",
  "tiger",
  "wizard",
  "wolf",
] as const

function pick<const T extends readonly string[]>(list: T) {
  return list[Math.floor(Math.random() * list.length)]
}

const ASCII_SAFE_WORKTREE_NAME = /^[A-Za-z0-9]+(?:[ _-]+[A-Za-z0-9]+)*$/

export function slug(input: string) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
}

/**
 * Single authoritative normalization for caller-supplied managed worktree names.
 * Preserves plain ASCII slugs verbatim while appending a deterministic SHA-256
 * identity digest whenever Unicode or symbol stripping would otherwise discard
 * identity or collide distinct names onto one checkout.
 */
export function canonicalWorktreeName(input: string): string {
  const normalized = input.normalize("NFC").trim()
  if (!normalized || !/[\p{L}\p{N}]/u.test(normalized)) return ""
  const ascii = slug(normalized)
  if (ASCII_SAFE_WORKTREE_NAME.test(normalized) && ascii) return ascii
  const digest = createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 8)
  return ascii ? `${ascii}-${digest}` : `wt-${digest}`
}

export function shortName(input: string) {
  return slug(input).slice(-8) || "worktree"
}

export function randomName() {
  return `${pick(ADJECTIVES)}-${pick(NOUNS)}`
}
