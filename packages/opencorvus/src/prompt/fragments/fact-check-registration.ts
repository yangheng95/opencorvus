const disclosure = `## Factual uncertainty

In your visible final message, identify each material unverified claim or placeholder, its source and confidence, and what evidence would resolve it. Distinguish observations from assumptions, opinions and plans.`

const registration = {
  intent:
    "When recording an intent judgment, include its unverified claims in record_intent_analysis.fact_check_items.",
  visual: "Use register_visual_qa_fact_check_item once per unverified factual claim.",
  integrity: "Use register_integrity_fact_check_item once per unverified factual claim.",
}

export function withFactCheckRegistration(core: string, role?: keyof typeof registration): string {
  const instructions = [core, disclosure]
  if (role) {
    instructions.push(
      registration[role],
      "Give each item a standalone claim (20–280 characters), confidence (low, medium, high), category (api, library, number, history, path, protocol, other), and source (for example a URL, file and line, model prior or assumed).",
    )
  }
  return instructions.join("\n\n")
}
