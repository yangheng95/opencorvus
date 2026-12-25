export function auditBenchmarkIsolation(
  transcript: unknown,
  input: {
    protectedPaths: string[]
    forbiddenMarkers: string[]
    protectedSecrets?: Array<{ label: string; value: string }>
  },
) {
  const strings: string[] = []
  const collect = (value: unknown) => {
    if (typeof value === "string") {
      strings.push(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) collect(item)
      return
    }
    if (value && typeof value === "object") {
      for (const item of Object.values(value)) collect(item)
    }
  }
  collect(transcript)
  const normalizedStrings = strings.map(normalizeAuditPath)
  const violations = new Set<string>()
  input.protectedPaths.forEach((value, index) => {
    const marker = normalizeAuditPath(value).replace(/\/$/, "")
    if (marker && normalizedStrings.some((text) => containsPathAtBoundary(text, marker))) {
      violations.add(`protected_path_${index + 1}`)
    }
  })
  input.forbiddenMarkers.forEach((value) => {
    const marker = value.toLowerCase()
    if (marker && strings.some((text) => text.toLowerCase().includes(marker))) {
      violations.add(`forbidden_marker:${value}`)
    }
  })
  for (const secret of input.protectedSecrets ?? []) {
    if (secret.value && strings.some((text) => text.includes(secret.value)))
      violations.add(`protected_secret:${secret.label}`)
  }
  return { passed: violations.size === 0, violations: [...violations] }
}

export function normalizeAuditPath(value: string) {
  return value.replace(/[\\/]+/g, "/").toLowerCase()
}

function containsPathAtBoundary(text: string, marker: string) {
  let index = text.indexOf(marker)
  while (index >= 0) {
    const before = index === 0 ? "" : text[index - 1]!
    const afterIndex = index + marker.length
    const after = afterIndex >= text.length ? "" : text[afterIndex]!
    const beforeBoundary = before === "" || !/[a-z0-9_.-]/i.test(before)
    const afterBoundary = after === "" || after === "/" || !/[a-z0-9_.-]/i.test(after)
    if (beforeBoundary && afterBoundary) return true
    index = text.indexOf(marker, index + 1)
  }
  return false
}
