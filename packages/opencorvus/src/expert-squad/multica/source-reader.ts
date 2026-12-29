import { mapBounded } from "@/util/queue"
import { EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS } from "@opencorvus-ai/sdk/expert-squad-package-contract"
import {
  REQUEST_INACTIVITY_MS,
  RESPONSE_BYTE_LIMIT,
  configServerURL,
  SOURCE_CONTRACT,
  SOURCE_AGENT_LIMIT,
  SOURCE_SKILL_LIMIT,
} from "./identity"
import {
  type MulticaConfig,
  type MulticaSquadMember,
  UUID,
  MulticaSquadMemberSchema,
  type MulticaSnapshot,
  MulticaSquadSchema,
  MulticaAgentSchema,
  MulticaSkillSchema,
} from "./contracts"
import z from "zod"

export class MulticaResourceLimitError extends Error {
  constructor(
    readonly resource: "response" | "snapshot",
    readonly limit: number,
  ) {
    super(`Multica ${resource} exceeds ${limit} bytes`)
    this.name = "MulticaResourceLimitError"
  }
}

// One owner per catalog or snapshot. Stages are sequential, with bounded
// parallelism within each stage and cancellation shared by every response.
export class RetrievalBudget {
  private readonly controller = new AbortController()
  private bytes = 0
  private responses = 0

  constructor(private readonly limit: number = EXPERT_SQUAD_ARCHIVE_IMPORT_LIMITS.totalUnpackedBytes) {}

  get signal() {
    return this.controller.signal
  }
  get receipt() {
    return { bytes: this.bytes, responses: this.responses }
  }

  charge(bytes: number, responseBytes: number) {
    if (responseBytes > RESPONSE_BYTE_LIMIT) throw new MulticaResourceLimitError("response", RESPONSE_BYTE_LIMIT)
    if (this.bytes + bytes > this.limit) throw new MulticaResourceLimitError("snapshot", this.limit)
    this.bytes += bytes
  }

  complete() {
    this.responses++
  }

  map<T, R>(items: readonly T[], read: (item: T) => Promise<R>) {
    return mapBounded(items, 4, async (item) => {
      this.signal.throwIfAborted()
      try {
        return await read(item)
      } catch (error) {
        this.controller.abort(error)
        throw this.signal.reason
      }
    })
  }
}

async function readResponseWithInactivityLimit(
  response: Response,
  requestURL: string,
  controller: AbortController,
  budget: RetrievalBudget,
): Promise<string> {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let output = ""
  while (true) {
    const next = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        controller.abort(`Multica response inactive for ${REQUEST_INACTIVITY_MS}ms`)
        reject(new Error(`Multica response inactive for ${REQUEST_INACTIVITY_MS}ms: ${requestURL}`))
      }, REQUEST_INACTIVITY_MS)
      void reader.read().then(
        (result) => {
          clearTimeout(timeout)
          resolve(result)
        },
        (error) => {
          clearTimeout(timeout)
          reject(error)
        },
      )
    })
    if (next.done) break
    total += next.value.byteLength
    try {
      budget.charge(next.value.byteLength, total)
    } catch (error) {
      controller.abort(error)
      throw error
    }
    output += decoder.decode(next.value, { stream: true })
  }
  output += decoder.decode()
  budget.complete()
  return output
}

