import type { Log } from "../util/log"
import {
  InvalidInitGitParameterError as invalidInitGit,
  isTaskCreateRequest,
  parseTaskCreateInitGit,
  prepareTaskCreateDirectory,
  validateTaskCreateBodyBeforeDirectoryPrepare,
} from "./task-create-preflight"
import { ControlMessageInput } from "@/control/message-schema"
import { validateOptionalJsonRequestBody } from "./validator"
import { Session } from "@/session"
import { generateOpenApi, projectRoutes, routeInventoryApp as buildRouteInventory } from "./openapi"
import { Hono } from "hono"
import { matchedRoutes } from "hono/route"
import { HTTPException } from "hono/http-exception"
import { cors } from "hono/cors"
import { basicAuth } from "hono/basic-auth"
import { NamedError } from "@opencorvus-ai/util/error"
import { isTaskRecordReadRoute, routeRequiresProjectDirectory } from "@opencorvus-ai/transport-protocol"
import { provideTaskProjectScope } from "@/engine/task-project-read"
import { Flag } from "../flag/flag"
import { InstanceBootstrap } from "../project/bootstrap"
import { Instance, InstanceProcessAdmissionClosedError, runOutsideInstanceContext } from "../project/instance"
import { StreamTransportRoutes } from "./routes/transport"
import z from "zod"
import { AuthRoutes } from "./routes/auth"
import { GlobalRoutes } from "./routes/global"
import { operatorAccess } from "./routes/global-conversations"
import {
  AUTOMATION_HAS_MORE_HEADER,
  AUTOMATION_NEXT_CURSOR_HEADER,
} from "./routes/global-automations"
import { OverlayUI, type FrozenOverlayUiSource } from "./overlay-ui"
import { requestID, serverErrorResponse } from "./error-handler"
import { sseCompletion } from "./sse"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { isAllowedRequestOrigin } from "./cors"
import { selectProjectDirectory } from "./directory"
import { Filesystem } from "@/util/filesystem"
import { projectRouteAllowsRegistration, projectRouteContextKind } from "./project-route-context"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { withAttachmentAdmissions } from "@/storage/attachment-retention"

async function enterBoundedProjectRuntime<R>(run: () => Promise<R>): Promise<R> {
  try {
    return await run()
  } finally {
    try {
      runOutsideInstanceContext(() =>
        Instance.scheduleConvergence({ maximumRetained: Flag.OPENCORVUS_PROJECT_RUNTIME_CACHE_LIMIT }),
      )
    } catch (error) {
      if (!(error instanceof InstanceProcessAdmissionClosedError)) throw error
    }
  }
}

export const DirectoryRequiredError = NamedError.create(
  "DirectoryRequiredError",
  z.object({
    message: z.string(),
  }),
)
export const RequestOriginForbiddenError = NamedError.create(
  "RequestOriginForbiddenError",
  z.object({
    message: z.string(),
    origin: z.string(),
    host: z.string().optional(),
  }),
)
export const InvalidInitGitParameterError = invalidInitGit

let projectRoutesApp: Hono | undefined
let projectRoutesAppPromise: Promise<Hono> | undefined

async function loadProjectRoutesApp() {
  if (projectRoutesApp) return projectRoutesApp
  if (!projectRoutesAppPromise) {
    projectRoutesAppPromise = import("./routes/app")
      .then(async (routes) => {
        projectRoutesApp = runtimeProjectRouter(await projectRoutes(routes))
        return projectRoutesApp
      })
      .catch((error) => {
        projectRoutesAppPromise = undefined
        throw error
      })
  }
  return projectRoutesAppPromise
}

export function resetProjectRoutesAppForTest() {
  projectRoutesApp = undefined
  projectRoutesAppPromise = undefined
}

export async function routeInventoryApp(): Promise<Hono> {
  return buildRouteInventory(await import("./routes/app"))
}

