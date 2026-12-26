import { type BrowserAction, BrowserUseError, BrowserActParamsSchema, BrowserEvalParamsSchema } from "./protocol"
import type { ManagedSession, ManagedTab, ExtensionSession, DownloadRecord } from "./worker-entry.model"
import type { Page } from "playwright-core"
import { typeBrowserText, runBrowserActions } from "./execution"
import { constants as fsConstants } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { pushBounded } from "./worker-entry.telemetry"
import { invokeWebMcpTool } from "./worker-entry.webtools"
import { assertSessionUrlAllowed, runPageOperation, requireSession, requireTab } from "./worker-entry.tabs"
import { captureViewportScreenshot, captureAriaSnapshot } from "./worker-entry.observe"
import { assertCaptureStillCurrent, clickPointWithModifiers, safeOrigin, invalidateSnapshot } from "./worker-entry.snap"

function actionRefs(action: BrowserAction): string[] {
  switch (action.kind) {
    case "click":
    case "dblclick":
    case "hover":
    case "type":
    case "press":
    case "scroll":
    case "wait":
      return action.ref ? [action.ref] : []
    case "fill":
    case "select":
    case "check":
    case "upload":
    case "download":
      return [action.ref]
    case "drag":
      return [action.from_ref, action.to_ref].filter((ref): ref is string => typeof ref === "string" && ref.length > 0)
    default:
      return []
  }
}

function assertActionRefsValid(tab: ManagedTab, action: BrowserAction, snapshotId: string | undefined): void {
  if (!tab.snapshotRefs) return
  for (const ref of actionRefs(action)) {
    if (!tab.snapshotRefs.has(ref)) {
      throw new BrowserUseError(
        "STALE_SNAPSHOT",
        `Element ref ${JSON.stringify(ref)} was not issued by snapshot ${JSON.stringify(snapshotId ?? null)}. Call browser_observe before acting.`,
        { ref, snapshot_id: snapshotId ?? null },
      )
    }
  }
}

function actionRequiresRef(action: BrowserAction): boolean {
  return actionRefs(action).length > 0
}

