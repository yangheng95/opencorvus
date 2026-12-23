import { Show, children, type JSX, type ResolvedChildren } from "solid-js"

/** Returns true when a resolved SolidJS JSX slot contains renderable content (including numeric `0`). */
export function hasResolvedSlot(value: ResolvedChildren): boolean {
  if (value === undefined || value === null || value === false || value === "") return false
  if (Array.isArray(value)) return value.some((item) => hasResolvedSlot(item))
  return true
}

/**
 * Resolves an optional JSX slot prop exactly once inside its own mount scope.
 *
 * Avoids the SolidJS double-evaluation hazard of `<Show when={props.slot}>...{props.slot}</Show>`,
 * which instantiates detached ghost DOM subtrees, leaks reactive subscriptions, and clobbers caller
 * `ref`s, while remaining lazy inside closed portals (e.g. Dialog, Popover, Tooltip).
 */
export function ResolvedSlot(props: {
  slot: JSX.Element
  children: (content: () => ResolvedChildren) => JSX.Element
}): JSX.Element {
  const resolved = children(() => props.slot)
  return <Show when={hasResolvedSlot(resolved())}>{props.children(resolved)}</Show>
}
