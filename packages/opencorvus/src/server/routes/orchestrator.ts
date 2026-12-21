import { Hono } from "hono"
import { lazy } from "@opencorvus-ai/util/lazy"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { orchestratorReads } from "./orchestrator-reads"
import { orchestratorArtifacts } from "./orchestrator-artifacts"
import { orchestratorControl } from "./orchestrator-control"
import { orchestratorMutations } from "./orchestrator-mutations"

export { protocolTaskEvent } from "./task-event-codec"
export { taskEventReplay } from "./task-event-stream"

export const EngineRoutes = lazy(() =>
  new Hono()
    .use(async (c, next) => {
      if (c.req.path !== "/global/tasks" && Instance.current()) {
        ensureTaskMessageProtocolBridge()
      }
      return next()
    })
    .route("/", orchestratorReads())
    .route("/", orchestratorArtifacts())
    .route("/", orchestratorControl())
    .route("/", orchestratorMutations()),
)