async function executeSingleAction(
  session: ManagedSession,
  tab: ManagedTab,
  action: BrowserAction,
  signal: AbortSignal,
  downloadDir?: string,
): Promise<Record<string, unknown>> {
  const page: Page = tab.page
  const refLocator = (ref: string) => page.locator(`aria-ref=${ref}`)

  switch (action.kind) {
    case "navigate": {
      assertSessionUrlAllowed(session.networkPolicy, action.url)
      await page.goto(action.url, { waitUntil: action.wait_until ?? "domcontentloaded", timeout: 30_000, signal })
      return { url: String(page.url?.() ?? action.url) }
    }
    case "back":
    case "forward": {
      const go = action.kind === "back" ? page.goBack.bind(page) : page.goForward.bind(page)
      // Real Chrome profiles enable Back/Forward Cache (BFCache), whose restores emit
      // commit without firing domcontentloaded. Wait for commit first, then only await
      // domcontentloaded when the document is still actively loading.
      await go({ waitUntil: "commit", timeout: 15_000, signal })
      if (typeof page.evaluate === "function" && typeof page.waitForLoadState === "function") {
        const loading = await page.evaluate(() => document.readyState === "loading").catch(() => false)
        if (loading) await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {})
      }
      return { url: String(page.url?.() ?? "") }
    }
    case "reload": {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000, signal })
      return { url: String(page.url?.() ?? "") }
    }
    case "click": {
      if (action.ref) {
        await refLocator(action.ref).click({
          button: action.button ?? "left",
          modifiers: action.modifiers,
          timeout: 10_000,
          signal,
        })
        return { ref: action.ref }
      }
      if (typeof action.x === "number" && typeof action.y === "number") {
        await clickPointWithModifiers(page, action.x, action.y, action.button ?? "left", action.modifiers, signal)
        return { x: action.x, y: action.y }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "click requires either `ref` or both `x` and `y`.")
    }
    case "dblclick": {
      if (action.ref) {
        await refLocator(action.ref).dblclick({ timeout: 10_000, signal })
        return { ref: action.ref }
      }
      if (typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.dblclick(action.x, action.y)
        return { x: action.x, y: action.y }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "dblclick requires either `ref` or both `x` and `y`.")
    }
    case "hover": {
      if (action.ref) {
        await refLocator(action.ref).hover({ timeout: 10_000, signal })
        return { ref: action.ref }
      }
      if (typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.move(action.x, action.y)
        return { x: action.x, y: action.y }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "hover requires either `ref` or both `x` and `y`.")
    }
    case "fill": {
      const target = refLocator(action.ref)
      await target.fill(action.value, { timeout: 10_000, signal })
      if (action.submit) {
        signal.throwIfAborted()
        await target.press("Enter", { timeout: 5_000, signal })
      }
      return { ref: action.ref, length: action.value.length }
    }
    case "type": {
      const target = action.ref ? refLocator(action.ref) : undefined
      if (target) await target.click({ timeout: 10_000, signal })
      const delay = action.delay_ms ?? 20
      await typeBrowserText(action.text, signal, (character) =>
        target
          ? target.pressSequentially(character, { delay, timeout: 15_000, signal })
          : page.keyboard.type(character, { delay }),
      )
      if (action.submit) {
        signal.throwIfAborted()
        if (target) await target.press("Enter", { timeout: 5_000, signal })
        else await page.keyboard.press("Enter")
      }
      return { ...(action.ref ? { ref: action.ref } : {}), length: action.text.length }
    }
    case "press": {
      if (action.ref) {
        await refLocator(action.ref).press(action.key, { timeout: 10_000, signal })
        return { ref: action.ref, key: action.key }
      }
      await page.keyboard.press(action.key)
      return { key: action.key }
    }
    case "select": {
      const selected = await refLocator(action.ref).selectOption(action.values, { timeout: 10_000, signal })
      return { ref: action.ref, selected }
    }
    case "check": {
      if (action.checked) await refLocator(action.ref).check({ timeout: 10_000, signal })
      else await refLocator(action.ref).uncheck({ timeout: 10_000, signal })
      return { ref: action.ref, checked: action.checked }
    }
    case "scroll": {
      if (action.ref) {
        const box = await refLocator(action.ref).boundingBox({ timeout: 10_000, signal })
        if (box) {
          signal.throwIfAborted()
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        }
      } else if (typeof action.x === "number" && typeof action.y === "number") {
        await page.mouse.move(action.x, action.y)
      }
      signal.throwIfAborted()
      await page.mouse.wheel(action.delta_x, action.delta_y)
      return { delta_x: action.delta_x, delta_y: action.delta_y }
    }
    case "drag": {
      if (action.from_ref && action.to_ref) {
        await refLocator(action.from_ref).dragTo(refLocator(action.to_ref), { timeout: 10_000, signal })
        return { from_ref: action.from_ref, to_ref: action.to_ref }
      }
      if (action.from && action.to) {
        await page.mouse.move(action.from.x, action.from.y)
        signal.throwIfAborted()
        await page.mouse.down()
        try {
          signal.throwIfAborted()
          await page.mouse.move(action.to.x, action.to.y, { steps: 10 })
        } finally {
          await page.mouse.up()
        }
        return { from: action.from, to: action.to }
      }
      throw new BrowserUseError("BROWSER_ACTION_FAILED", "drag requires either from_ref+to_ref or from+to points.")
    }
    case "upload": {
      await refLocator(action.ref).setInputFiles(action.files, { timeout: 10_000, signal })
      return { ref: action.ref, count: action.files.length }
    }
    case "download": {
      const targetDir = action.destination_dir ?? downloadDir
      if (!targetDir) {
        throw new BrowserUseError("BROWSER_ACTION_FAILED", "download requires a destination directory.")
      }
      await fs.mkdir(targetDir, { recursive: true })
      signal.throwIfAborted()
      if (tab.browserTabId) {
        const channel = await page.context().newCDPSession(page) as ExtensionSession
        const cancel = () => {
          void channel.send("OpenCorvus.endDownload").catch(() => {})
        }
        try {
          await channel.send("OpenCorvus.beginDownload")
          signal.throwIfAborted()
          signal.addEventListener("abort", cancel, { once: true })
          await refLocator(action.ref).click({ timeout: 10_000, signal })
          const file = await channel.send("OpenCorvus.finishDownload")
          signal.throwIfAborted()
          const suggestedFilename = path.basename(file.suggestedFilename || file.path)
          const destination = path.resolve(targetDir, suggestedFilename)
          if (
            path.dirname(destination) !== path.resolve(targetDir) ||
            !path.isAbsolute(file.path) ||
            (await fs.stat(file.path)).size !== file.bytes
          )
            throw new BrowserUseError("BROWSER_ACTION_FAILED", "Invalid completed download.")
          if (path.resolve(file.path) !== destination) {
            try {
              await fs.copyFile(file.path, destination, fsConstants.COPYFILE_EXCL)
            } catch (copyError) {
              if ((copyError as NodeJS.ErrnoException)?.code === "EEXIST") {
                throw new BrowserUseError(
                  "BROWSER_ACTION_FAILED",
                  `Download destination already exists: ${destination}`,
                  { code: "destination_exists", path: destination },
                )
              }
              throw copyError
            }
          }
          const record: DownloadRecord = { at: Date.now(), suggestedFilename, path: destination, url: file.url }
          pushBounded(tab.downloads, record)
          return { ...record }
        } catch (error) {
          signal.throwIfAborted()
          throw error
        } finally {
          signal.removeEventListener("abort", cancel)
          await channel.send("OpenCorvus.endDownload").catch(() => {})
          await channel.detach().catch(() => {})
        }
      }
      // The listener and its click share the tab until both have settled.
      const pair = new AbortController()
      const downloadSignal = AbortSignal.any([signal, pair.signal])
      const pending = [
        page.waitForEvent("download", { timeout: 20_000, signal: downloadSignal }),
        refLocator(action.ref).click({ timeout: 10_000, signal: downloadSignal }),
      ] as const
      const [download] = await Promise.all(pending).catch(async (error) => {
        pair.abort(error)
        await Promise.allSettled(pending)
        throw error
      })
      const suggested = String(download.suggestedFilename?.() ?? `download-${Date.now()}`)
      const safeName = path.basename(suggested) || `download-${Date.now()}`
      const resolvedTargetDir = path.resolve(targetDir)
      const savedPath = path.resolve(resolvedTargetDir, safeName)
      if (path.dirname(savedPath) !== resolvedTargetDir) {
        throw new BrowserUseError("BROWSER_ACTION_FAILED", "Invalid download filename.")
      }
      signal.throwIfAborted()
      let reserved = false
      try {
        const handle = await fs.open(savedPath, "wx")
        reserved = true
        await handle.close()
        signal.throwIfAborted()
        await download.saveAs(savedPath)
      } catch (saveError) {
        if (reserved) await fs.unlink(savedPath).catch(() => {})
        if ((saveError as NodeJS.ErrnoException)?.code === "EEXIST") {
          throw new BrowserUseError(
            "BROWSER_ACTION_FAILED",
            `Download destination already exists: ${savedPath}`,
            { code: "destination_exists", path: savedPath },
          )
        }
        throw saveError
      }
      const record: DownloadRecord = {
        at: Date.now(),
        suggestedFilename: safeName,
        path: savedPath,
        url: String(download.url?.() ?? ""),
      }
      pushBounded(tab.downloads, record)
      return { ...record }
    }
    case "dialog": {
      tab.dialogPolicy = {
        decision: action.decision,
        ...(action.prompt_text !== undefined ? { promptText: action.prompt_text } : {}),
        navigation: tab.navigation,
        oneShot: true,
      }
      return { decision: action.decision }
    }
    case "wait": {
      const timeout = action.timeout_ms ?? 10_000
      if (action.ref) {
        await refLocator(action.ref).waitFor({ state: "visible", timeout, signal })
        return { ref: action.ref }
      }
      if (action.text) {
        await page.getByText(action.text).first().waitFor({ state: "visible", timeout, signal })
        return { text: action.text }
      }
      if (action.url) {
        await page.waitForURL(action.url, { timeout, signal })
        return { url: String(page.url?.() ?? "") }
      }
      await page.waitForLoadState(action.state ?? "domcontentloaded", { timeout, signal })
      return { state: action.state ?? "domcontentloaded" }
    }
    case "webmcp_call": {
      const result = await invokeWebMcpTool(page, action.tool_name, action.args)
      return { tool_name: action.tool_name, result }
    }
  }
}

