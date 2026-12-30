import { For, Show, createMemo, createSignal, createUniqueId, onCleanup } from "solid-js"
import { parseChangelog, releasePreviewNotes, requireReleaseNotes, standaloneReleaseNotes, type ChangelogEntry } from "@opencorvus-ai/util/changelog"
import changelog from "../../../../../CHANGELOG.md?raw"
import { matchesSearchParts, splitSearchTerms } from "../../services/text-search"
import { buildReleaseNoteSearchExcerpt, filterAndRankReleaseNotes } from "../../utils/release-notes-search"
import { appStore } from "../../store/app"
import { t, tc } from "../../utils/i18n"
import { inlineMarkdown, renderMarkdown } from "../../utils/markdown"
import { markdownListPreviewItems } from "@opencorvus-ai/util/markdown-preview"
import { PROJECT_URL, PROJECT_WEBSITE_URL } from "../../utils/project-links"
import { OVERLAY_VERSION } from "../../utils/version"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { LinkButton } from "../ui/LinkButton"
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { handleInlineFormEscape } from "./inline-form-escape"
import { SettingsEmpty, SettingsPanel, SettingsRow, SettingsSurface } from "./layout"

const history = parseChangelog(changelog)
const installed = requireReleaseNotes(history, OVERLAY_VERSION)

