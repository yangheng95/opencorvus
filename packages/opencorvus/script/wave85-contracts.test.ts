import { expect, test } from "bun:test"
import {
  CredentialRedactor,
  inspectProviderBody,
  parseProviderFile,
  CopiedOAuthRefreshForbiddenError,
  UnsupportedProviderAuditBodyError,
  CopiedOAuthCredentialExpiredError,
} from "./real-provider-audit"
import {
  auditInstalledRestrictedShell,
  AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256,
} from "./benchmark/external-agent/batch-plan"
import { renderApiReferences } from "./docs/render-api-md"

test("copied access checks every request representation before transport", async () => {
  const authority = { copiedOAuthExpiresAt: Date.now() + 60000 }
  const url = "https://example.invalid/token"
  const form = "grant_type=refresh_token"
  const bytes = new Uint8Array(new TextEncoder().encode(form))
  for (const body of [
    form,
    new URLSearchParams(form),
    bytes,
    bytes.buffer,
    JSON.stringify({ grant_type: "refresh_token" }),
  ]) {
    await expect(inspectProviderBody(url, { body }, authority)).rejects.toBeInstanceOf(CopiedOAuthRefreshForbiddenError)
  }
  const request = new Request(url, { method: "POST", body: new URLSearchParams(form) })
  await expect(inspectProviderBody(request, undefined, authority)).rejects.toBeInstanceOf(
    CopiedOAuthRefreshForbiddenError,
  )
  expect(await request.text()).toBe(form)
  await expect(inspectProviderBody(url, { body: new FormData() }, authority)).rejects.toBeInstanceOf(
    UnsupportedProviderAuditBodyError,
  )
  await expect(inspectProviderBody(url, {}, { copiedOAuthExpiresAt: 1 })).rejects.toBeInstanceOf(
    CopiedOAuthCredentialExpiredError,
  )
  const parsed = { model: "synthetic", stream: true }
  const body = JSON.stringify(parsed)
  expect(await inspectProviderBody(url, { body }, authority)).toEqual({ body, parsed })
})

test("saved credentials produce safe parser errors and value-level JSON redaction", () => {
  const redactor = new CredentialRedactor()
  const key = 'synthetic"\nkey'
  for (const name of ["auth.json", "models.json"] as const)
    expect(() => parseProviderFile("{" + key, name)).toThrow(new Error("Invalid Provider JSON in " + name))
  redactor.collectSavedAuth({ sample: { generation: crypto.randomUUID(), info: { type: "api", key } } })
  expect(JSON.parse(redactor.serialize({ message: key, total: 12 }))).toEqual({ message: "[REDACTED]", total: 12 })
})

test("installed shell observations match each manifest's sealed profile", () => {
  const installed = { base: AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256, extended: "b".repeat(64) }
  const inspect = (caseIndex: number, manifestWrapperSHA256: string) =>
    auditInstalledRestrictedShell({ caseIndex, manifestWrapperSHA256, installed, extendedCount: 100 })
  expect(inspect(50, installed.base)).toMatchObject({ authority: "base", passed: true })
  expect(inspect(51, installed.extended)).toMatchObject({ authority: "extended", passed: true })
  expect(inspect(51, "c".repeat(64)).violations).toEqual(["restricted_shell_executable_integrity_mismatch"])
})

test("both API references publish the required query contract for each operation", async () => {
  const spec = await Bun.file(new URL("../../sdk/openapi.json", import.meta.url)).json()
  const { en, zh } = renderApiReferences(spec)
  const paths: Record<
    string,
    Record<string, { operationId: string; parameters?: Array<{ in: string; required?: boolean; name: string }> }>
  > = spec.paths
  const quote = (field: string) => String.fromCharCode(96) + field + String.fromCharCode(96)
  for (const operation of Object.values(paths).flatMap((route) => Object.values(route))) {
    const fields = operation.parameters
      ?.filter((param) => param.in === "query" && param.required)
      .map((param) => quote(param.name))
    if (!fields?.length) continue
    for (const [text, label] of [
      [en, "Required query parameters"],
      [zh, "必填查询参数"],
    ] as const) {
      const row = text.split("\n").find((line) => line.endsWith(quote(operation.operationId) + " |"))
      expect(row).toContain(label + " " + fields.join(", "))
    }
  }
})
