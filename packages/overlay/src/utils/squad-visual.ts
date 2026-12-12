import type { IconName } from "../components/ui/Icon"

const MONOGRAM_STOP_WORDS = new Set(["and", "of", "the", "for", "in", "on", "to", "a", "an"])

export function squadMarkAccent(_id: string): string {
  return "var(--text-muted)"
}

export function squadMonogram(label: string): string {
  const words = label
    .replace(/[^A-Za-z0-9\u4e00-\u9fff]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word && !MONOGRAM_STOP_WORDS.has(word.toLowerCase()))
  if (words.length >= 2) {
    const first = words[0]
    if (/^[A-Z0-9]{2}$/.test(first)) return first
    return `${first[0]}${words[1][0]}`.toUpperCase()
  }
  const single = words[0] || label.trim()
  return single.slice(0, 2).toUpperCase()
}

export function squadAgentVisual(_agent: {
  id: string
  base_role?: string
}): { icon: IconName; accent: string } {
  return {
    icon: "config-agent-models",
    accent: "var(--text-muted)",
  }
}
