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

// Module-level state (
let messages: Record<string, any> = {}

// ── Helpers ──

function record(value: unknown): value is Record<string, any> {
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

function localeValue(key: string, locale: string = currentLocale): any {
  appStore.localeSeq
  const source = messages[locale]
  if (record(source) && Object.hasOwn(source, key)) return (source as Record<string, any>)[key]
  return key
    .split(".")
    .reduce((acc: any, part: string) => (record(acc) ? (acc as Record<string, any>)[part] : undefined), source)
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

function runtimeLocaleValue(key: string, expected: string): any {
  const value = localeValue(key)
  if (value === undefined) {
    reportMissingI18nKey(key, expected)
    return undefined
  }
  return value
}

export function fillTemplate(text: string, vars: Record<string, any> = {}): string {
  return String(text).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const value = key
      .split(".")
      .reduce((acc: any, part: string) => (record(acc) ? (acc as Record<string, any>)[part] : undefined), vars)
    return value == null ? "" : String(value)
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

export function t(key: string, vars?: Record<string, any>): string {
  return fillTemplate(translationTemplate(key), vars)
}

export function tArray(key: string): string[] {
  const value = runtimeLocaleValue(key, "string array")
  if (value === undefined) return [key]
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    reportMissingI18nKey(key, "string array")
    return [key]
  }
  return value
}

export function tc(key: string, count: number, vars?: Record<string, any>): string {
  const value = runtimeLocaleValue(key, "plural object")
  if (value === undefined) return fillTemplate(key, { count, ...vars })
  if (record(value)) {
    const text = (value as Record<string, any>)[count === 1 ? "one" : "other"]
    if (typeof text === "string") return fillTemplate(text, { count, ...vars })
  }
  reportMissingI18nKey(key, "plural object")
  return fillTemplate(key, { count, ...vars })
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

async function fetchLocaleData(locale: string): Promise<Record<string, any>> {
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
    applyI18n(document)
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
      return [locale, data] as [string, any]
    }),
  )
  for (const [locale, data] of entries) {
    messages[locale] = data
  }
  setI18nReady(true)
}

/** The page has loaded these catalogs before mounting any text owners. */
export function loadedLocaleCatalog(locale: string): Readonly<Record<string, unknown>> {
  const normalized = sanitizeLocale(locale)
  const catalog = messages[normalized]
  if (!record(catalog)) throw new Error(`Locale ${normalized} is not loaded`)
  return catalog
}

/** Install the page's catalog in its inline Markdown worker. */
export function setLocaleData(locale: string, data: Record<string, any>): void {
  messages[sanitizeLocale(locale)] = data
}

// ── DOM helpers ──

/**
 * Collect all elements within `root` that match `selector`.
 * When `root` itself is an Element and matches the selector it is included.
 * TODO: DOM side — callers that need server-side rendering should avoid this.
 */
export function i18nTargets(root: Document | Element, selector: string): Element[] {
  const items: Element[] = []
  if (root instanceof Element && root.matches(selector)) items.push(root)
  ;(root as Element).querySelectorAll?.(selector)?.forEach((node) => items.push(node))
  return items
}

/**
 * Walk `root` and replace text / attributes driven by data-i18n-* attributes
 * with the current locale's translated strings.
 * Supported attributes:
 * data-i18n → textContent
 * data-i18n-html → innerHTML
 * data-i18n-placeholder → placeholder attribute
 * data-i18n-title → title attribute
 * data-i18n-aria-label → aria-label attribute
 * data-i18n-alt → alt attribute
 * TODO: DOM side — this function mutates the live DOM.
 */
export function applyI18n(root: Document | Element = document): void {
  i18nTargets(root, "[data-i18n]").forEach((node) => {
    node.textContent = t((node as HTMLElement).dataset.i18n!)
  })
  i18nTargets(root, "[data-i18n-html]").forEach((node) => {
    ;(node as Element).innerHTML = t((node as HTMLElement).dataset.i18nHtml!)
  })
  i18nTargets(root, "[data-i18n-placeholder]").forEach((node) => {
    node.setAttribute("placeholder", t((node as HTMLElement).dataset.i18nPlaceholder!))
  })
  i18nTargets(root, "[data-i18n-title]").forEach((node) => {
    node.setAttribute("title", t((node as HTMLElement).dataset.i18nTitle!))
  })
  i18nTargets(root, "[data-i18n-aria-label]").forEach((node) => {
    node.setAttribute("aria-label", t((node as HTMLElement).dataset.i18nAriaLabel!))
  })
  i18nTargets(root, "[data-i18n-alt]").forEach((node) => {
    node.setAttribute("alt", t((node as HTMLElement).dataset.i18nAlt!))
  })
}
