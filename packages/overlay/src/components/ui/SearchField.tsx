import { guardModifiedSearchEscape, isImeKeyboardEvent, isPlainEscapeKey } from "../../utils/keyboard"
import { Show, type JSX } from "solid-js"
import { t } from "../../utils/i18n"
import { renderedListPageIndex, revealRenderedListRow } from "../../utils/rendered-list-navigation"
import { Icon } from "./Icon"
import { Button } from "./Button"
import { TextField, type TextFieldSize } from "./TextField"

type SearchResultTarget = HTMLElement | {
  action: HTMLElement
  viewport: HTMLElement
  row: HTMLElement | null
}

function focusSearchResult(target: SearchResultTarget | undefined): boolean {
  if (!target) return false
  const native = target instanceof HTMLElement
  const action = native ? target : target.action
  if (!action.isConnected) return false

  action.focus({ preventScroll: !native })
  if (!native && target.row) revealRenderedListRow(target.row, target.viewport)
  return true
}

export interface SearchFieldProps {
  value: string
  placeholder: string
  ariaLabel?: string
  ariaDescribedBy?: string
  ariaKeyShortcuts?: string
  inputRole?: JSX.AriaAttributes["role"]
  ariaExpanded?: boolean
  ariaControls?: string
  ariaActiveDescendant?: string
  ariaAutocomplete?: JSX.AriaAttributes["aria-autocomplete"]
  size?: TextFieldSize
  class?: string
  dataUI?: string
  inputID?: string
  inputDataUI?: string
  inputDataTestID?: string
  inputRef?: (element: HTMLInputElement) => void
  disabled?: boolean
  invalid?: boolean
  readOnly?: boolean
  spellcheck?: boolean
  autocomplete?: string
  autocapitalize?: JSX.InputHTMLAttributes<HTMLInputElement>["autocapitalize"]
  clearable?: boolean
  clearLabel?: string
  clearDataUI?: string
  clearDataTestID?: string
  submitLabel?: string
  submitDataUI?: string
  onValueChange: (value: string) => void
  onClear?: () => void
  onSubmit?: () => void
  onKeyDown?: JSX.EventHandlerUnion<HTMLInputElement, KeyboardEvent>
  resultFocusTarget?: (edge: "first" | "last") => SearchResultTarget | undefined
}

export function createSearchResultNavigation(
  readActions: () => readonly HTMLElement[],
  { tabList = false, homeEnd = tabList, returnToSearch, pageViewport, pageRow }: {
    tabList?: boolean
    homeEnd?: boolean
    returnToSearch?: () => HTMLInputElement | undefined
    pageViewport?: (action: HTMLElement) => HTMLElement | null | undefined
    pageRow?: (action: HTMLElement) => HTMLElement | null
  } = {},
) {
  const rowFor = (action: HTMLElement) => pageRow ? pageRow(action) : action
  const targetFor = (action: HTMLElement, viewport = pageViewport?.(action)): SearchResultTarget =>
    viewport ? { action, viewport, row: rowFor(action) } : action

  function resultFocusTarget(edge: "first" | "last"): SearchResultTarget | undefined {
    const actions = readActions()
    const action = edge === "first" ? actions[0] : actions.at(-1)
    return action && targetFor(action)
  }

  function handleResultKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const control = event.target
    if (!(control instanceof HTMLElement)) return
    const key = event.key
    const search = key === "Escape" ? returnToSearch?.() : undefined
    if (search && (!search.isConnected || search.disabled || search.readOnly)) return
    const viewport = key === "PageDown" || key === "PageUp" ? pageViewport?.(control) : undefined
    if (!search && !viewport && key !== "ArrowDown" && key !== "ArrowUp" && !(homeEnd && (key === "Home" || key === "End"))) return

    const results = readActions()
    const actions = viewport ? results.filter((action) => viewport.contains(action)) : results
    const current = actions.indexOf(control)
    if (current < 0) return
    event.preventDefault()
    event.stopPropagation()
    if (search) {
      search.focus()
      return
    }
    if (viewport) {
      const target = renderedListPageIndex(
        current,
        actions.length,
        key === "PageDown" ? 1 : -1,
        viewport.clientHeight,
        (index) => rowFor(actions[index]!)?.getBoundingClientRect(),
      )
      focusSearchResult(targetFor(actions[target ?? current]!, viewport))
      return
    }

    let next = current + (key === "ArrowDown" ? 1 : -1)
    if (key === "Home") next = 0
    else if (key === "End") next = actions.length - 1
    else if (tabList) next = (next + actions.length) % actions.length
    const action = actions[next]
    if (action) focusSearchResult(targetFor(action))
  }

  return { resultFocusTarget, handleResultKeyDown }
}

