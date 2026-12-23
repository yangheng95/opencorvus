import { openai, type OpenAIComputerAction, type OpenAIComputerSafetyCheck } from "@ai-sdk/openai"
import { asSchema, type Tool } from "ai"
import z from "zod"

export const COMPUTER_TOOL = "computer_act"
export const COMPUTER_PROVIDER_ID = "openai.computer"
export const COMPUTER_PROTOCOL = "openai-responses.computer.v1"

export function computerDeclaration() {
  const { execute: _execute, ...declaration } = openai.tools.computer()
  return declaration
}

export function isComputerDeclaration(tool?: Pick<Tool, "type"> & { id?: string }) {
  return tool?.type === "provider" && tool.id === COMPUTER_PROVIDER_ID
}

export type ComputerSafetyCheck = OpenAIComputerSafetyCheck
export type NativeComputerAction = OpenAIComputerAction
const safetyCheck = z.strictObject({
  id: z.string().min(1),
  code: z.string().optional(),
  message: z.string().optional(),
})
export const computerSafetyChecks = z
  .array(safetyCheck)
  .refine(
    (checks) => new Set(checks.map((check) => check.id)).size === checks.length,
    "Duplicate computer safety check ID",
  )

const identity = z.string().min(1)
const target = z.strictObject({
  desktopSessionId: identity,
  controlId: identity,
  observationId: identity.nullable(),
  scope: z.enum(["desktop", "window"]),
  pid: z.number().int().positive().optional(),
  windowId: identity.optional(),
})
export type ComputerTarget = Readonly<z.infer<typeof target>>
const binding = z.strictObject({
  protocol: z.literal(COMPUTER_PROTOCOL),
  providerToolId: z.literal(COMPUTER_PROVIDER_ID),
  callId: identity,
  itemId: identity,
  target: target.nullable(),
})
export type ComputerBinding = Readonly<z.infer<typeof binding>>
export type ComputerCall = ComputerBinding & {
  actions: NativeComputerAction[]
  pendingSafetyChecks: ComputerSafetyCheck[]
  status: "completed"
}

export function computerRequestMetadata(callId: string, providerMetadata: unknown, target: ComputerTarget | null) {
  const metadata = z.looseObject({ openai: z.looseObject({ itemId: identity }) }).parse(providerMetadata)
  return {
    ...metadata,
    computerBinding: binding.parse({
      protocol: COMPUTER_PROTOCOL,
      providerToolId: COMPUTER_PROVIDER_ID,
      callId,
      itemId: metadata.openai.itemId,
      target,
    }),
  }
}

export function computerBinding(tool: string, callId: string, metadata?: Record<string, unknown>) {
  if (tool !== COMPUTER_TOOL || metadata?.computerBinding === undefined) return
  const fact = binding.parse(metadata.computerBinding)
  if (fact.callId !== callId || fact.itemId !== (metadata.openai as { itemId?: unknown })?.itemId) {
    throw new Error("Computer call identity disagrees with its immutable request")
  }
  return fact
}

const inputSchema = asSchema(computerDeclaration().inputSchema)

export async function parseComputerCall(fact: ComputerBinding, input: unknown): Promise<ComputerCall> {
  const result = await inputSchema.validate!(input)
  if (!result.success) throw result.error
  const { status, actions, pendingSafetyChecks } = result.value
  if (status !== "completed" || !actions.length) throw new Error("Incomplete computer call")
  return { ...fact, status, actions, pendingSafetyChecks: computerSafetyChecks.parse(pendingSafetyChecks) }
}

export function computerOutput(imageUrl: string, approvedChecks: ComputerSafetyCheck[]) {
  if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]/.test(imageUrl))
    throw new Error("Invalid computer screenshot")
  const checks = computerSafetyChecks.parse(approvedChecks)
  return {
    type: "json" as const,
    value: {
      output: { type: "computer_screenshot" as const, imageUrl, detail: "original" as const },
      ...(checks.length ? { acknowledgedSafetyChecks: checks } : {}),
    },
  }
}

export function isComputerOutput(output: unknown): output is ReturnType<typeof computerOutput> {
  const candidate = output as Partial<ReturnType<typeof computerOutput>> | undefined
  const shot = candidate?.value?.output
  const checks = candidate?.value?.acknowledgedSafetyChecks
  return (
    candidate?.type === "json" &&
    shot?.type === "computer_screenshot" &&
    shot.detail === "original" &&
    typeof shot.imageUrl === "string" &&
    shot.imageUrl.startsWith("data:image/") &&
    (checks === undefined || Array.isArray(checks))
  )
}
