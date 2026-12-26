import z from "zod"
import { feishuVerificationError, type ChannelName } from "./channel-contracts"
import { ChannelCatalog } from "./catalog"

export const weComAgentId = z.string().trim().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive())
export const weComAgentIdError = "WeCom agentId must be a positive integer"

export function channelInfo(id: ChannelName) {
  const result = ChannelCatalog.find((item) => item.id === id)
  if (!result) throw new Error(`Unknown channel: ${id}`)
  return result
}

export function channelRequiredFields(id: ChannelName) {
  return channelInfo(id).fields.filter((field) => field.required && field.env)
}

export function buildChannelSchema(id: ChannelName, ref: string) {
  const shape = Object.fromEntries(
    channelInfo(id).fields.map((field) => [
      field.key,
      field.type === "boolean"
        ? z.boolean().optional().describe(field.description)
        : z.string().optional().describe(field.description),
    ]),
  ) as Record<string, z.ZodTypeAny>
  return z.object(shape).strict().meta({ ref })
}

function text(...values: Array<unknown>) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

export function resolveChannel(
  id: ChannelName,
  raw: Record<string, unknown> | undefined,
  env: Record<string, string | undefined> = process.env,
) {
  const info = channelInfo(id)
  const values = info.fields.reduce<Record<string, string | undefined>>((acc, field) => {
    if (!field.env) return acc
    const configured = raw?.[field.key]
    // A supplied port, including blank input, must reach adapter validation.
    if (field.key === "webhookPort") {
      acc[field.key] = configured === undefined ? env[field.env] : String(configured)
      return acc
    }
    acc[field.key] =
      field.type === "boolean" && typeof configured === "boolean"
        ? String(configured)
        : text(configured, env[field.env])
    return acc
  }, {})
  const enabled = raw?.enabled !== false
  const portText = values.webhookPort?.trim()
  const invalidPort = portText !== undefined && (!/^\d+$/.test(portText) || Number(portText) > 65535)
  const required = channelRequiredFields(id)
  const complete = required.length > 0 && required.every((field) => values[field.key])
  const partial = Object.values(values).some((value) => value !== undefined)
  const diagnostic =
    enabled && invalidPort
      ? {
          code: "invalid_webhook_port" as const,
          channel: id,
          message: `Channel ${id} webhookPort must be an integer from 0 to 65535.`,
        }
      : enabled && id === "wecom" && values.agentId !== undefined && !weComAgentId.safeParse(values.agentId).success
        ? { code: "invalid_configuration" as const, channel: id, message: weComAgentIdError }
        : enabled && id === "feishu" && partial && !values.verificationToken
          ? { code: "invalid_configuration" as const, channel: id, message: feishuVerificationError }
          : undefined
  const status = !enabled
    ? "disabled"
    : diagnostic
      ? "partial"
      : complete
        ? "configured"
        : partial
          ? "partial"
          : "missing"
  return {
    enabled,
    values,
    status,
    diagnostic,
    port: !invalidPort && portText !== undefined ? Number(portText) : undefined,
  } as const
}

export const channelState = resolveChannel

export function channelEnv(
  id: ChannelName,
  raw: Record<string, unknown> | undefined,
  env: Record<string, string | undefined> = process.env,
) {
  const info = channelInfo(id)
  const resolved = channelState(id, raw, env)
  if (!resolved.enabled || (resolved.status !== "configured" && !resolved.diagnostic)) return
  return info.fields.reduce<Record<string, string>>((acc, field) => {
    if (!field.env) return acc
    const value = resolved.values[field.key]
    if (value === undefined) return acc
    acc[field.env] = value
    return acc
  }, {})
}