export default function ReleaseNotesPanel() {
  const locale = () => appStore.locale as keyof ChangelogEntry["notes"]
  const markdown = (entry: ChangelogEntry) => standaloneReleaseNotes(entry, locale())
  const dateFormatter = createMemo(() => new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeZone: "UTC" }))
  const date = (entry: ChangelogEntry) => dateFormatter().format(new Date(`${entry.date}T00:00:00Z`))
  const [selected, setSelected] = createSignal<ChangelogEntry | null>(installed)
  const [query, setQuery] = createSignal("")
  const queryTerms = createMemo(() => splitSearchTerms(query().trim().replace(/^v(?=\d)/i, "")))
  const metadata = (entry: ChangelogEntry) => [entry.displayVersion, entry.version, entry.date, date(entry)]
  const filteredHistory = createMemo(() => filterAndRankReleaseNotes(history, query(), metadata, markdown))
  let panel: HTMLDivElement | undefined
  let versionHeading: HTMLHeadingElement | undefined
  let historySearchInput: HTMLInputElement | undefined
  let focusGeneration = 0
  const searchKeyboardHintID = `release-notes-search-keyboard-hint-${createUniqueId()}`
  onCleanup(() => {
    focusGeneration += 1
  })
  const hasVersions = () => filteredHistory().length > 0
  const historyNavigation = createSearchResultNavigation(
    () => Array.from(panel?.querySelectorAll<HTMLButtonElement>("button[data-release-version]:enabled") ?? []),
    {
      returnToSearch: () => historySearchInput,
      pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
    },
  )
  const releaseRow = (version: string) =>
    panel?.querySelector<HTMLButtonElement>(`[data-release-version="${CSS.escape(version)}"]`) ?? undefined
  const select = (entry: ChangelogEntry | null) => {
    const previous = selected()
    const origin = document.activeElement
    const generation = ++focusGeneration
    const activeBodyTerms = entry ? queryTerms().filter((term) => !matchesSearchParts(term, metadata(entry))) : []
    setSelected(entry)
    if (entry) panel?.closest(".config-content")?.scrollTo({ top: 0 })
    queueMicrotask(() => {
      if (generation !== focusGeneration || selected() !== entry || !panel?.isConnected) return
      let hit: HTMLElement | undefined
      if (entry && activeBodyTerms.length > 0) {
        const blocks = Array.from(panel.querySelectorAll<HTMLElement>(".release-notes-markdown li, .release-notes-markdown p"))
        let bestScore = 0
        for (const block of blocks) {
          const text = block.textContent ?? ""
          const score = activeBodyTerms.filter((term) => matchesSearchParts(term, [text])).length
          if (score > bestScore) {
            bestScore = score
            hit = block
          }
        }
        if (hit) hit.scrollIntoView({ block: "center" })
      }
      if (document.activeElement !== origin && document.activeElement !== document.body) return
      let target: HTMLElement | undefined
      if (entry) {
        if (hit) {
          if (!hit.hasAttribute("tabindex")) hit.setAttribute("tabindex", "-1")
          target = hit
        } else {
          target = versionHeading
        }
      } else {
        target = (previous && releaseRow(previous.version)) ?? historySearchInput
      }
      if (target?.isConnected) target.focus({ preventScroll: Boolean(entry) })
    })
  }
  const summary = (
    entry: ChangelogEntry,
    notes: ReturnType<typeof markdownListPreviewItems>,
    defaultNotes: ReturnType<typeof markdownListPreviewItems>,
  ) => {
    const entryMetadata = metadata(entry)
    const bodyTerms = queryTerms().filter((term) => !matchesSearchParts(term, entryMetadata))
    if (bodyTerms.length === 0) {
      return { kind: "markdown" as const, markdown: defaultNotes[0]?.markdown ?? "" }
    }

    let best = notes[0]
    let bestScore = 0
    for (const note of notes) {
      const score = bodyTerms.filter((term) => matchesSearchParts(term, [note.text])).length
      if (score > bestScore) {
        best = note
        bestScore = score
      }
    }
    if (!best) return { kind: "markdown" as const, markdown: "" }
    return {
      kind: "excerpt" as const,
      excerpt: buildReleaseNoteSearchExcerpt(best.text, bodyTerms),
    }
  }

  return (
    <SettingsPanel
      class="release-notes-panel"
      ref={panel}
      onKeyDown={(event) => {
        if (selected()) handleInlineFormEscape(event, () => select(null))
      }}
    >
      <p class="release-notes-intro">{t("releases.description")}</p>
      <Show
        when={selected()}
        fallback={
          <>
            <div class="release-notes-toolbar">
              <SearchField
                clearable
                dataUI="release-notes-search"
                inputDataUI="release-notes-search-input"
                clearDataUI="release-notes-search-clear"
                inputRef={(element) => (historySearchInput = element)}
                value={query()}
                placeholder={t("releases.search")}
                ariaDescribedBy={hasVersions() ? searchKeyboardHintID : undefined}
                ariaKeyShortcuts={hasVersions() ? "ArrowUp ArrowDown" : undefined}
                onValueChange={setQuery}
                resultFocusTarget={historyNavigation.resultFocusTarget}
                size="md"
              />
              <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => select(installed)}>
                {t("releases.installed")} · v{installed.displayVersion}
              </Button>
            </div>
            <div class="release-notes-search-status">
              <span>{tc("releases.count", filteredHistory().length)}</span>
              <Show when={hasVersions()}>
                <span id={searchKeyboardHintID}>{t("releases.search_page_navigation")}</span>
              </Show>
            </div>
            <SettingsSurface class="release-notes-list">
              <For each={filteredHistory()} fallback={<SettingsEmpty>{t("releases.empty")}</SettingsEmpty>}>
                {(entry) => {
                  const notes = createMemo(() => markdownListPreviewItems(markdown(entry)))
                  const defaultNotes = createMemo(() => releasePreviewNotes(markdown(entry)))
                  return (
                    <SettingsRow
                      as="button"
                      interactive
                      class="release-notes-row"
                      data-release-version={entry.version}
                      aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                      title={
                        <span class="release-notes-row-head">
                          <span class="release-notes-version">
                            <span class="release-notes-version-tag">v{entry.displayVersion}</span>
                            <Show when={entry.version === installed.version}>
                              <Badge size="sm" tone="accent">{t("releases.installed")}</Badge>
                            </Show>
                          </span>
                          <time class="release-notes-row-date" dateTime={entry.date}>{date(entry)}</time>
                        </span>
                      }
                      desc={(() => {
                        const preview = createMemo(() => summary(entry, notes(), defaultNotes()))
                        return (
                          <Show
                            when={preview().kind === "excerpt"}
                            fallback={
                              <span
                                class="release-notes-preview"
                                lang={locale()}
                                innerHTML={inlineMarkdown(
                                  preview().kind === "markdown" ? (preview() as { kind: "markdown"; markdown: string }).markdown : "",
                                ).replace(/<\/?a(?:\s[^>]*)?>/g, "")}
                              />
                            }
                          >
                            <span class="release-notes-preview" lang={locale()} data-ui="release-notes-match-excerpt">
                              <For
                                each={
                                  preview().kind === "excerpt"
                                    ? (preview() as { kind: "excerpt"; excerpt: ReturnType<typeof buildReleaseNoteSearchExcerpt> }).excerpt.segments
                                    : []
                                }
                              >
                                {(segment) =>
                                  segment.matched ? (
                                    <mark class="release-notes-match">{segment.text}</mark>
                                  ) : (
                                    segment.text
                                  )
                                }
                              </For>
                            </span>
                          </Show>
                        )
                      })()}
                      onKeyDown={historyNavigation.handleResultKeyDown}
                      onClick={() => select(entry)}
                    />
                  )
                }}
              </For>
            </SettingsSurface>
          </>
        }
      >
        {(entry) => (
          <>
            <div class="release-notes-toolbar settings-detail-toolbar">
              <Button type="button" variant="ghost" size="sm" tone="neutral" data-ui="release-notes-back" onClick={() => select(null)}>
                <Icon name="nav-back" size="compact" />
                {t("releases.history")}
              </Button>
              <LinkButton
                variant="ghost"
                size="sm"
                tone="neutral"
                href={`${PROJECT_WEBSITE_URL}${locale() === "zh-CN" ? "/zh-cn" : ""}/changelog/${entry().version}/`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="web-search" size="compact" />
                {t("releases.website")}
              </LinkButton>
            </div>
            <article class="release-notes-detail" data-ui="release-notes-detail" lang={locale()}>
              <header class="release-notes-heading">
                <div class="release-notes-version">
                  <h2 ref={versionHeading} tabIndex={-1}>v{entry().displayVersion}</h2>
                  <Show when={entry().version === installed.version}>
                    <Badge size="sm" tone="accent">{t("releases.installed")}</Badge>
                  </Show>
                </div>
                <time dateTime={entry().date}>{date(entry())}</time>
              </header>
              <div class="release-notes-markdown md-content" innerHTML={renderMarkdown(markdown(entry()))} />
            </article>
          </>
        )}
      </Show>
      <LinkButton
        variant="ghost"
        size="sm"
        tone="neutral"
        class="release-notes-source"
        href={`${PROJECT_URL}/blob/main/CHANGELOG.md`}
        target="_blank"
        rel="noopener noreferrer"
      >
        <Icon name="github" size="compact" />
        {t("releases.github")}
      </LinkButton>
    </SettingsPanel>
  )
}