function classes(...values: Array<string | undefined>): string {
  return values.filter(Boolean).join(" ")
}

export function SearchField(props: SearchFieldProps): JSX.Element {
  let input: HTMLInputElement | undefined
  const clearLabel = () => props.clearLabel || t("common.clear")
  const submitLabel = () => props.submitLabel || t("common.search")
  const actionsDisabled = () => props.disabled || props.readOnly
  const clear = () => {
    if (actionsDisabled()) return
    props.onValueChange("")
    props.onClear?.()
    if (input?.isConnected && !props.disabled) input.focus()
  }
  const submit = () => {
    if (!actionsDisabled()) props.onSubmit?.()
  }
  const handleKeyDown: JSX.EventHandler<HTMLInputElement, KeyboardEvent> = (event) => {
    if (isImeKeyboardEvent(event)) return
    const handler = props.onKeyDown
    if (typeof handler === "function") handler(event)
    else if (handler) handler[0](handler[1], event)
    if (event.defaultPrevented) return
    if (guardModifiedSearchEscape(event)) return
    if (
      props.resultFocusTarget && !actionsDisabled() &&
      !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      const target = props.resultFocusTarget(event.key === "ArrowDown" ? "first" : "last")
      if (focusSearchResult(target)) {
        event.preventDefault()
        return
      }
    }
    if (isPlainEscapeKey(event) && props.clearable && props.value && !actionsDisabled()) {
      event.preventDefault()
      event.stopPropagation()
      clear()
      return
    }
    if (
      event.key === "Enter" &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (props.onSubmit || event.currentTarget.form)
    ) {
      // The search input owns Enter even when its enclosing form has a default submit button.
      event.preventDefault()
      submit()
    }
  }

  return (
    <TextField.Root
      class={classes("search-field", props.class)}
      size={props.size ?? "md"}
      variant="search"
      data-ui={props.dataUI}
      role={props.onSubmit ? "search" : undefined}
      invalid={props.invalid}
      disabled={props.disabled}
    >
      <Icon name="search" class="search-field-icon" />
      <TextField.Input
        ref={(element) => {
          input = element
          props.inputRef?.(element)
        }}
        id={props.inputID}
        type="search"
        role={props.inputRole}
        value={props.value}
        placeholder={props.placeholder}
        aria-label={props.ariaLabel || props.placeholder}
        aria-describedby={props.ariaDescribedBy}
        aria-keyshortcuts={props.ariaKeyShortcuts}
        aria-expanded={props.ariaExpanded}
        aria-controls={props.ariaControls}
        aria-activedescendant={props.ariaActiveDescendant}
        aria-autocomplete={props.ariaAutocomplete}
        data-ui={props.inputDataUI}
        data-testid={props.inputDataTestID}
        disabled={props.disabled}
        readOnly={props.readOnly}
        spellcheck={props.spellcheck}
        autocomplete={props.autocomplete ?? "off"}
        autocapitalize={props.autocapitalize}
        onInput={(event) => props.onValueChange(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      <Show when={props.value && props.clearable}>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          data-chrome="icon-action"
          data-ui={props.clearDataUI}
          data-testid={props.clearDataTestID}
          onClick={clear}
          disabled={actionsDisabled()}
          title={clearLabel()}
          aria-label={clearLabel()}
        >
          <Icon name="close" size="compact" />
        </Button>
      </Show>
      <Show when={props.onSubmit}>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          data-chrome="icon-action"
          data-ui={props.submitDataUI}
          onClick={submit}
          title={submitLabel()}
          aria-label={submitLabel()}
          disabled={actionsDisabled()}
        >
          <Icon name="nav-forward" size="compact" />
        </Button>
      </Show>
    </TextField.Root>
  )
}
