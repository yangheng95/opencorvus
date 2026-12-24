/**
 * Settings layout composites — single source for settings-only panel,
 * group, row, toolbar, and empty-state structure. These are domain
 * compositions of the canonical controls under components/ui; they are
 * deliberately not a second primitive catalog. Each composite renders
 * the `.s-*` layout contract defined in styles/surfaces/settings.01-primitives.css.
 *
 * Visual contract: simple groups own one row surface; complex datasets
 * use SettingsDetailSection/SettingsSurface. Both share radius, border,
 * spacing, typography, and interaction tokens.
 */
import { For, Show, children, mergeProps, splitProps } from "solid-js"
import { Dynamic } from "solid-js/web"
import type { JSX } from "solid-js"

export interface SettingsPanelProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children"> {
  children: JSX.Element
  class?: string
}

export function SettingsPanel(props: SettingsPanelProps): JSX.Element {
  const [local, rest] = splitProps(props, ["children", "class"])
  return (
    <div {...rest} class={local.class ? `s-panel ${local.class}` : "s-panel"}>
      {local.children}
    </div>
  )
}

export interface SettingsGroupProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "class" | "children" | "title"> {
  title?: JSX.Element
  description?: JSX.Element
  actions?: JSX.Element
  /** Inset custom body content that does not render through SettingsRow. */
  contentInset?: boolean
  children: JSX.Element
  id?: string
  class?: string
}

export function SettingsGroup(props: SettingsGroupProps): JSX.Element {
  const [local, rest] = splitProps(props, [
    "title",
    "description",
    "actions",
    "contentInset",
    "children",
    "id",
    "class",
  ])
  return (
    <section {...rest} class={local.class ? `s-group ${local.class}` : "s-group"} id={local.id}>
      <SettingsSectionHeader title={local.title} description={local.description} actions={local.actions} />
      <div class="s-group-body" data-content-inset={local.contentInset ? "true" : undefined}>
        {local.children}
      </div>
    </section>
  )
}

export interface SettingsSurfaceProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children"> {
  children: JSX.Element
  class?: string
}

export function SettingsSurface(props: SettingsSurfaceProps): JSX.Element {
  const [local, rest] = splitProps(props, ["children", "class"])
  return (
    <div {...rest} class={local.class ? `s-surface ${local.class}` : "s-surface"}>
      {local.children}
    </div>
  )
}

export interface SettingsDetailSectionProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "class" | "children" | "title"> {
  title: JSX.Element
  description?: JSX.Element
  actions?: JSX.Element
  children: JSX.Element
  class?: string
}

export function SettingsSectionHeader(props: {
  title?: JSX.Element
  description?: JSX.Element
  actions?: JSX.Element
}): JSX.Element {
  // Resolve each JSX slot once so conditional guards never construct detached
  // duplicate subtrees (which would leak effects and clobber caller refs).
  const title = children(() => props.title)
  const description = children(() => props.description)
  const actions = children(() => props.actions)
  return (
    <Show when={title() || description() || actions()}>
      <header class="s-section-head">
        <Show when={title() || description()}>
          <div class="s-section-copy">
            <Show when={title()}>
              <h2 class="s-section-title">{title()}</h2>
            </Show>
            <Show when={description()}>
              <div class="s-section-description">{description()}</div>
            </Show>
          </div>
        </Show>
        <Show when={actions()}>
          <div class="s-section-actions">{actions()}</div>
        </Show>
      </header>
    </Show>
  )
}

export function SettingsDetailSection(props: SettingsDetailSectionProps): JSX.Element {
  const [local, rest] = splitProps(props, ["title", "description", "actions", "children", "class"])
  return (
    <section {...rest} class={local.class ? `s-detail-section ${local.class}` : "s-detail-section"}>
      <SettingsSectionHeader title={local.title} description={local.description} actions={local.actions} />
      <SettingsSurface>{local.children}</SettingsSurface>
    </section>
  )
}

