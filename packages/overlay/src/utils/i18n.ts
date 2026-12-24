// ── i18n module ──
// sanitizeLocale, record, localeValue, translationTemplate, fillTemplate, t, tc, localeTag.
// Extends with loadLocale / setLocale / getLocale for module-level usage.

import { appStore, setLocaleState, setI18nReady } from "../store/app"

const LOCALE_OPTIONS = [
  { value: "en-US", labelKey: "settings.language.en_us", nativeLabel: "English (US)" },
  { value: "zh-CN", labelKey: "settings.language.zh_cn", nativeLabel: "简体中文" },
] as const
export type SupportedLocale = (typeof LOCALE_OPTIONS)[number]["value"]
const SUPPORTED_LOCALES = LOCALE_OPTIONS.map((option) => option.value)

export function localeOptions(): Array<{ value: SupportedLocale; label: string }> {
  return LOCALE_OPTIONS.map(({ value, labelKey, nativeLabel }) => {
    const label = t(labelKey)
    return { value, label: label === nativeLabel ? label : `${label} · ${nativeLabel}` }
  })
}

type LocaleCatalog = Record<string, unknown>
const messages: Partial<Record<SupportedLocale, LocaleCatalog>> = {}

// ── Helpers ──

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function sanitizeLocale(value: string): SupportedLocale {
  const text = String(value || "").trim()
  if (SUPPORTED_LOCALES.includes(text as SupportedLocale)) return text as SupportedLocale
  if (/^zh\b/i.test(text)) return "zh-CN"
  if (/^en\b/i.test(text)) return "en-US"
  throw new UnsupportedLocaleError(text)
}

export class UnsupportedLocaleError extends Error {
  constructor(readonly locale: string) {
    super(`Unsupported locale: ${locale || "(empty)"}`)
    this.name = "UnsupportedLocaleError"
  }
}

function firstRuntimeLocaleCandidate(): string | undefined {
  const value = typeof navigator !== "undefined" ? String(navigator.language || "").trim() : ""
  return value || undefined
}

export function supportedLocaleFromRuntime(value: unknown): SupportedLocale {
  const locale = String(value || "").trim()
  return /^zh(?:[-_]|$)/i.test(locale) ? "zh-CN" : "en-US"
}

export function runtimeLocale(): SupportedLocale {
  return supportedLocaleFromRuntime(firstRuntimeLocaleCandidate())
}

let currentLocale: SupportedLocale = runtimeLocale()

function localeValue(key: string, locale: SupportedLocale = currentLocale): unknown {
  appStore.localeSeq
  const source = messages[locale]
  if (record(source) && Object.hasOwn(source, key)) return source[key]
  return key
    .split(".")
    .reduce<unknown>((acc, part: string) => (record(acc) ? acc[part] : undefined), source)
}

export class MissingI18nKeyError extends Error {
  constructor(
    readonly locale: string,
    readonly key: string,
    readonly expected: string,
  ) {
    super(`Missing i18n ${expected} for locale ${locale}: ${key}`)
    this.name = "MissingI18nKeyError"
  }
}

const reportedMissingI18nKeys = new Set<string>()

function reportMissingI18nKey(key: string, expected: string): void {
  const signature = `${currentLocale}:${expected}:${key}`
  if (reportedMissingI18nKeys.has(signature)) return
  reportedMissingI18nKeys.add(signature)
  console.error(new MissingI18nKeyError(currentLocale, key, expected))
}

function runtimeLocaleValue(key: string, expected: string): unknown {
  const value = localeValue(key)
  if (value === undefined) {
    reportMissingI18nKey(key, expected)
    return undefined
  }
  return value
}

export interface LocalizedFeedback {
  key: string
  vars?: Record<string, string | number>
  diagnostic?: string
}

export function feedbackText(value: LocalizedFeedback | string | undefined): string {
  if (typeof value === "string") return value
  if (!value) return ""
  return t(value.key, value.vars) + (value.diagnostic ? " · " + value.diagnostic : "")
}

export function fillTemplate(text: string, vars: Record<string, unknown> = {}): string {
  return String(text).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const value = key
      .split(".")
      .reduce<unknown>((acc, part: string) => (record(acc) ? acc[part] : undefined), vars)
    return value == null ? "" : typeof value === "number" ? formatNumber(value) : String(value)
  })
}

/** Capture a catalog template before its values are known. */
export function translationTemplate(key: string): string {
  const value = runtimeLocaleValue(key, "string")
  if (value === undefined) return key
  if (typeof value !== "string") {
    reportMissingI18nKey(key, "string")
    return key
  }
  return value
}

export function t(key: string, vars?: Record<string, unknown>): string {
  return fillTemplate(translationTemplate(key), vars)
}