export function createHttpApp(
  source: FrozenOverlayUiSource,
  log: ReturnType<typeof Log.create>,
  beforeRequestForTest: (request: Request) => void | Promise<void>,
): Hono {
  return (
    new Hono()
      .onError(serverErrorResponse)
      .use((c, next) => {
        if (c.req.method === "OPTIONS") return next()
        const password = Flag.OPENCORVUS_SERVER_PASSWORD
        if (!password) return next()
        const username = Flag.OPENCORVUS_SERVER_USERNAME ?? "opencorvus"
        return basicAuth({
          username,
          password,
          onAuthSuccess: operatorAccess.grant,
          invalidUserMessage: {
            name: "UnauthorizedError",
            data: { message: "Unauthorized" },
          },
        })(c, next)
      })
      .use(async (c, next) => {
        await beforeRequestForTest?.(c.req.raw)
        const skipLogging = c.req.path === "/log" || c.req.path.startsWith("/log/")
        const id = requestID(c)
        c.header("x-opencorvus-request-id", id)
        const started = Date.now()
        const request = { requestID: id, method: c.req.method, path: c.req.path }
        if (!skipLogging) {
          log.info("request", { ...request, status: "started" })
        }
        try {
          if (skipLogging) await next()
          else await SkillReadDiagnostics.request(id, next)
          if (!skipLogging) {
            const statusCode = c.res.status
            const finish = (status: "completed" | "cancelled" | "failed") => {
              const record = { ...request, status, statusCode, duration: Date.now() - started }
              if (status === "failed") log.error("request", record)
              else log.info("request", record)
            }
            const completion = sseCompletion(c.res)
            if (completion) void completion.then(finish)
            else finish("completed")
          }
        } catch (error) {
          if (!skipLogging) {
            log.error("request", {
              ...request,
              status: "failed",
              duration: Date.now() - started,
              error,
            })
          }
          throw error
        }
      })
      .use(
        cors({
          origin(origin, c) {
            if (isAllowedRequestOrigin(c.req.raw)) return origin
            throw new RequestOriginForbiddenError({
              message: `Request Origin is not allowed: ${origin}`,
              origin,
              host: c.req.header("host"),
            })
          },
          // ETag means Entity Tag, the immutable digest validator for the returned Artifact bytes.
          exposeHeaders: [
            "Content-Disposition",
            "Content-Range",
            "ETag",
            "x-opencorvus-request-id",
            "x-opencorvus-goal-owner-boundary",
            "x-next-cursor-updated",
            "x-next-cursor-session-id",
            AUTOMATION_HAS_MORE_HEADER,
            AUTOMATION_NEXT_CURSOR_HEADER,
          ],
        }),
      )
      .use((c, next) => c.req.method === "GET" || c.req.method === "HEAD" ? next() : withAttachmentAdmissions(next))
      .route("/global/transport", StreamTransportRoutes())
      .route("/global", GlobalRoutes())
      .route("/auth", AuthRoutes())
      .get("/", OverlayUI.redirectRoot)
      .route("/ui", OverlayUI.routes(source))
      .all("*", async (c) => {
        const projectApp = await loadProjectRoutesApp()
        const response = await projectApp.fetch(c.req.raw, c.env)
        response.headers.set("x-opencorvus-request-id", requestID(c))
        return response
      }) as unknown as Hono
  )
}

