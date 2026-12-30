import { createEffect, createMemo, createSignal, createUniqueId, Index, onCleanup, Show, type JSX } from "solid-js"
import { Portal } from "solid-js/web"
import { CalendarDateTime, DateFormatter, parseDate } from "@internationalized/date"
import { Key } from "@solid-primitives/keyed"
import * as dateInput from "@zag-js/date-input"
import * as datePicker from "@zag-js/date-picker"
import { normalizeProps, useMachine } from "@zag-js/solid"
import { localeTag, t } from "../../utils/i18n"
import { isPlainEscapeKey } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { ListboxItem, ListboxRoot } from "../ui/Listbox"
import { Popover } from "../ui/Popover"

interface ScheduledCalendarFieldProps {
  kind: "date" | "time"
  value: string
  timeZone: string
  disabled?: boolean
  readOnly?: boolean
  ariaBusy?: boolean
  invalid?: boolean
  errorMessage?: string
  onChange: (value: string) => void
  onCompletenessChange?: (complete: boolean) => void
  registerValidation: (isComplete: () => boolean) => void
}

interface ClockChoice {
  hour?: number
  minute?: number
}

interface TemporalSegmentControls {
  focus: () => void
  isComplete: () => boolean
  readClockChoice: () => ClockChoice
}

// The formatter renders only clock segments. This adapter date is never submitted.
const clockAnchor = new CalendarDateTime(2000, 1, 1, 0, 0)

const localizedDateInputMachine: typeof dateInput.machine = {
  ...dateInput.machine,
  implementations: {
    ...dateInput.machine.implementations,
    actions: {
      ...dateInput.machine.implementations?.actions,
      announceSegmentValue(params) {
        const announcer = params.refs.get("announcer")
        if (!announcer) return
        const index = params.context.get("activeIndex")
        const activeSegmentIndex = params.context.get("activeSegmentIndex")
        const segmentIndexToUse = params.refs.get("segmentToAnnounceIndex") ?? activeSegmentIndex
        params.refs.set("segmentToAnnounceIndex", null)
        const allSegments = params.computed("segments")
        const offset = allSegments.slice(0, index).reduce((acc, segs) => acc + segs.length, 0)
        const segment = allSegments[index]?.[segmentIndexToUse - offset]
        if (!segment || segment.type === "literal") return
        const label = t(`automations.calendar.segment.${segment.type}`)
        const emptyLabel = t("document.empty").replace(/^[（(]|[）)]$/g, "")
        const valueText = segment.isPlaceholder ? emptyLabel : segment.text
        const separator = localeTag().toLowerCase().startsWith("zh") ? "，" : ", "
        announcer.announce(`${label}${separator}${valueText}`)
      },
    },
  },
}

function formatClockValue(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
}

function parseSafeCalendarDate(value: string) {
  try {
    return parseDate(value)
  } catch {
    return undefined
  }
}

function parseSafeClockValue(value: string) {
  const parts = value.split(":")
  if (parts.length !== 2) return undefined
  const hour = Number(parts[0])
  const minute = Number(parts[1])
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return undefined
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return undefined
  return clockAnchor.set({ hour, minute })
}

