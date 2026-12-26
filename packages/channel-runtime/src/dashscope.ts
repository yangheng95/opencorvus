import fs from "node:fs/promises"
import path from "node:path"
import { isRecord } from "@opencorvus-ai/util/is-record"

const DASHSCOPE_CODING_BASE_URL = "https://coding.dashscope.aliyuncs.com/v1"
const DASHSCOPE_MAINLAND_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"

function dashscopeBaseURL(key: string | undefined) {
  if (key?.startsWith("sk-") && !key?.startsWith("sk-sp-")) return DASHSCOPE_MAINLAND_BASE_URL
  return DASHSCOPE_CODING_BASE_URL
}

async function keyFromAuth(dataDirectory: string) {
  const file = path.join(dataDirectory, "auth.json")
  try {
    const raw = await fs.readFile(file, "utf-8")
    const parsed: unknown = JSON.parse(raw)
    const provider = "alibaba-cn"
    if (!isRecord(parsed)) return { key: undefined, path: file, provider }
    const entry = parsed[provider]
    if (!isRecord(entry) || typeof entry.generation !== "string" || !entry.generation.trim() || !isRecord(entry.info)) {
      return { key: undefined, path: file, provider }
    }
    const { type, key } = entry.info
    if (type !== "api" || typeof key !== "string" || !key.trim()) return { key: undefined, path: file, provider }
    return { key: key.trim(), path: file, provider }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { key: undefined, path: file, provider: "alibaba-cn" }
    }
    throw new Error(`Failed to read canonical OpenCorvus auth file ${file}: ${String(error)}`, { cause: error })
  }
}

export async function applyDashscopeRuntime(dataDirectory: string) {
  const result = await keyFromAuth(dataDirectory)
  return {
    key: result.key,
    authPath: result.path,
    authProvider: result.provider,
    baseURL: dashscopeBaseURL(result.key),
    useCodingPlan: !!result.key?.startsWith("sk-sp-"),
  }
}
