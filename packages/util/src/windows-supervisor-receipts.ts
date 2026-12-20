export type WindowsSandboxProfile = "restricted_token" | "low_integrity_read_only"

export function isWindowsSandboxProfile(value: unknown): value is WindowsSandboxProfile {
  return value === "restricted_token" || value === "low_integrity_read_only"
}

export type WindowsReadyMarker = {
  protocol: 3
  detached: boolean
  request_id: string
  helper_pid: number
  target_pid: number
  target_process_instance_id: string
  terminate_children_on_root_exit?: boolean
  sandbox_profile?: WindowsSandboxProfile
  runtime_occurrence_id: string
}

export type WindowsSettlementMarker = {
  protocol: 1
  request_id: string
  helper_pid: number
  target_pid: number
  active_processes: 0
  runtime_occurrence_id: string
}

export type WindowsPreTargetSettlementMarker = {
  protocol: 1
  request_id: string
  helper_pid: number
  stage: "target_not_created"
  active_processes: 0
  runtime_occurrence_id: string
}

export function parseWindowsPreTargetSettlementMarker(input: {
  text: string
  requestID: string
  runtimeOccurrenceID: string
  helperPID?: number
}): WindowsPreTargetSettlementMarker {
  let value: unknown
  try {
    value = JSON.parse(input.text)
  } catch (error) {
    throw new Error(
      `Windows process supervisor pre-target settlement marker is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows process supervisor pre-target settlement marker must be an object")
  }
  const marker = value as Record<string, unknown>
  const keys = Object.keys(marker).sort()
  const expectedKeys = ["active_processes", "helper_pid", "protocol", "request_id", "runtime_occurrence_id", "stage"]
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("Windows process supervisor pre-target settlement marker has unexpected fields")
  }
  if (
    marker.protocol !== 1 ||
    marker.request_id !== input.requestID ||
    marker.runtime_occurrence_id !== input.runtimeOccurrenceID ||
    marker.stage !== "target_not_created" ||
    marker.active_processes !== 0
  ) {
    throw new Error("Windows process supervisor pre-target settlement marker identity does not match")
  }
  if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
    throw new Error("Windows process supervisor pre-target settlement marker has invalid helper process id")
  }
  if (input.helperPID !== undefined && marker.helper_pid !== input.helperPID) {
    throw new Error("Windows process supervisor pre-target settlement marker helper process identity does not match")
  }
  return marker as WindowsPreTargetSettlementMarker
}

export function parseWindowsReadyMarker(input: {
  text: string
  requestID: string
  runtimeOccurrenceID: string
  helperPID?: number
  detached?: boolean
}): WindowsReadyMarker {
  let value: unknown
  try {
    value = JSON.parse(input.text)
  } catch (error) {
    throw new Error(
      `Windows process supervisor ready marker is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows process supervisor ready marker must be an object")
  }
  const marker = value as Record<string, unknown>
  const keys = Object.keys(marker).sort()
  const expectedKeys = [
    "detached",
    "helper_pid",
    "protocol",
    "request_id",
    "runtime_occurrence_id",
    ...(Object.hasOwn(marker, "sandbox_profile") ? ["sandbox_profile"] : []),
    "target_pid",
    "target_process_instance_id",
    ...(Object.hasOwn(marker, "terminate_children_on_root_exit") ? ["terminate_children_on_root_exit"] : []),
  ].sort()
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("Windows process supervisor ready marker has unexpected fields")
  }
  if (marker.protocol !== 3 || typeof marker.detached !== "boolean")
    throw new Error("Windows process supervisor ready marker requires protocol 3 and detached acknowledgement")
  if (input.detached !== undefined && input.detached !== marker.detached)
    throw new Error("Windows process supervisor detached status does not match")
  if (
    Object.hasOwn(marker, "terminate_children_on_root_exit") &&
    typeof marker.terminate_children_on_root_exit !== "boolean"
  ) {
    throw new Error("Windows process supervisor ready marker has invalid foreground capability")
  }
  if (Object.hasOwn(marker, "sandbox_profile") && !isWindowsSandboxProfile(marker.sandbox_profile)) {
    throw new Error("Windows process supervisor ready marker has invalid sandbox profile")
  }
  if (marker.request_id !== input.requestID) {
    throw new Error("Windows process supervisor ready marker request identity does not match")
  }
  if (marker.runtime_occurrence_id !== input.runtimeOccurrenceID) {
    throw new Error("Windows process supervisor ready marker runtime occurrence does not match")
  }
  if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
    throw new Error("Windows process supervisor ready marker has invalid helper process id")
  }
  if (input.helperPID !== undefined && marker.helper_pid !== input.helperPID) {
    throw new Error("Windows process supervisor ready marker helper process identity does not match")
  }
  if (!Number.isInteger(marker.target_pid) || (marker.target_pid as number) <= 0) {
    throw new Error("Windows process supervisor ready marker has invalid target process id")
  }
  if (typeof marker.target_process_instance_id !== "string" || marker.target_process_instance_id.length === 0) {
    throw new Error("Windows process supervisor ready marker has invalid target process instance identity")
  }
  return marker as WindowsReadyMarker
}

export function parseWindowsSettlementMarker(input: {
  text: string
  requestID: string
  runtimeOccurrenceID: string
  helperPID: number
  targetPID: number
}): WindowsSettlementMarker {
  let value: unknown
  try {
    value = JSON.parse(input.text)
  } catch (error) {
    throw new Error(
      `Windows process supervisor settlement marker is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows process supervisor settlement marker must be an object")
  }
  const marker = value as Record<string, unknown>
  const keys = Object.keys(marker).sort()
  const expectedKeys = [
    "active_processes",
    "helper_pid",
    "protocol",
    "request_id",
    "runtime_occurrence_id",
    "target_pid",
  ]
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("Windows process supervisor settlement marker has unexpected fields")
  }
  if (marker.protocol !== 1) throw new Error("Windows process supervisor settlement marker has invalid protocol")
  if (
    marker.request_id !== input.requestID ||
    marker.runtime_occurrence_id !== input.runtimeOccurrenceID ||
    marker.helper_pid !== input.helperPID ||
    marker.target_pid !== input.targetPID
  ) {
    throw new Error("Windows process supervisor settlement marker identity does not match")
  }
  if (marker.active_processes !== 0) {
    throw new Error("Windows process supervisor settlement marker does not prove active-process-zero")
  }
  return marker as WindowsSettlementMarker
}