function runtimeProjectRouter(routes: Hono) {
  return new Hono()
    .onError(serverErrorResponse)
    .use(async (c, next) => {
      // Hono also matches each mounted router's wildcard middleware. A
      // method-specific route or a more specific .all() handler owns the request.
      const matched = matchedRoutes(c).some(({ method, path, basePath }) =>
        method !== "ALL" || path !== (basePath === "/" ? "/*" : `${basePath}/*`),
      )
      if (!matched) throw new HTTPException(404, { message: `Route not found: ${c.req.method} ${c.req.path}` })
      const selectedDirectory = selectProjectDirectory({
        queryDirectory: c.req.query("directory"),
        queryDirectories: c.req.queries("directory"),
        headerDirectory: c.req.header("x-opencorvus-directory"),
      })
      if (!routeRequiresProjectDirectory(c.req.path, c.req.method)) {
        if (selectedDirectory && isTaskRecordReadRoute(c.req.path, c.req.method)) {
          const directory = Filesystem.resolve(selectedDirectory)
          return PersistedProjectContext.provide({
            directory,
            fn: () => provideTaskProjectScope(PersistedProjectContext.currentProject().id, () => next()),
          })
        }
        return next()
      }
      if (!selectedDirectory) {
        throw new DirectoryRequiredError({
          message: `Project-scoped route ${c.req.path} requires ?directory= query parameter or x-opencorvus-directory header`,
        })
      }
      const directory = Filesystem.resolve(selectedDirectory)
      if (isTaskCreateRequest(c.req.path, c.req.method)) {
        const rawHeaderRequestID = c.req.header("x-opencorvus-request-id")
        if (rawHeaderRequestID !== undefined && rawHeaderRequestID.trim().length === 0) {
          throw new HTTPException(400, { message: "x-opencorvus-request-id header must not be blank" })
        }
        await validateTaskCreateBodyBeforeDirectoryPrepare(c.req.raw)
        await prepareTaskCreateDirectory({
          directory,
          initGit: parseTaskCreateInitGit(c.req.query("init-git")),
        })
      }
      const projectContext = projectRouteContextKind(c.req.path, c.req.method)
      if (projectContext === "persisted") {
        return enterBoundedProjectRuntime(() => PersistedProjectContext.provide({ directory, fn: () => next() }))
      }
      let persistRegistration = projectRouteAllowsRegistration(c.req.path, c.req.method)
      const normalizedPath = c.req.path.replace(/\/+$/, "") || "/"
      const upperMethod = c.req.method.toUpperCase()
      if (upperMethod === "POST" && normalizedPath === "/session/provision") {
        // Only register an unregistered directory for /session/provision when the
        // request supplies a valid requestID and syntactically valid optional payload.
        persistRegistration = await (async () => {
          try {
            const parsed = await validateOptionalJsonRequestBody(
              c.req.raw.clone(),
              z
                .object({
                  requestID: z.string().trim().min(1).optional(),
                  title: Session.TitleSchema.optional(),
                })
                .strict()
                .optional(),
              { defaultValue: undefined },
            )
            const headerID =
              c.req.header("idempotency-key")?.trim() ||
              c.req.header("x-request-id")?.trim() ||
              c.req.header("x-opencorvus-request-id")?.trim()
            return Boolean(headerID || parsed?.requestID)
          } catch {
            return false
          }
        })()
      } else if (
        upperMethod === "POST" &&
        (normalizedPath === "/panel/message" || normalizedPath === "/panel/message/stream")
      ) {
        // Implicit first-use creation on an unregistered directory requires durable
        // Project registration, while invalid payloads and existing session/task
        // lookups must stay non-registering.
        persistRegistration = await (async () => {
          try {
            const parsed = await validateOptionalJsonRequestBody(c.req.raw.clone(), ControlMessageInput, {
              defaultValue: undefined,
            })
            return !parsed.sessionID && !parsed.taskID && parsed.allow_create !== false
          } catch {
            return false
          }
        })()
      }
      if (projectContext === "identity") {
        return enterBoundedProjectRuntime(() =>
          Instance.provideProjectIdentity({ directory, persistRegistration, signal: c.req.raw.signal, fn: () => next() }),
        )
      }
      return enterBoundedProjectRuntime(() =>
        Instance.provide({
          directory,
          init: InstanceBootstrap,
          persistRegistration,
          signal: c.req.raw.signal,
          fn: () => next(),
        }),
      )
    })
    .route("/", routes)
}

export async function openapi() {
  return generateOpenApi(await import("./routes/app"))
}
