import { IN_PROCESS_BASE_URL } from "@/server/in-process-client"
import { runErrorObject } from "../run-error"
import { isRecord } from "@opencorvus-ai/util/is-record"

export async function runRequest<T>(
  operation: string,
  request: Promise<{ data?: T; error?: unknown; response?: Response }>,
): Promise<T> {
  const result = await request
  if (result.error !== undefined || result.response?.ok === false || result.data === undefined) {
    const body = result.error
    const error = runErrorObject(body ?? new Error(`${operation} returned no data`))
    const requestID = result.response?.headers.get("x-opencorvus-request-id") ??
      (isRecord(body) && typeof body.requestID === "string" ? body.requestID : undefined)
    const detail = isRecord(body)
      ? [body.message, body.detail, body.error, isRecord(body.data) && body.data.message]
          .find((value) => typeof value === "string" && value.trim())
      : undefined
    throw {
      name: error.name,
      data: {
        ...error.data,
        operation,
        ...(requestID && !error.data.requestID && { requestID }),
        ...(result.response ? { statusCode: result.response.status } : {}),
        message:
          detail || error.data.message ||
          `${operation} failed${result.response ? `: HTTP ${result.response.status} ${result.response.statusText}` : ""}`,
      },
    }
  }
  return result.data
}

export function inProcessRunClientOptions(directory: string, fetch: typeof globalThis.fetch) {
  return {
    baseUrl: IN_PROCESS_BASE_URL,
    directory,
    fetch,
  }
}
