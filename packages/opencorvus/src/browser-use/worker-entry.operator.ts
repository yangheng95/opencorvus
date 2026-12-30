import { awaitWithAbort } from "../util/abort"
import { isolatedTabViewport } from "./worker-entry.session"
import type { ManagedSession, ManagedTab } from "./worker-entry.model"
import {
  type BrowserOperatorInputAction,
  BrowserOperatorViewport,
  type BrowserWorkerRequest,
  BrowserOperatorInputActionSchema,
  BrowserDevToolsClearInput,
  BrowserInspectElementInput,
  BrowserOperatorEvalInput,
  BrowserUseError,
} from "./protocol"
import type { Page } from "playwright-core"
import { invalidateSnapshot, assertCaptureStillCurrent, clickPointWithModifiers } from "./worker-entry.snap"
import { executeSingleAction } from "./worker-entry.action"
import { navigationHistory, realViewport, runPageOperation, requireSession, requireTab } from "./worker-entry.tabs"
import { publishSelectedPage, startScreencast } from "./worker-entry.cast"
import { configureTabViewport } from "./execution"
import { captureViewportScreenshot } from "./worker-entry.observe"
import { performanceMetrics, inspectElement, evaluateExpression } from "./devtools"

async function handleOperatorInput(
  session: ManagedSession,
  tab: ManagedTab,
  action: BrowserOperatorInputAction,
  signal: AbortSignal,
) {
  const { mouse, keyboard } = tab.page as Page
  invalidateSnapshot(tab)
  switch (action.kind) {
    case "navigate":
    case "back":
    case "forward":
    case "reload":
      await executeSingleAction(session, tab, action, signal, undefined)
      break
    case "click": {
      await clickPointWithModifiers(tab.page as Page, action.x, action.y, action.button, action.modifiers, signal)
      break
    }
    case "dblclick":
      await mouse.dblclick(action.x, action.y, { button: action.button })
      break
    case "move":
    case "mousedown":
    case "mouseup":
    case "wheel":
      await mouse.move(action.x, action.y)
      signal.throwIfAborted()
      if (action.kind === "mousedown") await mouse.down({ button: action.button })
      if (action.kind === "mouseup") await mouse.up({ button: action.button })
      if (action.kind === "wheel") await mouse.wheel(action.deltaX, action.deltaY)
      break
    case "type":
      await keyboard.insertText(action.text)
      break
    case "key": {
      const modifiers = action.modifiers ?? []
      if (modifiers.length === 0) {
        await keyboard.press(action.key)
        break
      }
      const pressed: string[] = []
      try {
        for (const mod of modifiers) {
          await keyboard.down(mod)
          pressed.push(mod)
        }
        await keyboard.press(action.key)
      } finally {
        for (const mod of [...pressed].reverse()) {
          await keyboard.up(mod).catch(() => {})
        }
      }
      break
    }
  }
  signal.throwIfAborted()
  const [title, history] = await awaitWithAbort(Promise.all([tab.page.title().catch(() => ""), navigationHistory(session, tab, signal)]), signal)
  signal.throwIfAborted()
  if (action.kind !== "move" && action.kind !== "wheel") publishSelectedPage(session, tab)
  return { url: tab.page.url(), title, ...history }
}

async function handleSetViewport(session: ManagedSession, tab: ManagedTab, input: unknown, signal: AbortSignal) {
  const request = BrowserOperatorViewport.parse(input)
  const viewport = !session.ownsContext
    ? await realViewport(tab.page, request)
    : await configureTabViewport(tab.page, { requested: isolatedTabViewport(session, request), required: true })
  tab.viewport = !session.ownsContext && "reset" in request ? undefined : viewport
  invalidateSnapshot(tab)
  if (session.screencast?.tab === tab) await startScreencast(session, tab, session.screencast.occurrence)
  signal.throwIfAborted()
  return { viewport, url: tab.page.url(), title: await awaitWithAbort(tab.page.title(), signal) }
}

async function handleCaptureScreenshot(tab: ManagedTab, fullPage: boolean, signal: AbortSignal) {
  const navigation = tab.navigation
  const shot = await captureViewportScreenshot(tab, navigation, signal, true, fullPage)
  const title = await awaitWithAbort(tab.page.title(), signal)
  assertCaptureStillCurrent(tab, navigation)
  return { ...shot, title }
}

async function handleOperator(req: BrowserWorkerRequest, signal: AbortSignal) {
  const params = req.params ?? {}
  const session = requireSession(req.ownerKey, String(params.session_id))
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, typeof params.tab_id === "string" ? params.tab_id : undefined)
  return runPageOperation(
    session,
    tab,
    signal,
    ["operator_input", "set_viewport", "operator_eval"].includes(req.method),
    async () => {
      signal.throwIfAborted()
      requireTab(session, tab.tabId)
      const identity = { session_id: session.sessionId, tab_id: tab.tabId }
      const page: Page = tab.page
      const navigation = tab.navigation
      switch (req.method) {
        case "operator_input": {
          return {
            ...identity,
            ...(await handleOperatorInput(session, tab, BrowserOperatorInputActionSchema.parse(params.action), signal)),
          }
        }
        case "set_viewport":
          return { ...identity, ...(await handleSetViewport(session, tab, params.viewport, signal)) }
        case "capture_screenshot":
          return { ...identity, ...(await handleCaptureScreenshot(tab, params.fullPage === true, signal)) }
        case "devtools_snapshot": {
          const [perf, title] = await Promise.all([page.evaluate(performanceMetrics), page.title()])
          assertCaptureStillCurrent(tab, navigation)
          return {
            ...identity,
            url: page.url(),
            title,
            navigation,
            console: tab.consoleEntries,
            page_errors: tab.pageErrors,
            network: tab.networkEntries,
            perf,
          }
        }
        case "devtools_clear": {
          const { scope = "all" } = BrowserDevToolsClearInput.parse({ scope: params.scope })
          if (scope !== "network") tab.consoleEntries.length = tab.pageErrors.length = 0
          if (scope !== "console") {
            tab.networkEntries.length = 0
            tab.requests = new WeakMap()
          }
          return { ...identity, cleared: scope }
        }
        case "inspect_element": {
          const target = BrowserInspectElementInput.parse({ x: params.x, y: params.y, selector: params.selector })
          const [element, title] = await Promise.all([page.evaluate(inspectElement, target), page.title()])
          assertCaptureStillCurrent(tab, navigation)
          return { ...identity, url: page.url(), title, navigation, found: Boolean(element), element }
        }
        case "operator_eval": {
          const { expression } = BrowserOperatorEvalInput.parse({ expression: params.expression })
          invalidateSnapshot(tab)
          const result = await page.evaluate(evaluateExpression, expression)
          publishSelectedPage(session, tab)
          return { ...identity, ...result }
        }
        default:
          throw new BrowserUseError("BROWSER_WORKER_ERROR", `Unknown operator method ${req.method}`)
      }
    },
  )
}

export { handleOperator }