export function tc(key: string, count: number, vars?: Record<string, unknown>): string {
  const params = { ...vars, count: vars?.count ?? count }
  const value = runtimeLocaleValue(key, "plural object")
  if (value === undefined) return fillTemplate(key, params)
  if (record(value)) {
    const text = value[count === 1 ? "one" : "other"]
    if (typeof text === "string") return fillTemplate(text, params)
  }
  reportMissingI18nKey(key, "plural object")
  return fillTemplate(key, params)
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale = localeTag()): string {
  return new Intl.NumberFormat(locale, options).format(value)
}

export function formatTokenRate(rate: number, locale = localeTag()): string {
  if (!Number.isFinite(rate) || rate <= 0) return ""
  if (rate < 0.1) return "<" + formatNumber(0.1, undefined, locale)
  const digits = rate >= 99.95 ? 0 : 1
  return formatNumber(rate, { minimumFractionDigits: digits, maximumFractionDigits: digits }, locale)
}

export function formatDurationCompact(ms: number, locale = localeTag()): string {
  if (!Number.isFinite(ms) || ms < 0) return ""
  const unit = (value: number, name: string, digits = 0) => formatNumber(value, {
    style: "unit",
    unit: name,
    unitDisplay: name === "millisecond" && /^zh\b/i.test(locale) ? "short" : "narrow",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }, locale)
  if (ms < 1000) return unit(ms, "millisecond")
  if (ms < 59_950) return unit(ms / 1000, "second", ms < 9995 ? 2 : 1)
  const seconds = Math.round(ms / 1000)
  return [unit(Math.floor(seconds / 60), "minute"), ...(seconds % 60 ? [unit(seconds % 60, "second")] : [])].join(" ")
}

/** Input is in percentage points, e.g. 12.5 means 12.5 percent. */
export function formatPercent(points: number, maximumFractionDigits = 1): string {
  return formatNumber(points / 100, { style: "percent", maximumFractionDigits })
}

export function formatCurrencyUSD(value: number, minimumFractionDigits: number, maximumFractionDigits = minimumFractionDigits): string {
  return formatNumber(value, { style: "currency", currency: "USD", minimumFractionDigits, maximumFractionDigits })
}

export function localeTag(): string {
  return getLocale()
}

export function getLocale(): string {
  appStore.localeSeq
  return currentLocale
}

// ── Locale loading ──

function i18nAssetUrl(path: string): string {
  // Both the source utils directory and the published assets directory sit
  // beside i18n. Resolve from the module, independently of the document route.
  return new URL(path, import.meta.url).href
}

async function fetchLocaleData(locale: string): Promise<LocaleCatalog> {
  const url = i18nAssetUrl(`../i18n/${locale}.json`)
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Failed to load locale ${locale}: HTTP ${res.status} ${url}`)
  }
  let data: unknown
  try {
    data = await res.json()
  } catch (cause) {
    throw new Error(`Failed to load locale ${locale}: invalid JSON from ${url}`, { cause })
  }
  if (!record(data)) {
    throw new Error(`Failed to load locale ${locale}: expected JSON object from ${url}`)
  }
  return data
}

export async function loadLocale(locale: string): Promise<void> {
  const normalized = sanitizeLocale(locale)
  if (messages[normalized]) return // already loaded
  messages[normalized] = await fetchLocaleData(normalized)
}

export async function setLocale(locale: string): Promise<void> {
  const normalized = sanitizeLocale(locale)
  await loadLocale(normalized)
  currentLocale = normalized
  setI18nReady(true)
  if (typeof document !== "undefined") {
    document.documentElement.lang = normalized
  }
  setLocaleState(normalized)
}

/** Pre-load all supported locales (mirrors app.js loadI18n). */
export async function loadAllLocales(): Promise<void> {
  if (SUPPORTED_LOCALES.every((locale) => messages[locale])) {
    setI18nReady(true)
    return
  }
  const entries = await Promise.all(
    SUPPORTED_LOCALES.map(async (locale) => {
      const data = await fetchLocaleData(locale)
      return [locale, data] as const
    }),
  )
  for (const [locale, data] of entries) {
    messages[locale] = data
  }
  setI18nReady(true)
}

/** The page has loaded these catalogs before mounting text owners. */
export function loadedLocaleCatalog(locale: string): Readonly<Record<string, unknown>> {
  const normalized = sanitizeLocale(locale)
  const catalog = messages[normalized]
  if (!record(catalog)) throw new Error(`Locale ${normalized} is not loaded`)
  return catalog
}

/** Install the page's catalog in its inline Markdown worker. */
export function setLocaleData(locale: string, data: Record<string, unknown>): void {
  messages[sanitizeLocale(locale)] = data
}