export interface SettingsRowProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children" | "title"> {
  /** Root element. Use button for selectable settings rows. */
  as?: "div" | "button"
  /** Optional leading slot (icon, avatar, drag handle). */
  leading?: JSX.Element
  /** Bold title — typically a label or item name. */
  title?: JSX.Element
  /** Soft secondary line — explanation / hint. */
  desc?: JSX.Element
  /** Muted footnotes — credits, paths, counts. Accepts array for chips. */
  meta?: JSX.Element
  /** Right-side button cluster. */
  actions?: JSX.Element
  /** Use children when the main column needs richer content than title/desc. */
  children?: JSX.Element
  /** Read-only value; wraps independently without squeezing the label. */
  value?: JSX.Element
  /** Let complex domain rows provide their own inner grid while this primitive owns row chrome. */
  customContent?: boolean
  /** Center-align the row instead of the default top-align. */
  align?: "start" | "center"
  /** Opt-in hover wash. Default false — rows are static unless declared interactive. */
  interactive?: boolean
  /** Native disabled state when the row renders as a button. */
  disabled?: boolean
  /** Native tooltip title; kept separate from the visual title slot. */
  nativeTitle?: string
  id?: string
  class?: string
}

export function SettingsRow(props: SettingsRowProps): JSX.Element {
  const [local, rest] = splitProps(props, [
    "leading",
    "as",
    "title",
    "desc",
    "meta",
    "actions",
    "value",
    "children",
    "customContent",
    "align",
    "interactive",
    "nativeTitle",
    "id",
    "class",
  ])
  const merged = mergeProps({ align: "start" as const, as: "div" as const, interactive: false }, local)
  const leading = children(() => (merged.customContent ? undefined : merged.leading))
  const title = children(() => (merged.customContent ? undefined : merged.title))
  const desc = children(() => (merged.customContent ? undefined : merged.desc))
  const meta = children(() => (merged.customContent ? undefined : merged.meta))
  const value = children(() => (merged.customContent ? undefined : merged.value))
  const actions = children(() => (merged.customContent ? undefined : merged.actions))
  const body = children(() => merged.children)
  return (
    <Dynamic
      component={merged.as}
      {...rest}
      class={merged.class ? `s-row ${merged.class}` : "s-row"}
      type={merged.as === "button" ? "button" : undefined}
      id={merged.id}
      title={merged.nativeTitle}
      data-align={merged.align === "center" ? "center" : undefined}
      data-interactive={merged.interactive ? "true" : undefined}
      data-value-row={value() !== undefined ? "true" : undefined}
    >
      <Show
        when={merged.customContent}
        fallback={
          <>
            <Show when={leading()}>
              <span class="s-row-leading">{leading()}</span>
            </Show>
            <div class="s-row-main">
              <Show when={title()}>
                <span class="s-row-title">{title()}</span>
              </Show>
              <Show when={body()}>{body()}</Show>
              <Show when={desc()}>
                <span class="s-row-desc">{desc()}</span>
              </Show>
              <Show when={meta()}>
                <span class="s-row-meta">{meta()}</span>
              </Show>
            </div>
            <Show when={value() !== undefined}>
              <div class="s-row-value">{value()}</div>
            </Show>
            <Show when={actions()}>
              <div class="s-row-actions">{actions()}</div>
            </Show>
          </>
        }
      >
        {body()}
      </Show>
    </Dynamic>
  )
}

export interface SettingsToolbarProps {
  children: JSX.Element
}

export function SettingsToolbar(props: SettingsToolbarProps): JSX.Element {
  return <div class="s-toolbar">{props.children}</div>
}

export interface SettingsEmptyProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children"> {
  children: JSX.Element
  class?: string
}

export function SettingsEmpty(props: SettingsEmptyProps): JSX.Element {
  const [local, rest] = splitProps(props, ["children", "class"])
  return (
    <div {...rest} class={local.class ? `s-empty ${local.class}` : "s-empty"}>
      {local.children}
    </div>
  )
}

/** Compact read-only identifiers; every reference stays selectable in full. */
export function SettingsReferenceList(props: { values: readonly string[] }): JSX.Element {
  return (
    <ul class="s-reference-list">
      <For each={props.values}>
        {(value) => (
          <li>
            <code>{value}</code>
          </li>
        )}
      </For>
    </ul>
  )
}
