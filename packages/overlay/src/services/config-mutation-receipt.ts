import type { ConfigGetResponse } from "@opencorvus-ai/sdk"

export type ConfigSnapshot = ConfigGetResponse & Record<string, unknown>

export interface ConfigMutationReceipt {
  name: "GlobalConfigCommittedReconcileError" | "ProjectConfigCommittedReconcileError"
  data: {
    committed: true
    message: string
    config: ConfigSnapshot
    failures: string[]
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isConfigMutationReceipt(value: unknown): value is ConfigMutationReceipt {
  if (!isRecord(value)) return false
  if (value.name !== "GlobalConfigCommittedReconcileError" && value.name !== "ProjectConfigCommittedReconcileError")
    return false
  const data = value.data
  return isRecord(data) &&
    data.committed === true &&
    typeof data.message === "string" &&
    isRecord(data.config) &&
    Array.isArray(data.failures) &&
    data.failures.every((failure) => typeof failure === "string")
}

/** Read the complete envelope emitted by Config.committedMutationReceipt. */
export function readConfigMutationReceipt(value: unknown): ConfigMutationReceipt | undefined {
  return isConfigMutationReceipt(value) ? value : undefined
}

/** Keep the committed configuration exclusively in the business receipt. */
export function configMutationReceiptDiagnostic(receipt: ConfigMutationReceipt) {
  return {
    name: receipt.name,
    data: {
      committed: true as const,
      message: receipt.data.message,
      failures: receipt.data.failures,
    },
  }
}
