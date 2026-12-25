import z from "zod"
import { CredentialRedactor, selectedCredential, parseProviderFile } from "../../real-provider-audit"
import { queryAllFinalized } from "../../../src/storage/sqlite-statement"
import fs from "node:fs/promises"
import path from "node:path"
import { Database as SQLite } from "bun:sqlite"
import { sourceAuthSecretLeaves, type ProviderUsageRow } from "./contract"
import { type Arguments } from "./trial-input"

export const redactor = new CredentialRedactor()

export async function verifySourceProjection(input: Pick<Arguments, "model" | "sourceData">) {
  const authPath = path.join(input.sourceData, "auth.json")
  const modelsPath = path.join(input.sourceData, "models.json")
  const [authRaw, modelsRaw] = await Promise.all([fs.readFile(authPath, "utf8"), fs.readFile(modelsPath, "utf8")])
  const auth = parseProviderFile(authRaw, "auth.json")
  const models = z
    .record(z.string(), z.looseObject({ models: z.record(z.string(), z.looseObject({})).optional() }))
    .safeParse(parseProviderFile(modelsRaw, "models.json"))
  if (!models.success) throw new Error("Invalid Provider catalog in models.json")
  const slash = input.model.indexOf("/")
  if (slash < 1) throw new Error(`Model must use provider/model form: ${input.model}`)
  const providerID = input.model.slice(0, slash)
  const modelID = input.model.slice(slash + 1)
  const credential = selectedCredential(auth, providerID, redactor)
  if (!models.data[providerID]?.models?.[modelID])
    throw new Error(`Source models.json does not project exact model ${input.model}`)
  const protectedSecrets = sourceAuthSecretLeaves(auth)
  if (protectedSecrets.length === 0)
    throw new Error("Source auth.json did not contain a recognized non-empty credential leaf")
  return {
    authPath,
    modelsPath,
    providerID,
    modelID,
    protectedSecrets,
    credentialKind: credential.type,
    copiedOAuthExpiresAt: credential.type === "oauth" ? credential.expires : undefined,
  }
}

/** Redaction is defence in depth: these tables carry identities and counters rather than Provider
 *  credentials, but the same secret leaves the transcript audit uses are stripped before sealing. */
export function ledgerRows(databasePath: string, preflightSessionID: string): ProviderUsageRow[] {
  const db = new SQLite(databasePath, { readonly: true })
  try {
    return queryAllFinalized<ProviderUsageRow>(
      db,
      `SELECT id, occurred_at, provider_id, model_id, purpose,
                input_tokens, output_tokens, reasoning_tokens,
                cache_read_tokens, cache_write_tokens, total_tokens,
                cost_usd, billing_status, session_id, agent_id
         FROM provider_usage_event
         WHERE purpose <> 'provider-connectivity'
         ORDER BY occurred_at ASC, id ASC`,
    ).filter((row) => row.session_id !== preflightSessionID)
  } finally {
    db.close()
  }
}
