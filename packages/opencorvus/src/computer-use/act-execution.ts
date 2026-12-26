import { bindWindowAction, findWindow, sameFrame } from "./window-grounding"
import { sleepAbortable } from "@/util/abort"
import { mapActionCoordinates } from "./geometry"
import { windowKey, withPhysicalDesktop } from "./desktop-coordination"
import { ComputerUseError, normalizeComputerError, type ComputerActParams, type ComputerAction, validateDelivery, type ComputerUseConfig } from "./protocol"
import {
  assertDesktopCaptureAllowed,
  assertDesktopForegroundAllowed,
  assertDesktopPointAllowed,
  assertWindowAllowed,
  classifyWindowKind,
  wrapUntrustedDesktopContent,
} from "./safety"
import { type ComputerBackend } from "./backend"
import { type ComputerSessionEntry, type ComputerToolResult, staleObservation, invalidateObservations, readObservation } from "./observation-reader"
import type { ComputerOwnershipStatus } from "./service"

export function executeComputerAct(
  backend: ComputerBackend, entry: ComputerSessionEntry, observation: ComputerSessionEntry["observation"],
  params: ComputerActParams, config: ComputerUseConfig, signal: AbortSignal, status: () => ComputerOwnershipStatus,
): Promise<ComputerToolResult> {
  return withPhysicalDesktop(signal, async (versions) => {
    const isDesktop = (action: ComputerAction) => "scope" in action && action.scope === "desktop"
    const hasDesktopAction = params.actions.some(isDesktop)
    const hasWindowAction = params.actions.some((action) => action.kind !== "launch_app" && !isDesktop(action))
    for (const action of params.actions) validateDelivery(action)
    if (hasDesktopAction && entry.scope !== "desktop") {
      throw new ComputerUseError(
        "COMPUTER_DESKTOP_NOT_ESCALATED",
        "Desktop actions require explicit escalate_desktop.",
      )
    }
    let windows = await backend.listWindows({ onScreenOnly: false })
    signal.throwIfAborted()
    const stale = (message: string, details?: Record<string, unknown>) =>
      staleObservation(entry, observation, params.snapshot_id, versions, windows, message, details)
    const target = hasWindowAction && observation?.kind === "window" ? observation.target : undefined
    const targetKey = target ? windowKey(target.pid, target.windowId) : undefined
    if (hasWindowAction && hasDesktopAction)
      throw stale("Window and desktop actions require separate observations.")
    const initialCapture =
      !observation &&
      hasDesktopAction &&
      params.actions.length === 1 &&
      params.actions[0]!.kind === "screenshot" &&
      params.return_observe === "screenshot"
    if ((hasWindowAction || hasDesktopAction) && !initialCapture) {
      if (
        !observation ||
        observation !== entry.observation ||
        observation.sessionId !== entry.sessionId ||
        observation.kind !== (hasDesktopAction ? "desktop" : "window")
      ) {
        throw stale("The current observation does not match this action group.")
      }
      if (versions.current(targetKey ?? "desktop") !== observation.version) {
        invalidateObservations(entry)
        throw stale("Another operation changed this target.")
      }
    }
    if (
      hasWindowAction &&
      observation?.kind === "window" &&
      observation.parentSnapshotId &&
      !params.snapshot_id
    ) {
      throw stale("Supply the zoom snapshot_id for coordinates in a crop.")
    }
    if (params.snapshot_id && params.snapshot_id !== observation?.snapshotId)
      throw stale("The supplied snapshot is stale.")
    if (
      params.observation_digest &&
      (observation?.kind !== "desktop" || params.observation_digest !== observation.observationDigest)
    ) {
      throw stale("The supplied desktop observation is stale.")
    }
    const actions = params.actions.map((action, index) => {
      if (action.kind === "launch_app" || !observation) return action
      try {
        if (
          observation.kind === "desktop" &&
          (("pid" in action && action.pid !== undefined) ||
            ("window_id" in action && action.window_id !== undefined) ||
            ("element_index" in action && action.element_index !== undefined) ||
            ("element_token" in action && action.element_token !== undefined))
        ) {
          throw new ComputerUseError("STALE_OBSERVATION", "Window controls require a window observation.", {
            index,
          })
        }
        const bound = observation.kind === "window" ? bindWindowAction(action, index, observation) : action
        return mapActionCoordinates(bound, observation)
      } catch (error) {
        if (error instanceof ComputerUseError && error.code === "STALE_OBSERVATION")
          throw stale(error.message, error.details)
        throw error
      }
    })
    const validateTarget = (action: ComputerAction) => {
      if (action.kind === "launch_app") return assertWindowAllowed({ appName: action.app }, config)
      if (action.kind === "close_app") {
        const closingPid = observation?.kind === "window" ? observation.target.pid : action.pid
        if (closingPid !== undefined) {
          for (const sibling of windows) {
            if (sibling.pid !== closingPid) continue
            assertWindowAllowed({ pid: sibling.pid, appName: sibling.app_name, title: sibling.title }, config)
          }
        }
      }
      if (observation?.kind === "window") {
        const match = findWindow(windows, observation.target)
        if (!match || !sameFrame(observation, match)) {
          invalidateObservations(entry)
          throw stale("The observed window is no longer available or changed size.")
        }
        assertWindowAllowed({ pid: match.pid, appName: match.app_name, title: match.title }, config)
      } else if (isDesktop(action)) {
        const discovered = windows.map((w) => ({ ...w, window_kind: classifyWindowKind(w.app_name) }))
        if ("x" in action && action.x !== undefined && action.y !== undefined) {
          assertDesktopPointAllowed({ x: action.x, y: action.y }, discovered, config)
        }
        if (action.kind === "drag") {
          assertDesktopPointAllowed(action.from, discovered, config)
          assertDesktopPointAllowed(action.to, discovered, config)
        }
        if (action.kind === "type_text" || action.kind === "press_key" || action.kind === "hotkey") {
          assertDesktopForegroundAllowed(discovered, config)
        }
        if (action.kind === "screenshot") {
          assertDesktopCaptureAllowed(discovered, config)
        }
      }
    }
    for (const action of actions) {
      validateDelivery(action)
      validateTarget(action)
    }
    const completed: Array<{ index: number; kind: ComputerAction["kind"]; detail: Record<string, unknown> }> = []
    let failed:
      | {
          index: number
          kind: ComputerAction["kind"]
          code: string
          message: string
          details?: Record<string, unknown>
        }
      | undefined
    let deferredTerminalScreenshotIndex: number | undefined
    if (actions.some((action) => action.kind !== "wait" && action.kind !== "screenshot"))
      await versions.dispatch({
        windows,
        desktop: hasDesktopAction,
        target: targetKey,
        closingPid: actions.some((action) => action.kind === "close_app") ? target?.pid : undefined,
      })
    signal.throwIfAborted()
    entry.observation = undefined
    let remainingCaptureId = observation?.kind === "desktop" ? observation.captureId : undefined
    let lastActionCapture: Awaited<ReturnType<typeof readObservation>> | undefined
    for (const [index, action] of actions.entries()) {
      try {
        if (index && !signal.aborted && action.kind !== "launch_app") {
          windows = await backend.listWindows({ onScreenOnly: false })
          signal.throwIfAborted()
          validateTarget(action)
        }
        signal.throwIfAborted()
        if (action.kind === "wait") {
          await sleepAbortable(1000, signal)
          signal.throwIfAborted()
          completed.push({ index, kind: action.kind, detail: { durationMs: 1000 } })
          continue
        }
        if (action.kind === "screenshot") {
          // The last capture is also the mandatory post-action observation.
          if (index === actions.length - 1 && params.return_observe === "screenshot") {
            deferredTerminalScreenshotIndex = index
            break
          }
          const capture = await readObservation(
            backend,
            entry,
            {
              session_id: entry.sessionId,
              mode: hasDesktopAction ? "desktop" : "window",
              pid: target?.pid,
              window_id: target?.windowId,
              include_screenshot: true,
              diff: false,
            },
            config,
            versions,
            signal,
          )
          remainingCaptureId = hasDesktopAction ? capture.screenshot?.captureId : undefined
          lastActionCapture = capture
          entry.observation = undefined
          completed.push({
            index,
            kind: action.kind,
            detail: {
              snapshotId: capture.header.snapshot_id,
              ...(capture.screenshot ? { screenshot: capture.screenshot } : {}),
            },
          })
          continue
        }
        const consumesCaptureId =
          observation?.kind === "desktop" &&
          isDesktop(action) &&
          (action.kind === "click" || action.kind === "double_click" || action.kind === "right_click") &&
          !action.element_token
        const captureId = consumesCaptureId ? remainingCaptureId : undefined
        if (captureId) remainingCaptureId = undefined
        const detail = await backend.executeAction({
          sessionId: entry.sessionId,
          action,
          ...(observation?.kind === "desktop" && isDesktop(action)
            ? { displayId: observation.target.displayId, ...(captureId ? { captureId } : {}) }
            : {}),
        })
        completed.push({ index, kind: action.kind, detail })
        const actionRecord =
          detail.action && typeof detail.action === "object" && !Array.isArray(detail.action)
            ? (detail.action as Record<string, unknown>)
            : undefined
        const effect =
          typeof actionRecord?.effect === "string"
            ? actionRecord.effect
            : typeof detail.effect === "string"
              ? detail.effect
              : undefined
        const committed =
          typeof actionRecord?.committed === "string"
            ? actionRecord.committed
            : typeof detail.committed === "string"
              ? detail.committed
              : undefined
        const uncertainOutcome =
          effect === "Partial" ||
          effect === "Unverifiable" ||
          effect === "SuspectedNoop" ||
          committed === "NotCommitted"
        if (uncertainOutcome) {
          const next = actions[index + 1]
          failed = {
            index: next ? index + 1 : index,
            kind: next?.kind ?? action.kind,
            code: "COMPUTER_OUTCOME_UNKNOWN",
            message: !next
              ? `Step ${index + 1} (${action.kind}) reported an uncertain driver outcome (${effect ?? committed}). Observe fresh state before continuing.`
              : `Stopped batch before step ${index + 2} (${next.kind}) because step ${index + 1} (${action.kind}) reported an uncertain driver outcome (${effect ?? committed}). Observe fresh state before continuing.`,
            details: {
              previousStep: index,
              previousKind: action.kind,
              ...(effect ? { effect } : {}),
              ...(committed ? { committed } : {}),
            },
          }
          break
        }
      } catch (error) {
        const failure =
          signal.aborted && error === signal.reason
            ? new ComputerUseError("COMPUTER_RUN_REVOKED", "Control ended before dispatch.")
            : normalizeComputerError(error)
        const { code, message } = failure
        const details = code === "STALE_OBSERVATION" ? stale(message, failure.details).details : failure.details
        failed = { index, kind: action.kind, code, message, ...(Object.keys(details).length ? { details } : {}) }
        break
      }
    }

    let readback: Awaited<ReturnType<typeof readObservation>> | undefined
    let postObserveError: { code: string; message: string } | undefined
    if (!signal.aborted && params.return_observe !== "none" && (target || hasDesktopAction)) {
      try {
        const result = await readObservation(
          backend,
          entry,
          {
            session_id: entry.sessionId,
            mode: hasDesktopAction ? "desktop" : "window",
            pid: target?.pid,
            window_id: target?.windowId,
            include_screenshot: params.return_observe === "screenshot",
            diff: params.return_observe === "diff",
          },
          config,
          versions,
          signal,
        )
        signal.throwIfAborted()
        readback = result
      } catch (error) {
        if (!signal.aborted) {
          invalidateObservations(entry)
          const failure = normalizeComputerError(error)
          postObserveError = { code: failure.code, message: failure.message }
          if (deferredTerminalScreenshotIndex !== undefined && !failed) {
            failed = {
              index: deferredTerminalScreenshotIndex,
              kind: "screenshot",
              code: failure.code,
              message: failure.message,
              ...(Object.keys(failure.details).length ? { details: failure.details } : {}),
            }
          }
        }
      }
    }
    if (deferredTerminalScreenshotIndex !== undefined && !failed && !readback) {
      failed = {
        index: deferredTerminalScreenshotIndex,
        kind: "screenshot",
        code: signal.aborted ? "COMPUTER_RUN_REVOKED" : "COMPUTER_BACKEND_ERROR",
        message: signal.aborted
          ? "Control ended before screenshot capture."
          : "Requested screenshot capture did not complete.",
      }
    }
    const postObserveHeader = readback?.header
    if (
      !failed &&
      postObserveHeader &&
      deferredTerminalScreenshotIndex !== undefined &&
      completed.length === deferredTerminalScreenshotIndex
    ) {
      completed.push({
        index: deferredTerminalScreenshotIndex,
        kind: "screenshot",
        detail: {
          snapshotId: postObserveHeader.snapshot_id,
          ...(readback?.screenshot ? { screenshot: readback.screenshot } : {}),
        },
      })
    }
    const postObserveBody = readback?.body
    // When return_observe="screenshot" is requested, never mask a failed final
    // capture with an earlier intermediate screenshot from the same batch.
    const effectiveAttachment =
      params.return_observe === "screenshot"
        ? readback?.attachment
        : (readback?.attachment ?? lastActionCapture?.attachment)
    const effectiveScreenshot =
      params.return_observe === "screenshot"
        ? readback?.screenshot
        : (readback?.screenshot ?? lastActionCapture?.screenshot)
    const fencedClipboardBlocks: string[] = []
    const sanitizedCompleted = completed.map((step) => {
      if (step.kind !== "clipboard_read") return step
      const rawText =
        typeof step.detail.text === "string"
          ? step.detail.text
          : typeof step.detail.content === "string"
            ? step.detail.content
            : undefined
      if (rawText === undefined) return step
      const { text: _text, content: _content, ...rest } = step.detail
      fencedClipboardBlocks.push(
        wrapUntrustedDesktopContent({
          appName: "clipboard",
          kind: "clipboard_text",
          body: rawText,
        }),
      )
      return { ...step, detail: { ...rest, clipboard_fenced: true } }
    })
    const receipt = {
      ok: !failed,
      session_id: entry.sessionId,
      completed_actions: sanitizedCompleted,
      ...(failed ? { failed_action: failed } : {}),
      ...(postObserveHeader ? { observe: postObserveHeader } : {}),
      ...(postObserveError ? { observe_error: postObserveError } : {}),
    }
    const trailingBlocks = [...fencedClipboardBlocks, ...(postObserveBody ? [postObserveBody] : [])]
    const output = trailingBlocks.length
      ? `${JSON.stringify(receipt)}\n\n${trailingBlocks.join("\n\n")}`
      : JSON.stringify(receipt, null, 2)

    return {
      title: failed
        ? `Computer act failed at step ${failed.index + 1} (${failed.kind})`
        : `Computer act completed (${sanitizedCompleted.length} actions)`,
      output,
      ...(effectiveAttachment ? { attachments: [effectiveAttachment] } : {}),
      metadata: {
        ok: !failed,
        computer: {
          ...status(),
          completedCount: sanitizedCompleted.length,
          completed_actions: sanitizedCompleted,
          ...(postObserveHeader
            ? { snapshotId: postObserveHeader.snapshot_id, version: postObserveHeader.version }
            : {}),
          ...(effectiveScreenshot ? { screenshot: effectiveScreenshot } : {}),
          ...(postObserveError ? { observeError: postObserveError } : {}),
          ...(failed ? { failed } : {}),
        },
      },
    }
  })
}