async function handleAct(
  ownerKey: string,
  rawParams: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const { _downloadDir, ...publicParams } = rawParams
  const params = BrowserActParamsSchema.parse(publicParams)
  const downloadDir = typeof _downloadDir === "string" ? _downloadDir : undefined
  const session = requireSession(ownerKey, params.session_id)
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, params.tab_id)

  return runPageOperation(session, tab, signal, true, async () => {
    signal.throwIfAborted()
    const needsRef = params.actions.some(actionRequiresRef)
    if (needsRef || params.snapshot_id) {
      const latest = tab.latestSnapshotId
      if (!params.snapshot_id || !latest || params.snapshot_id !== latest) {
        throw new BrowserUseError(
          "STALE_SNAPSHOT",
          `Browser action snapshot_id ${JSON.stringify(params.snapshot_id ?? null)} does not match latest snapshot ${JSON.stringify(latest ?? null)}. Call browser_observe before acting on refs.`,
          {
            supplied_snapshot_id: params.snapshot_id ?? null,
            latest_snapshot_id: latest ?? null,
          },
        )
      }
      for (const action of params.actions) assertActionRefsValid(tab, action, params.snapshot_id)
    }

    let receipt: Awaited<ReturnType<typeof runBrowserActions>>
    try {
      receipt = await runBrowserActions(
        params.actions,
        signal,
        async (action) => {
          if (actionRequiresRef(action) && tab.latestSnapshotId !== params.snapshot_id) {
            throw new BrowserUseError(
              "STALE_SNAPSHOT",
              "The page changed during this batch. Observe again before using refs.",
            )
          }
          if (actionRequiresRef(action)) assertActionRefsValid(tab, action, params.snapshot_id)
          return executeSingleAction(session, tab, action, signal, downloadDir)
        },
        async () => {
          const closed = session.tabs.closedCode(tab)
          if (closed) {
            if (params.return_snapshot !== "none" || params.return_screenshot) {
              throw new BrowserUseError(closed, "The tab closed before readback.")
            }
            return {}
          }
          if (params.return_snapshot === "none") {
            // The location and validity of the previous refs are independent of
            // whether the caller requested a new accessibility tree.
            const navigation = tab.navigation
            const screenshot = await captureViewportScreenshot(tab, navigation, signal, params.return_screenshot)
            const title = screenshot ? await tab.page.title() : undefined
            assertCaptureStillCurrent(tab, navigation)
            const url = tab.page.url()
            return {
              url,
              origin: safeOrigin(url),
              has_snapshot: Boolean(tab.latestSnapshotId),
              ...(screenshot ? { screenshot, title } : {}),
            }
          }
          const snap = await captureAriaSnapshot(tab, signal, {
            diff: params.return_snapshot === "diff",
            forceFull: params.return_snapshot === "full",
            screenshot: params.return_screenshot,
          })
          return {
            url: snap.url,
            title: snap.title,
            origin: snap.origin,
            has_snapshot: true,
            snapshot_id: snap.snapshotId,
            snapshot_kind: snap.snapshotKind,
            aria: snap.aria,
            ...(snap.screenshot ? { screenshot: snap.screenshot } : {}),
          }
        },
        () => session.tabs.closedCode(tab),
      )
    } finally {
      if (tab.dialogPolicy.oneShot) tab.dialogPolicy = { decision: "dismiss" }
    }
    if (tab.page.isClosed()) await session.tabs.settled()
    const active = tab.tabId === session.tabs.activeId
    return {
      session_id: session.sessionId,
      tab_id: tab.tabId,
      active,
      ...(!active && session.tabs.activeId ? { active_tab_id: session.tabs.activeId } : {}),
      ...receipt,
    }
  })
}

async function handleEval(
  ownerKey: string,
  rawParams: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const params = BrowserEvalParamsSchema.parse(rawParams)
  const session = requireSession(ownerKey, params.session_id)
  if (!params.tab_id) await session.tabs.settled(signal)
  const tab = requireTab(session, params.tab_id)

  return runPageOperation(session, tab, signal, true, async () => {
    signal.throwIfAborted()
    invalidateSnapshot(tab)
    const value = await tab.page.evaluate((expr: string) => {
      // Indirect eval runs in page global scope
      return (0, eval)(`(${expr})`)
    }, params.expression)
    const url = String(tab.page.url?.() ?? "about:blank")
    return {
      session_id: session.sessionId,
      tab_id: tab.tabId,
      url,
      origin: safeOrigin(url),
      active: tab.tabId === session.tabs.activeId,
      value: value ?? null,
    }
  })
}

export { handleAct, handleEval, executeSingleAction }