export async function requestJSON<T>(
  budget: RetrievalBudget,
  input: { config: MulticaConfig; pathname: string; schema: z.ZodType<T> },
): Promise<T> {
  const server = configServerURL(input.config.server_url)
  const url = new URL(input.pathname, server)
  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined = setTimeout(
    () => controller.abort(`Multica request inactive for ${REQUEST_INACTIVITY_MS}ms`),
    REQUEST_INACTIVITY_MS,
  )
  let response: Response
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${input.config.token}`,
        "X-Workspace-ID": input.config.workspace_id,
      },
      signal: AbortSignal.any([controller.signal, budget.signal]),
    })
    clearTimeout(timeout)
    timeout = undefined
  } catch (error) {
    throw new Error(
      `Multica request failed for ${url.origin}${url.pathname}: ${error instanceof Error ? error.message : String(error)}`,
    )
  } finally {
    if (timeout) clearTimeout(timeout)
  }
  const text = await readResponseWithInactivityLimit(response, `${url.origin}${url.pathname}`, controller, budget)
  if (!response.ok) {
    const detail = text.replaceAll(input.config.token, "[redacted]").trim().slice(0, 2_000)
    throw new Error(`Multica request ${url.pathname} failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `Multica request ${url.pathname} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const parsed = input.schema.safeParse(json)
  if (!parsed.success) {
    throw new Error(`Multica ${SOURCE_CONTRACT} response mismatch for ${url.pathname}: ${parsed.error.message}`)
  }
  return parsed.data
}

function assertSourceLimit(label: string, count: number, limit: number) {
  if (count > limit) throw new Error(`Multica ${label} count ${count} exceeds import limit ${limit}`)
}

export function uniqueByID<T extends { id: string }>(values: T[], label: string): T[] {
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value.id)) throw new Error(`Multica ${label} repeats id ${value.id}`)
    seen.add(value.id)
  }
  return values
}

export function safeSupportingFilePath(value: string): boolean {
  const normalized = value.replaceAll("\\", "/")
  if (
    value !== normalized ||
    !normalized ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.includes(":")
  ) {
    return false
  }
  return normalized.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
}

export async function loadSquadMembers(
  budget: RetrievalBudget,
  config: MulticaConfig,
  squadID: string,
): Promise<MulticaSquadMember[]> {
  const parsedSquadID = UUID.parse(squadID)
  const members = uniqueByID(
    await requestJSON(budget, {
      config,
      pathname: `/api/squads/${encodeURIComponent(parsedSquadID)}/members`,
      schema: z.array(MulticaSquadMemberSchema),
    }),
    "squad member",
  )
  for (const member of members) {
    if (member.squad_id !== parsedSquadID) {
      throw new Error(`Multica squad member ${member.id} belongs to squad ${member.squad_id}, not ${parsedSquadID}`)
    }
  }
  return members.sort((left, right) => left.id.localeCompare(right.id))
}

export async function loadSnapshot(
  config: MulticaConfig,
  squadID: string,
  budget = new RetrievalBudget(),
): Promise<MulticaSnapshot> {
  const parsedSquadID = UUID.parse(squadID)
  const squad = await requestJSON(budget, {
    config,
    pathname: `/api/squads/${encodeURIComponent(parsedSquadID)}`,
    schema: MulticaSquadSchema,
  })
  if (squad.id !== parsedSquadID) {
    throw new Error(`Multica squad endpoint ${parsedSquadID} returned squad ${squad.id}`)
  }
  const members = await loadSquadMembers(budget, config, parsedSquadID)
  const agentIDs = [
    ...new Set(members.filter((member) => member.member_type === "agent").map((member) => member.member_id)),
  ]
  assertSourceLimit("agent", agentIDs.length, SOURCE_AGENT_LIMIT)
  const agents = uniqueByID(
    await budget.map(agentIDs, async (agentID) => {
      const agent = await requestJSON(budget, {
        config,
        pathname: `/api/agents/${encodeURIComponent(agentID)}`,
        schema: MulticaAgentSchema,
      })
      if (agent.id !== agentID) throw new Error(`Multica agent endpoint ${agentID} returned agent ${agent.id}`)
      return agent
    }),
    "agent",
  ).sort((left, right) => left.id.localeCompare(right.id))
  const skillIDs = [
    ...new Set(agents.flatMap((agent) => agent.skills.filter((skill) => skill.enabled).map((skill) => skill.id))),
  ]
  assertSourceLimit("skill", skillIDs.length, SOURCE_SKILL_LIMIT)
  const skills = uniqueByID(
    await budget.map(skillIDs, async (skillID) => {
      const skill = await requestJSON(budget, {
        config,
        pathname: `/api/skills/${encodeURIComponent(skillID)}`,
        schema: MulticaSkillSchema,
      })
      if (skill.id !== skillID) throw new Error(`Multica skill endpoint ${skillID} returned skill ${skill.id}`)
      return skill
    }),
    "skill",
  ).sort((left, right) => left.id.localeCompare(right.id))
  return {
    config,
    retrieval: budget.receipt,
    squad,
    members,
    agents,
    skills,
  }
}