export function ScheduledCalendarField(props: ScheduledCalendarFieldProps): JSX.Element {
  const id = createUniqueId()
  const isDate = () => props.kind === "date"
  const date = createMemo(() => (isDate() && props.value ? parseSafeCalendarDate(props.value) : undefined))
  const clock = createMemo(() => (!isDate() && props.value ? parseSafeClockValue(props.value) : undefined))
  const [segmentInstance, replaceSegments] = createSignal(1)
  const [segments, setSegments] = createSignal<TemporalSegmentControls>()
  const isComplete = () => segments()?.isComplete() ?? false
  props.registerValidation(isComplete)
  createEffect(() => {
    if (segments()) props.onCompletenessChange?.(isComplete())
  })
  const describedBy = () => {
    const ids: string[] = []
    if (isDate()) ids.push(`${id}-description`)
    if (props.invalid && props.errorMessage) ids.push(`${id}-error`)
    return ids.length > 0 ? ids.join(" ") : undefined
  }

  function applyPickerValue(value: string) {
    if (props.readOnly || props.disabled) return
    props.onChange(value)
    // An explicit choice replaces the keyboard draft, even when the committed value is unchanged.
    replaceSegments((instance) => instance + 1)
  }

  return (
    <div
      class="oc-text-field"
      data-disabled={props.disabled || undefined}
      data-readonly={props.readOnly || undefined}
      data-invalid={props.invalid ? "true" : undefined}
      aria-busy={props.ariaBusy || undefined}
    >
      <span id={`${id}-label`} class="oc-text-field__label" onClick={() => segments()?.focus()}>
        {t(isDate() ? "automations.start_date" : "automations.time")}
      </span>
      <div class="oc-text-field__input automation-temporal-control">
        <Show when={segmentInstance()} keyed>
          <ScheduledTemporalSegments
            kind={props.kind}
            value={isDate() ? date() : clock()}
            labelId={`${id}-label`}
            descriptionId={describedBy()}
            disabled={Boolean(props.disabled)}
            readOnly={Boolean(props.readOnly)}
            onChange={(next) => {
              if (!props.readOnly && !props.disabled) props.onChange(next)
            }}
            onConnect={setSegments}
          />
        </Show>
        <Show when={isDate()} fallback={
          <ScheduledClockPicker
            readChoice={() => segments()?.readClockChoice() ?? {}}
            disabled={Boolean(props.disabled)}
            readOnly={Boolean(props.readOnly)}
            onChange={applyPickerValue}
          />
        }>
          <ScheduledCalendarPicker
            value={isComplete() ? date() : undefined}
            focusDate={date()}
            timeZone={props.timeZone}
            disabled={Boolean(props.disabled)}
            readOnly={Boolean(props.readOnly)}
            onChange={applyPickerValue}
          />
        </Show>
      </div>
      <Show when={isDate()}>
        <span id={`${id}-description`} class="oc-text-field__description">{t("automations.start_date_help")}</span>
      </Show>
      <Show when={props.invalid && props.errorMessage}>
        {(message) => (
          <span
            id={`${id}-error`}
            class="oc-text-field__error"
            role="alert"
            data-ui={isDate() ? "automation-start-date-error" : "automation-time-error"}
          >
            {message()}
          </span>
        )}
      </Show>
    </div>
  )
}

function ScheduledTemporalSegments(props: {
  kind: "date" | "time"
  value: datePicker.DateValue | undefined
  labelId: string
  descriptionId?: string
  disabled: boolean
  readOnly: boolean
  onChange: (value: string) => void
  onConnect: (controls: TemporalSegmentControls) => void
}): JSX.Element {
  const id = createUniqueId()
  const isDate = () => props.kind === "date"
  const formatter = createMemo(() => new DateFormatter(localeTag(), { hour: "numeric", minute: "2-digit", timeZone: "UTC" }))
  const machine = useMachine(localizedDateInputMachine, (): dateInput.Props => ({
    id,
    ids: { label: () => props.labelId },
    locale: localeTag(),
    timeZone: "UTC",
    granularity: isDate() ? "day" : "minute",
    formatter: isDate() ? undefined : formatter(),
    defaultPlaceholderValue: isDate() ? undefined : clockAnchor,
    shouldForceLeadingZeros: true,
    required: true,
    disabled: props.disabled,
    readOnly: props.readOnly,
    value: props.value ? [props.value] : [],
    onValueChange({ value: [next] }) {
      if (props.readOnly || props.disabled) return
      if (isDate()) props.onChange(next?.toString() ?? "")
      else props.onChange(next && "hour" in next ? formatClockValue(next.hour, next.minute) : "")
    },
  }))
  const input = createMemo(() => dateInput.connect(machine, normalizeProps))
  props.onConnect({
    focus: () => input().focus(),
    isComplete: () => input().getSegments().every((segment) => !segment.isEditable || !segment.isPlaceholder),
    readClockChoice: () => {
      const [draft] = input().displayValues
      if (!draft) return {}
      const usesDayPeriod = draft.hourCycle === "h11" || draft.hourCycle === "h12"
      const hourIsComplete = draft.hour != null && (!usesDayPeriod || draft.dayPeriod != null)
      const value = hourIsComplete ? draft.toValue(clockAnchor) : undefined
      return { hour: value && "hour" in value ? value.hour : undefined, minute: draft.minute ?? undefined }
    },
  })

  return (
    <div {...input().getRootProps()}>
      <div {...input().getControlProps()}>
        <div {...input().getSegmentGroupProps()} aria-describedby={props.descriptionId}
          class="automation-temporal-segments" data-ui={isDate() ? "automation-start-date" : "automation-time"}>
          <Index each={input().getSegments()}>
            {(segment) => (
              <span
                {...input().getSegmentProps({ segment: segment() })}
                aria-label={segment().isEditable ? t(`automations.calendar.segment.${segment().type}`) : undefined}
              >
                {segment().text}
              </span>
            )}
          </Index>
        </div>
      </div>
    </div>
  )
}

