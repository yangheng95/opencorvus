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
import { For, Show, mergeProps, splitProps } from "solid-js"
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

export interface SettingsDetailSectionProps {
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
  return (
    <Show when={props.title || props.description || props.actions}>
      <header class="s-section-head">
        <Show when={props.title || props.description}>
          <div class="s-section-copy">
            <Show when={props.title}>
              <h2 class="s-section-title">{props.title}</h2>
            </Show>
            <Show when={props.description}>
              <div class="s-section-description">{props.description}</div>
            </Show>
          </div>
        </Show>
        <Show when={props.actions}>
          <div class="s-section-actions">{props.actions}</div>
        </Show>
      </header>
    </Show>
  )
}

export function SettingsDetailSection(props: SettingsDetailSectionProps): JSX.Element {
  return (
    <section class={props.class ? `s-detail-section ${props.class}` : "s-detail-section"}>
      <SettingsSectionHeader title={props.title} description={props.description} actions={props.actions} />
      <SettingsSurface>{props.children}</SettingsSurface>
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
      data-value-row={merged.value !== undefined ? "true" : undefined}
    >
      <Show
        when={merged.customContent}
        fallback={
          <>
            <Show when={merged.leading}>
              <span class="s-row-leading">{merged.leading}</span>
            </Show>
            <div class="s-row-main">
              <Show when={merged.title}>
                <span class="s-row-title">{merged.title}</span>
              </Show>
              <Show when={merged.children}>{merged.children}</Show>
              <Show when={merged.desc}>
                <span class="s-row-desc">{merged.desc}</span>
              </Show>
              <Show when={merged.meta}>
                <span class="s-row-meta">{merged.meta}</span>
              </Show>
            </div>
            <Show when={merged.value !== undefined}>
              <div class="s-row-value">{merged.value}</div>
            </Show>
            <Show when={merged.actions}>
              <div class="s-row-actions">{merged.actions}</div>
            </Show>
          </>
        }
      >
        {merged.children}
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

export interface SettingsEmptyProps {
  children: JSX.Element
}

export function SettingsEmpty(props: SettingsEmptyProps): JSX.Element {
  return <div class="s-empty">{props.children}</div>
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
