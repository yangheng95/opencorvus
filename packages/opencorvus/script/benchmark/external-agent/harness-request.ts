export function automationBenchToolConfig(socketPath: string) {
  return { socket_path: socketPath }
}

const STOCK_SINGLE_MODEL_BUDGET =
  "You have a budget of ~50 tool-using turns — favor parallel tool calls and avoid duplicate searches."

function removeStockSingleModelBudget(content: string) {
  const index = content.indexOf(STOCK_SINGLE_MODEL_BUDGET)
  if (index < 0) return content
  const before = content.slice(0, index)
  let after = content.slice(index + STOCK_SINGLE_MODEL_BUDGET.length)
  // The frozen sentence is normally surrounded by one separator space. Removing
  // the sentence would create a duplicate separator, so consume only that one
  // newly-adjacent space and preserve every other business-content byte.
  if (before.endsWith(" ") && after.startsWith(" ")) after = after.slice(1)
  return before + after
}

export function automationBenchHarnessRequest(prompt: unknown): string {
  if (!Array.isArray(prompt)) throw new Error("AutomationBench task prompt must be an array")
  let budgetOccurrences = 0
  const messages = prompt.map((item) => {
    if (!item || typeof item !== "object") throw new Error("AutomationBench task prompt contains a non-object message")
    if (typeof item.role !== "string" || typeof item.content !== "string")
      throw new Error("AutomationBench task prompt requires a role and text content")
    const role: string = item.role
    const originalContent: string = item.content
    budgetOccurrences += originalContent.split(STOCK_SINGLE_MODEL_BUDGET).length - 1
    const content = removeStockSingleModelBudget(originalContent)
    return `${role.toUpperCase()}:\n${content}`
  })
  if (budgetOccurrences !== 1) {
    throw new Error(
      `AutomationBench stock single-model budget sentence must occur exactly once, observed ${budgetOccurrences}`,
    )
  }
  const childTaskAuthority = [
    "This is an AutomationBench API-mode evaluation. The simulated business end state is the only scored deliverable.",
    'The visible directive `@skill("automationbench-api")` is mandatory for every child worker that uses the benchmark client: require the real `skill` Tool call before the first client call, then use only the project-local client for benchmark operations. Capability discovery or reading the Skill file does not load it.',
    ...messages,
    "END OF AUTOMATIONBENCH CHILD TASK AUTHORITY.",
  ].join("\n\n")
  return [
    "Mission is the real intake coordinator for this run. Delegate the complete business workflow to child Task work owned by the held Expert Squad; Mission must not execute benchmark operations itself.",
    "A projected worker that calls the benchmark client must load this Skill. Mission and a child Task Orchestrator must not search for, activate, load, or inspect it merely to confirm or pass through the directive. When a coordination or acceptance decision materially depends on client-contract content absent from visible evidence, that coordinator may load the exact named Skill directly without capability discovery.",
    "Use the child-Task authority block at the end of this Message to preserve the benchmark operations, constraints and client Skill directive in every applicable assignment. You may paraphrase and organize each Task request for its assigned scope; preserve exact source values when required by the operation.",
    "The SYSTEM/USER block defines the benchmark outcome. Mission must assign every requested effect across the complete child-Task set. For panel_create_task.request it may author a clear assignment while preserving the intended outcome and constraints. Distinguish implementation guidance from additional user requirements or permissions. Title, selected Squad, structured Artifact authorities, dependencies, and accepted Delivery Slices carry allocation. The full block remains authority context and does not make one child duplicate effects explicitly assigned to a sibling Task.",
    "Reconcile a settled child through the public Mission contract. Use panel_query_task to inspect its current Task observation and deduplicate the exact Orchestrator Message identity with every named session_message identity, split only a unique set larger than eight into consecutive bounded `panel_read_task_message.messages` batches, and continue only from returned `next_messages` while `complete=false`; judge the returned real Orchestrator and workflow-verifier agent texts first. An earlier planning Artifact's stage-local statement that execution had not happened cannot establish a present omission when later concrete execution and verification evidence resolves that statement. Persistent user constraints, authoritative source facts, and contradictions not resolved by later concrete evidence still require independent judgment; recency alone does not make a participant claim true. Judge the business result through the semantics and observable fields of the actual API; independent verification does not require a second API projection for every fact. A current authoritative operational record with concrete rules for the exact action is applicable guidance regardless of its title. Compare final-state rules with the final destination; process, approval, historical, referenced-policy, incomplete-coverage, and conflicting-authority rules require their own applicable evidence. Do not require the destination to echo an already covered source policy or invent a separately titled policy requirement. Resume only for a new evidence-backed acceptance gap derived from the original request and completely read canonical evidence, with a newly available source or authorized supported correction that can change the unmet business result. A child omission does not prevent Mission from identifying such a gap; a product API that lacks a separate proof field and already exhausted discovery are truthful limitations rather than reasons to repeat work.",
    "Do not ask the operator a question, do not modify product files, and do not replace benchmark operations with a prose report.",
    "OpenCorvus is the evaluated multi-Agent harness. Tool, model, Agent, retry, and concurrent call counts are measured without a stock single-model turn budget.",
    childTaskAuthority,
  ].join("\n\n")
}
