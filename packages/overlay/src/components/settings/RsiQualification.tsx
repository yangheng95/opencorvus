import { createMemo, createSignal, Show } from "solid-js"
import type { RsiOverviewResponse, RsiScope, triggerRsiEvolution } from "../../services/rsi-genome"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { Icon } from "../ui/Icon"
import { SelectField } from "../ui/SelectField"
import { TextField } from "../ui/TextField"

type Qualification = NonNullable<Parameters<typeof triggerRsiEvolution>[0]["qualification"]>
type Source = RsiOverviewResponse["replaySources"][number]

function sourceLabel(source: Source) {
  const names = { session: t("rsi.qualify.session"), task: t("rsi.qualify.task"), mission: t("rsi.qualify.mission") }
  return [names[source.kind], source.title, source.agent, new Date(source.time).toLocaleString(localeTag())].join(" · ")
}

export default function RsiQualification(props: {
  sources: Source[]
  scope: RsiScope
  busy: boolean
  submit: (input: Qualification) => Promise<void>
}) {
  const [selected, select] = createSignal("")
  const source = createMemo(() => props.sources.find((s) => s.occurrenceID === selected()))
  const [family, setFamily] = createSignal("")
  const [file, setFile] = createSignal("")
  const [format, setFormat] = createSignal("json")
  const [expected, setExpected] = createSignal("")
  const [bucket, setBucket] = createSignal<Qualification["bucket"]>("hot")
  const buckets = () =>
    [
      { value: "hot", label: t("rsi.qualify.hot") },
      { value: "anchor_holdout", label: t("rsi.qualify.anchor") },
      { value: "ood_holdout", label: t("rsi.qualify.ood") },
      { value: "meta_holdout", label: t("rsi.qualify.meta") },
    ] as const
  const validRelativePath = createMemo(() => {
    const raw = file().trim()
    if (!raw || raw.includes("\0")) return false
    if (raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:/.test(raw)) return false
    const segments = raw.split(/[\\/]+/)
    return segments.every((seg) => seg !== "" && seg !== "." && seg !== "..")
  })
  const artifact = createMemo(() => {
    if (!validRelativePath() || !expected().length) return
    try {
      const content: unknown = format() === "json" ? JSON.parse(expected()) : expected()
      return JSON.stringify({ path: file().trim().replaceAll("\\", "/"), format: format(), content })
    } catch {
      return
    }
  })
  const request = createMemo((): Qualification | undefined => {
    const item = source()
    const ref = artifact()
    if (!item?.initialTree || !family().trim() || !validRelativePath() || !ref) return
    return {
      sourceOccurrenceIDs: [item.occurrenceID],
      authorized: true,
      familyID: family().trim(),
      bucket: bucket(),
      domain: item.kind === "mission" ? "mission_coordination" : undefined,
      verifier: {
        kind: "workspace",
        checkerID: "artifact-content",
        checkerRevision: "1",
        expectedArtifactRefs: [ref],
        proof: "snapshot_transition",
        failureRef: item.initialTree,
        successRef: item.delivery,
      },
    }
  })
  return (
    <Disclosure.Root class="rsi-qualification-disclosure" variant="surface" size="md" data-ui="rsi-qualification">
      <Disclosure.Trigger indicatorPosition="end" class="rsi-qualification-trigger">
        <span class="rsi-qualification-trigger__title">
          <Icon name="permission-workspace-auto" size="standard" />
          <span>{t("rsi.qualify.title")}</span>
        </span>
      </Disclosure.Trigger>
      <Disclosure.Content class="rsi-qualification-body">
        <p class="rsi-genome-item-summary">{t("rsi.reason.sourceHelp")}</p>
        <Show when={props.sources.length} fallback={<p class="rsi-genome-item-summary">{t("rsi.qualify.empty")}</p>}>
          <SelectField
            options={props.sources.map((s) => ({ value: s.occurrenceID, label: sourceLabel(s) }))}
            value={selected()}
            ariaLabel={t("rsi.qualify.source")}
            placeholder={t("rsi.qualify.source")}
            onChange={(value) => {
              select(value)
              setFile("")
              setExpected("")
              setFamily("")
            }}
          />
          <Show when={source()}>
            {(item) => (
              <Show when={item().initialTree} fallback={<p class="rsi-genome-item-summary">{t("rsi.reason.source")}</p>}>
                <div class="rsi-qualify-grid">
                  <TextField.Root size="sm">
                    <TextField.Label>{t("rsi.qualify.family")}</TextField.Label>
                    <TextField.Input value={family()} onInput={(e) => setFamily(e.currentTarget.value)} />
                  </TextField.Root>
                  <div class="rsi-qualify-field">
                    <span class="rsi-genome-stat-label">{t("rsi.qualify.use")}</span>
                    <SelectField
                      options={[...buckets()]}
                      value={bucket()}
                      ariaLabel={t("rsi.qualify.use")}
                      onChange={(value) => {
                        const option = buckets().find((b) => b.value === value)
                        if (option) setBucket(option.value)
                      }}
                    />
                  </div>
                  <TextField.Root size="sm" invalid={Boolean(file().trim()) && !validRelativePath()}>
                    <TextField.Label>{t("rsi.qualify.path")}</TextField.Label>
                    <TextField.Input value={file()} onInput={(e) => setFile(e.currentTarget.value)} />
                  </TextField.Root>
                  <div class="rsi-qualify-field">
                    <span class="rsi-genome-stat-label">{t("rsi.qualify.format")}</span>
                    <SelectField
                      options={[
                        { value: "json", label: "JSON" },
                        { value: "text", label: t("rsi.qualify.text") },
                      ]}
                      value={format()}
                      ariaLabel={t("rsi.qualify.format")}
                      onChange={setFormat}
                    />
                  </div>
                </div>
                <TextField.Root size="sm">
                  <TextField.Label>{t("rsi.qualify.content")}</TextField.Label>
                  <TextField.TextArea rows={4} value={expected()} onInput={(e) => setExpected(e.currentTarget.value)} />
                </TextField.Root>
                <Show when={expected() && !artifact()}>
                  <p class="rsi-qualify-error" role="alert">
                    {t("rsi.qualify.invalid")}
                  </p>
                </Show>
                <p class="rsi-genome-item-summary">{t("rsi.qualify.consent")}</p>
                <div class="rsi-genome-item-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="solid"
                    tone="accent"
                    disabled={props.busy || !request()}
                    onClick={() => {
                      const input = request()
                      if (input) void props.submit(input)
                    }}
                  >
                    {props.scope === "global" ? t("rsi.qualify.global") : t("rsi.qualify.project")}
                  </Button>
                </div>
              </Show>
            )}
          </Show>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}
