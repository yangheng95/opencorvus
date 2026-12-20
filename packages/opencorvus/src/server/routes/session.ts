import { Hono } from "hono"
import { lazy } from "@opencorvus-ai/util/lazy"
import { SessionQueryRoutes } from "./session/query"
import { SessionConversationRoutes } from "./session/conversation"
import { SessionEventRoutes } from "./session/events"
import { SessionLifecycleRoutes } from "./session/lifecycle"
import { SessionMessageRoutes } from "./session/messages"
import { SessionExecutionRoutes } from "./session/execution"
import { SessionInboxRoutes } from "./session/inbox"

export { SessionEventStreamTestHooks } from "./session/events"
export { PublicSessionExecutionTestHooks } from "./session/execution"
export { protocolSessionEvent } from "./session/projection"

export const SessionRoutes = lazy(() =>
  new Hono()
    .route("/", SessionQueryRoutes())
    .route("/", SessionConversationRoutes())
    .route("/", SessionEventRoutes())
    .route("/", SessionLifecycleRoutes())
    .route("/", SessionMessageRoutes())
    .route("/", SessionExecutionRoutes())
    .route("/", SessionInboxRoutes()),
)
