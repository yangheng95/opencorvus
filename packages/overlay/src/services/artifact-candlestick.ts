import Decimal from "decimal.js"
import type { HistogramData, PriceFormatCustom, UTCTimestamp, WhitespaceData } from "lightweight-charts"
import type { InteractiveArtifactPayload } from "./interactive-artifact"

type CandleSeries = Extract<InteractiveArtifactPayload, { renderer: "candlestick@1" }>["series"]

export type CandlestickLogicalRange = { from: number; to: number }

/** Keep the current zoom span and shift the visible logical range minimally so
 *  a keyboard-selected bar is inside the viewport before placing the crosshair. */
export function computeCandlestickKeyboardRange(
  visibleRange: CandlestickLogicalRange | null | undefined,
  targetIndex: number,
  totalBars: number,
): CandlestickLogicalRange | null {
  if (!visibleRange || totalBars <= 0 || targetIndex < 0 || targetIndex >= totalBars) return null
  const { from, to } = visibleRange
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null
  if (targetIndex >= from && targetIndex <= to) return null
  const maxIndex = totalBars - 1
  const span = Math.min(Math.max(1, to - from), Math.max(1, maxIndex))
  if (targetIndex > to) {
    const nextTo = Math.min(maxIndex, targetIndex)
    return { from: Math.max(0, nextTo - span), to: nextTo }
  }
  const nextFrom = Math.max(0, targetIndex)
  return { from: nextFrom, to: Math.min(maxIndex, nextFrom + span) }
}

export function artifactCandlestickVolumeData(
  series: CandleSeries,
  colors: { up: string; down: string },
): (HistogramData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] {
  return series.map((point) => {
    const time = point.time as UTCTimestamp
    return point.volume === undefined
      ? { time }
      : { time, value: point.volume, color: point.close >= point.open ? colors.up : colors.down }
  })
}

export function createArtifactCandlestickPresentation(series: CandleSeries, locale: string) {
  let precision = 0
  for (const point of series) {
    for (const value of [point.open, point.high, point.low, point.close]) {
      const [coefficient, exponent = "0"] = String(value).split("e")
      precision = Math.max(precision, (coefficient!.split(".")[1]?.length ?? 0) - Number(exponent))
    }
  }
  // The native tick denominator must stay finite, including subnormal input.
  const nativePrecision = Math.min(precision, Math.floor(Math.log10(Number.MAX_VALUE)))
  const base = Number(`1e${nativePrecision}`)
  const numbers = new Intl.NumberFormat(locale, { maximumSignificantDigits: 21, useGrouping: false })
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "long", timeZone: "UTC" })
  const formatPrice = (value: number) => numbers.format(new Decimal(value).toDecimalPlaces(precision, Decimal.ROUND_HALF_UP).toNumber())
  const priceFormat: PriceFormatCustom = {
    type: "custom",
    base,
    minMove: Number(`1e-${nativePrecision}`),
    formatter: formatPrice,
  }
  return {
    locale,
    priceFormat,
    formatPrice,
    formatTime: (seconds: number) => dates.format(seconds * 1000),
    formatVolume: (value: number) => numbers.format(value),
  }
}