const clockHours = Array.from({ length: 24 }, (_, hour) => clockAnchor.set({ hour }).toDate("UTC"))
const clockMinutes = Array.from({ length: 60 }, (_, minute) => minute)

interface ClockChoiceOption {
  key: string
  value: number
  label: string
}

function ScheduledClockPicker(props: {
  readChoice: () => ClockChoice
  disabled: boolean
  readOnly: boolean
  onChange: (value: string) => void
}): JSX.Element {
  const id = createUniqueId()
  const [open, setOpen] = createSignal(false)
  const [hour, setHour] = createSignal<number>()
  const [minute, setMinute] = createSignal<number>()
  let hourListEl: HTMLUListElement | undefined
  let minuteListEl: HTMLUListElement | undefined
  const hourFormatter = createMemo(() => new Intl.DateTimeFormat(localeTag(), { hour: "numeric", timeZone: "UTC" }))
  const minuteFormatter = createMemo(() => new Intl.NumberFormat(localeTag(), { minimumIntegerDigits: 2 }))
  const hourOptions = createMemo<ClockChoiceOption[]>(() =>
    clockHours.map((date, value) => ({ key: String(value), value, label: hourFormatter().format(date) })),
  )
  const minuteOptions = createMemo<ClockChoiceOption[]>(() =>
    clockMinutes.map((value) => ({ key: String(value), value, label: minuteFormatter().format(value) })),
  )

  const scrollSelectedIntoView = (list: HTMLUListElement | undefined) => {
    list?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "center", inline: "nearest" })
  }

  createEffect(() => {
    if (props.readOnly && open()) setOpen(false)
  })

  return (
    <Popover.Root placement="bottom-end" gutter={8} fitViewport open={!props.readOnly && open()} onOpenChange={(nextOpen) => {
      if (props.readOnly) {
        setOpen(false)
        return
      }
      if (nextOpen) {
        const choice = props.readChoice()
        setHour(choice.hour)
        setMinute(choice.minute)
        queueMicrotask(() => {
          scrollSelectedIntoView(hourListEl)
          scrollSelectedIntoView(minuteListEl)
        })
      }
      setOpen(nextOpen)
    }}>
      <Popover.Trigger as={Button} id={`${id}-clock-trigger`} type="button" variant="ghost" size="icon" tone="neutral"
        disabled={props.disabled} aria-disabled={props.readOnly || undefined}
        aria-label={t("automations.clock.open")} title={t("automations.clock.open")}>
        <Icon name="scheduled" size="compact" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="automation-clock-popover" data-focus-return-id={`${id}-clock-trigger`} aria-labelledby={`${id}-title`}>
          <strong id={`${id}-title`}>{t("automations.clock.label")}</strong>
          <div class="automation-clock-choices">
            <div class="automation-clock-column">
              <span id={`${id}-hour-label`} class="automation-clock-column__label">{t("automations.calendar.segment.hour")}</span>
              <ListboxRoot<ClockChoiceOption>
                ref={(el) => { hourListEl = el }}
                class="automation-clock-listbox"
                density="default"
                aria-labelledby={`${id}-hour-label`}
                options={hourOptions()}
                optionValue={(item) => item.key}
                optionTextValue={(item) => item.label}
                value={hour() !== undefined ? [String(hour())] : []}
                selectionMode="single"
                disallowEmptySelection
                shouldFocusWrap
                onChange={(keys) => {
                  const first = [...keys][0]
                  if (first !== undefined) setHour(Number(first))
                }}
                renderItem={(node) => {
                  const item = node.rawValue as ClockChoiceOption
                  return (
                    <ListboxItem item={node} class="automation-clock-option" data-ui="automation-clock-hour-option">
                      <span>{item.label}</span>
                      <Show when={hour() === item.value}>
                        <Icon name="check" size="compact" aria-hidden="true" />
                      </Show>
                    </ListboxItem>
                  )
                }}
              />
            </div>
            <div class="automation-clock-column">
              <span id={`${id}-minute-label`} class="automation-clock-column__label">{t("automations.calendar.segment.minute")}</span>
              <ListboxRoot<ClockChoiceOption>
                ref={(el) => { minuteListEl = el }}
                class="automation-clock-listbox"
                density="default"
                aria-labelledby={`${id}-minute-label`}
                options={minuteOptions()}
                optionValue={(item) => item.key}
                optionTextValue={(item) => item.label}
                value={minute() !== undefined ? [String(minute())] : []}
                selectionMode="single"
                disallowEmptySelection
                shouldFocusWrap
                onChange={(keys) => {
                  const first = [...keys][0]
                  if (first !== undefined) setMinute(Number(first))
                }}
                renderItem={(node) => {
                  const item = node.rawValue as ClockChoiceOption
                  return (
                    <ListboxItem item={node} class="automation-clock-option" data-ui="automation-clock-minute-option">
                      <span>{item.label}</span>
                      <Show when={minute() === item.value}>
                        <Icon name="check" size="compact" aria-hidden="true" />
                      </Show>
                    </ListboxItem>
                  )
                }}
              />
            </div>
          </div>
          <Button type="button" variant="solid" size="sm" tone="accent" disabled={hour() === undefined || minute() === undefined}
            onClick={() => {
              const chosenHour = hour()
              const chosenMinute = minute()
              if (chosenHour === undefined || chosenMinute === undefined) return
              props.onChange(formatClockValue(chosenHour, chosenMinute))
              setOpen(false)
            }}>
            {t("automations.clock.apply")}
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function ScheduledCalendarPicker(props: {
  value: datePicker.DateValue | undefined
  focusDate: datePicker.DateValue | undefined
  timeZone: string
  disabled: boolean
  readOnly: boolean
  onChange: (value: string) => void
}): JSX.Element {
  const id = createUniqueId()
  const dateLabel = createMemo(() => new Intl.DateTimeFormat(localeTag(), { dateStyle: "full", timeZone: props.timeZone }))
  const dayNumber = createMemo(() => new Intl.NumberFormat(localeTag()))
  const machine = useMachine(datePicker.machine, () => ({
    id,
    locale: localeTag(),
    timeZone: props.timeZone,
    disabled: props.disabled,
    readOnly: props.readOnly,
    positioning: {
      placement: "bottom-start" as const,
      overflowPadding: 12,
      flip: true,
      slide: true,
      fitViewport: true,
    },
    value: props.value ? [props.value] : [],
    onValueChange: ({ value: [next] }) => {
      if (next && !props.readOnly && !props.disabled) props.onChange(next.toString())
    },
    onOpenChange: ({ open, value }) => {
      // A date may guide navigation while an unfinished draft has no selected day.
      if (open && value.length === 0 && props.focusDate) picker().setFocusedValue(props.focusDate)
    },
    translations: {
      content: t("automations.calendar.label"),
      trigger: (open) => t(open ? "automations.calendar.close" : "automations.calendar.open"),
      prevTrigger: () => t("automations.calendar.previous_month"),
      nextTrigger: () => t("automations.calendar.next_month"),
      monthSelect: t("automations.calendar.segment.month"),
      yearSelect: t("automations.calendar.segment.year"),
      dayCell: ({ value }) => dateLabel().format(value.toDate(props.timeZone)),
    },
  }))
  const picker = createMemo(() => datePicker.connect(machine, normalizeProps))
  let yearSelectRef: HTMLSelectElement | undefined
  let calendarGridRef: HTMLDivElement | undefined
  const yearOptions = createMemo(() => {
    const base = picker().getYears()
    const visibleYear = picker().visibleRange.start.year
    if (base.some((item) => item.value === visibleYear)) return base
    const minYear = base.length > 0 ? Math.min(base[0]!.value, visibleYear) : visibleYear
    const maxYear = base.length > 0 ? Math.max(base[base.length - 1]!.value, visibleYear) : visibleYear
    return Array.from({ length: maxYear - minYear + 1 }, (_, index) => {
      const value = minYear + index
      return { value, label: String(value), disabled: false }
    })
  })

  createEffect(() => {
    const visibleYear = String(picker().visibleRange.start.year)
    yearOptions()
    if (yearSelectRef && yearSelectRef.value !== visibleYear) {
      yearSelectRef.value = visibleYear
    }
  })

  createEffect(() => {
    if (props.readOnly && picker().open) picker().setOpen(false)
  })

  createEffect(() => {
    if (!picker().open) return
    const focused = picker().focusedValue?.toString()
    const visibleMonth = picker().visibleRange.start.toString()
    void focused
    void visibleMonth
    const revealCell = () => {
      const grid = calendarGridRef
      if (!grid?.isConnected) return
      const target =
        grid.querySelector<HTMLElement>('[data-part="table-cell-trigger"][data-focus]') ??
        grid.querySelector<HTMLElement>('[data-part="table-cell-trigger"][data-selected]')
      if (!target) return
      const gridRect = grid.getBoundingClientRect()
      const headerHeight = grid.querySelector<HTMLElement>("thead")?.getBoundingClientRect().height ?? 0
      const visibleTop = gridRect.top + headerHeight
      const visibleBottom = gridRect.bottom
      const cellRect = target.getBoundingClientRect()
      if (cellRect.bottom > visibleBottom) {
        grid.scrollTop += Math.ceil(cellRect.bottom - visibleBottom)
      } else if (cellRect.top < visibleTop) {
        grid.scrollTop -= Math.ceil(visibleTop - cellRect.top)
      }
    }
    const raf = requestAnimationFrame(revealCell)
    const grid = calendarGridRef
    const observer = grid ? new ResizeObserver(() => revealCell()) : undefined
    if (observer && grid) observer.observe(grid)
    onCleanup(() => {
      cancelAnimationFrame(raf)
      observer?.disconnect()
    })
  })

  createEffect(() => {
    if (!picker().open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isPlainEscapeKey(event)) {
        event.stopPropagation()
        return
      }
      if (event.key === "Tab") {
        queueMicrotask(() => {
          if (!picker().open) return
          const active = document.activeElement
          const popover = calendarGridRef?.closest<HTMLElement>(".automation-calendar-popover")
          if (!popover || !(active instanceof Node) || !popover.contains(active)) {
            picker().setOpen(false)
          }
        })
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true))
  })

  return (
    <div {...picker().getRootProps()}>
      <div {...picker().getControlProps()}>
        <Button
          {...picker().getTriggerProps()}
          aria-disabled={props.readOnly || undefined}
          variant="ghost"
          size="icon"
          tone="neutral"
        >
          <Icon name="calendar" size="compact" />
        </Button>
      </div>
      <Portal>
        <div {...picker().getPositionerProps()} class="automation-calendar-positioner">
          <div {...picker().getContentProps()} class="oc-popover automation-calendar-popover">
            <div class="automation-calendar-navigation">
              <Button {...picker().getPrevTriggerProps()} variant="ghost" size="icon" tone="neutral">
                <Icon name="nav-back" size="compact" />
              </Button>
              <select {...picker().getMonthSelectProps()}>
                <Index each={picker().getMonths({ format: "long" })}>
                  {(month) => (
                    <option value={month().value} disabled={month().disabled}
                      selected={month().value === picker().visibleRange.start.month}>{month().label}</option>
                  )}
                </Index>
              </select>
              <select
                {...picker().getYearSelectProps()}
                ref={(element) => {
                  yearSelectRef = element
                }}
              >
                <Index each={yearOptions()}>
                  {(year) => (
                    <option value={year().value} disabled={year().disabled}
                      selected={year().value === picker().visibleRange.start.year}>{year().label}</option>
                  )}
                </Index>
              </select>
              <Button {...picker().getNextTriggerProps()} variant="ghost" size="icon" tone="neutral">
                <Icon name="nav-forward" size="compact" />
              </Button>
            </div>
            <div
              class="automation-calendar-grid-scroll"
              ref={(element) => {
                calendarGridRef = element
              }}
            >
              <table {...picker().getTableProps({ view: "day" })}>
                <thead {...picker().getTableHeaderProps({ view: "day" })}>
                  <tr {...picker().getTableRowProps()}>
                    <Index each={picker().weekDays}>
                      {(day) => <th scope="col" aria-label={day().long}>{day().short}</th>}
                    </Index>
                  </tr>
                </thead>
                <tbody {...picker().getTableBodyProps({ view: "day" })}>
                  <Key each={picker().weeks} by={(week) => week[0].toString()}>
                    {(week) => (
                      <tr {...picker().getTableRowProps()}>
                        <Key each={week()} by={(day) => day.toString()}>
                          {(day) => (
                            <td {...picker().getDayTableCellProps({ value: day() })}>
                              <div {...picker().getDayTableCellTriggerProps({ value: day() })}>
                                {dayNumber().format(day().day)}
                              </div>
                            </td>
                          )}
                        </Key>
                      </tr>
                    )}
                  </Key>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </Portal>
    </div>
  )
}
