import { createMemo, createSignal, Show } from "solid-js"
import type { RsiOverviewResponse, RsiScope, triggerRsiEvolution } from "../../services/rsi-genome"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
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
  const artifact = createMemo(() => {
    if (!expected().length) return
    try {
      const content: unknown = format() === "json" ? JSON.parse(expected()) : expected()
      return JSON.stringify({ path: file().trim(), format: format(), content })
    } catch {
      return
    }
  })
  const request = createMemo((): Qualification | undefined => {
    const item = source()
    const ref = artifact()
    if (!item?.initialTree || !family().trim() || !file().trim() || !ref) return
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
    <details>
      <summary>{t("rsi.qualify.title")}</summary>
      <div class="rsi-genome-card-list">
        <p>{t("rsi.reason.sourceHelp")}</p>
        <Show when={props.sources.length} fallback={<p>{t("rsi.qualify.empty")}</p>}>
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
              <Show when={item().initialTree} fallback={<p>{t("rsi.reason.source")}</p>}>
                <TextField.Root size="sm">
                  <TextField.Label>{t("rsi.qualify.family")}</TextField.Label>
                  <TextField.Input value={family()} onInput={(e) => setFamily(e.currentTarget.value)} />
                </TextField.Root>
                <SelectField
                  options={[...buckets()]}
                  value={bucket()}
                  ariaLabel={t("rsi.qualify.use")}
                  onChange={(value) => {
                    const option = buckets().find((b) => b.value === value)
                    if (option) setBucket(option.value)
                  }}
                />
                <TextField.Root size="sm">
                  <TextField.Label>{t("rsi.qualify.path")}</TextField.Label>
                  <TextField.Input value={file()} onInput={(e) => setFile(e.currentTarget.value)} />
                </TextField.Root>
                <SelectField
                  options={[
                    { value: "json", label: "JSON" },
                    { value: "text", label: t("rsi.qualify.text") },
                  ]}
                  value={format()}
                  ariaLabel={t("rsi.qualify.format")}
                  onChange={setFormat}
                />
                <TextField.Root size="sm">
                  <TextField.Label>{t("rsi.qualify.content")}</TextField.Label>
                  <TextField.TextArea rows={4} value={expected()} onInput={(e) => setExpected(e.currentTarget.value)} />
                </TextField.Root>
                <Show when={expected() && !artifact()}>
                  <p role="alert">{t("rsi.qualify.invalid")}</p>
                </Show>
                <p>{t("rsi.qualify.consent")}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  disabled={props.busy || !request()}
                  onClick={() => {
                    const input = request()
                    if (input) void props.submit(input)
                  }}
                >
                  {props.scope === "global" ? t("rsi.qualify.global") : t("rsi.qualify.project")}
                </Button>
              </Show>
            )}
          </Show>
        </Show>
      </div>
    </details>
  )
}
