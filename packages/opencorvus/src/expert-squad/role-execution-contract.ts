/** Project the execution contract required by the worker's runtime role. */
export function roleExecutionContract(baseRole: string) {
  return baseRole === "integrity" ? { execution_contract: "platform_integrity_review" as const } : {}
}
