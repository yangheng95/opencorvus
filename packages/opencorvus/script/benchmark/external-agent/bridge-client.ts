import z from "zod"
import { BridgeReady, BridgeHealth, type BridgeScore } from "./bridge-contract"
import { parseRequiredJsonResponse } from "./operation"
import { decodeBenchmarkEvents } from "./event-record"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { awaitBenchmarkOperationDeadline } from "./contract"
import {
  type Arguments,
  type FrozenCase,
  SCRIPT_DIRECTORY,
  AUTOMATIONBENCH_VERSION,
  AUTOMATIONBENCH_PACKAGE_TREE_SHA256,
} from "./trial-input"
import { redactor } from "./trial-provider"

export async function readJSONLines(file: string, mode: "sealed" | "live" = "sealed") {
  return decodeBenchmarkEvents(await fs.readFile(file, "utf8"), mode)
}

export async function startAutomationBenchBridge(
  input: Arguments,
  frozenCase: FrozenCase,
  eventsPath: string,
  initialWorldPath: string,
  finalWorldPath: string,
  toolSocketPath: string,
  agentUID: number,
  signal: AbortSignal,
) {
  const adminToken = crypto.randomBytes(24).toString("hex")
  redactor.collect({ token: adminToken })
  const process = Bun.spawn(
    [
      input.python,
      path.join(SCRIPT_DIRECTORY, "automationbench_bridge.py"),
      "--domain",
      input.domain,
      "--task",
      input.task,
      "--events",
      eventsPath,
      "--initial-world",
      initialWorldPath,
      "--final-world",
      finalWorldPath,
      "--tool-socket",
      toolSocketPath,
      "--agent-uid",
      String(agentUID),
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  )
  try {
    process.stdin.write(`${adminToken}\n`)
    process.stdin.end()
    const reader = process.stdout.getReader()
    const decoder = new TextDecoder()
    let pending = ""
    let ready: z.infer<typeof BridgeReady> | undefined
    while (!ready) {
      const next = await awaitBenchmarkOperationDeadline({
        operation: reader.read(),
        signal,
        timeoutMs: input.inactivityMs,
        timeoutMessage: `AutomationBench bridge ready exceeded ${input.inactivityMs}ms`,
      })
      if (next.done) {
        const stderr = await new Response(process.stderr).text()
        throw new Error(`AutomationBench bridge exited before ready: ${stderr}`)
      }
      pending += decoder.decode(next.value, { stream: true })
      const newline = pending.indexOf("\n")
      if (newline < 0) continue
      ready = parseRequiredJsonResponse(pending.slice(0, newline), "bridge ready", BridgeReady.parse)
    }
    if (ready.event !== "ready" || typeof ready.port !== "number")
      throw new Error("AutomationBench bridge returned an invalid ready event")
    if (
      ready.distribution_version !== AUTOMATIONBENCH_VERSION ||
      ready.package_tree_sha256 !== AUTOMATIONBENCH_PACKAGE_TREE_SHA256 ||
      ready.task_contract_sha256 !== frozenCase.task_contract_sha256 ||
      ready.example_id !== frozenCase.example_id ||
      ready.tool_transport !== "unix_socket_uid_scoped" ||
      ready.agent_uid !== agentUID
    ) {
      throw new Error(
        `AutomationBench identity mismatch: ${JSON.stringify({
          distribution_version: ready.distribution_version,
          package_tree_sha256: ready.package_tree_sha256,
          task_contract_sha256: ready.task_contract_sha256,
        })}`,
      )
    }
    const adminBaseURL = `http://127.0.0.1:${ready.port}`
    const request = async <T,>(schema: z.ZodType<T>, route: string, token?: string, body?: unknown): Promise<T> => {
      const response = await fetch(adminBaseURL + route, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(input.inactivityMs)]),
      })
      const text = await response.text()
      if (!response.ok) throw new Error(`AutomationBench bridge ${route} failed ${response.status}: ${text}`)
      return parseRequiredJsonResponse(text, route, schema.parse)
    }
    await request(BridgeHealth, "/health")
    return {
      process,
      adminToken,
      adminBaseURL,
      toolSocketPath,
      request,
      identity: {
        distributionVersion: String(ready.distribution_version),
        packageTreeSHA256: String(ready.package_tree_sha256),
        taskContractSchema: String(ready.task_contract_schema),
        taskContractSHA256: String(ready.task_contract_sha256),
        initialWorldSHA256: String(ready.initial_world_sha256),
      },
    }
  } catch (error) {
    process.kill()
    await process.exited
    throw error
  }
}

export async function replayAutomationBenchScore(input: {
  arguments: Arguments
  eventsPath: string
  initialWorldPath: string
  finalWorldPath: string
  expected: z.infer<typeof BridgeScore> & { initial_world_sha256: string }
}) {
  const process = Bun.spawn(
    [
      input.arguments.python,
      path.join(SCRIPT_DIRECTORY, "verify_automationbench_replay.py"),
      "--domain",
      input.arguments.domain,
      "--task",
      input.arguments.task,
      "--events",
      input.eventsPath,
      "--initial-world",
      input.initialWorldPath,
      "--final-world",
      input.finalWorldPath,
    ],
    { cwd: SCRIPT_DIRECTORY, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  )
  process.stdin.write(JSON.stringify(input.expected))
  process.stdin.end()
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ])
  if (exitCode !== 0) throw new Error(`AutomationBench replay verifier failed: ${stderr.trim() || `exit ${exitCode}`}`)
  const audit = z.looseObject({ passed: z.literal(true) }).parse(JSON.parse(stdout))
  if (audit.passed !== true) throw new Error("AutomationBench replay verifier did not return passed=true")
  return audit
}
