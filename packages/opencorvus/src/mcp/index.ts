import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import { connectionStats } from "./instance-state"

export * as MCP from "./api"

ServeRuntimeMemoryMetrics.register({ id: "host-mcp", snapshot: connectionStats })
