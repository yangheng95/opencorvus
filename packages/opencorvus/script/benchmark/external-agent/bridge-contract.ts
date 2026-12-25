import z from "zod"

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const counter = z.number().int().nonnegative()
export const BridgeTask = z.object({
  domain: z.string(),
  task: z.string(),
  prompt: z.unknown(),
  example_id: z.union([z.string(), z.number()]),
  distribution_version: z.string(),
  package_tree_sha256: digest,
  task_contract_schema: z.string(),
  task_contract_sha256: digest,
  initial_world_sha256: digest,
})
export const BridgeReady = BridgeTask.pick({
  example_id: true,
  distribution_version: true,
  package_tree_sha256: true,
  task_contract_schema: true,
  task_contract_sha256: true,
  initial_world_sha256: true,
}).extend({
  event: z.literal("ready"),
  port: z.number().int().positive(),
  agent_uid: counter,
  tool_transport: z.literal("unix_socket_uid_scoped"),
})
export const BridgeScore = z.object({
  scorer_state_schema: z.literal(2),
  partial_credit: z.number(),
  task_completed_correctly: z.number(),
  assertion_results: z.array(z.looseObject({})),
  transient_assertion_state: z.looseObject({ google_sheets_updated_row_keys: z.string().array() }),
  end_state_sha256: digest,
  final_world_sha256: digest,
  tool_calls: counter,
  tool_attempts: counter,
  tool_succeeded: counter,
  tool_failed: counter,
  max_in_flight_stateless: counter,
})
export const BridgeHealth = z.object({ ok: z.literal(true) })
